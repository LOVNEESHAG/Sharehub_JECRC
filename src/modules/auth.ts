import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/index.js";
import {
  auditEvents,
  borrowRequests,
  communities,
  emailOtps,
  listings,
  sessions,
  users,
} from "../db/schema.js";
import { createAuthGuards } from "../lib/authz.js";
import { AppError } from "../lib/errors.js";
import { enqueueEmailJob, type OutboxWorker } from "../lib/outbox.js";
import { consumeSecurityCounter } from "../lib/rateLimit.js";
import {
  generateOtpCode,
  generateSessionToken,
  hashIp,
  hashOtpCode,
  hashPassword,
  hashSessionToken,
  safeHexEqual,
  verifyPassword,
} from "../lib/security.js";
import {
  emailSchema,
  indianPhoneSchema,
  otpCodeSchema,
  passwordSchema,
  uuidSchema,
} from "../lib/validation.js";

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const MAX_LOGIN_FAILURES = 10;
const LOCKOUT_MS = 15 * 60 * 1000;

// Precomputed dummy Argon2id hash to equalize timing when login email does not exist.
let dummyHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword("dummy-constant-time-password-placeholder");
  }
  return dummyHashPromise;
}

const registerBodySchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    displayName: z.string().trim().min(2).max(80),
    phone: indianPhoneSchema.optional(),
    communityId: uuidSchema.optional(),
  })
  .strict();

const verifyEmailBodySchema = z
  .object({
    email: emailSchema,
    code: otpCodeSchema,
  })
  .strict();

const resendOtpBodySchema = z
  .object({
    email: emailSchema,
    purpose: z.enum(["verify_email", "reset_password"]),
  })
  .strict();

const loginBodySchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
  })
  .strict();

const forgotPasswordBodySchema = z
  .object({
    email: emailSchema,
  })
  .strict();

const resetPasswordBodySchema = z
  .object({
    email: emailSchema,
    code: otpCodeSchema,
    newPassword: passwordSchema,
  })
  .strict();

const updateMeBodySchema = z
  .object({
    displayName: z.string().trim().min(2).max(80).optional(),
    phone: indianPhoneSchema.nullable().optional(),
    bio: z.string().trim().max(300).nullable().optional(),
    defaultCommunityId: uuidSchema.nullable().optional(),
  })
  .strict();

const changeEmailRequestBodySchema = z
  .object({
    newEmail: emailSchema,
    currentPassword: z.string().min(1).max(128),
  })
  .strict();

const changeEmailConfirmBodySchema = z
  .object({
    code: otpCodeSchema,
  })
  .strict();

const deleteAccountBodySchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
  })
  .strict();

function toUserDto(row: typeof users.$inferSelect) {
  return {
    id: row.id,
    email: row.email,
    pendingEmail: row.pendingEmail,
    displayName: row.displayName,
    phone: row.phone,
    phoneVerified: row.phoneVerified,
    bio: row.bio,
    defaultCommunityId: row.defaultCommunityId,
    role: row.role,
    status: row.status,
    restrictedUntil: row.restrictedUntil,
    completedBorrowsCount: row.completedBorrowsCount,
    emailVerifiedAt: row.emailVerifiedAt,
    createdAt: row.createdAt,
  };
}

function setSessionCookie(
  reply: FastifyReply,
  config: AppConfig,
  rawToken: string,
  expiresAt: Date,
): void {
  const isProdLike = config.NODE_ENV === "production" || config.NODE_ENV === "staging";
  reply.setCookie(config.SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isProdLike,
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

function clearSessionCookie(reply: FastifyReply, config: AppConfig): void {
  const isProdLike = config.NODE_ENV === "production" || config.NODE_ENV === "staging";
  reply.clearCookie(config.SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isProdLike,
    sameSite: "lax",
    path: "/",
  });
}

async function issueOtpTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  params: {
    config: AppConfig;
    userId: string;
    purpose: "verify_email" | "reset_password" | "change_email";
    targetEmail: string;
    ipHash: string;
  },
): Promise<string> {
  const now = new Date();
  await tx
    .update(emailOtps)
    .set({ invalidatedAt: now })
    .where(
      and(
        eq(emailOtps.userId, params.userId),
        eq(emailOtps.purpose, params.purpose),
        isNull(emailOtps.consumedAt),
        isNull(emailOtps.invalidatedAt),
      ),
    );

  const code = generateOtpCode();
  const codeHash = hashOtpCode(params.config.OTP_HMAC_PEPPER, params.userId, params.purpose, code);
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

  await tx.insert(emailOtps).values({
    userId: params.userId,
    purpose: params.purpose,
    targetEmail: params.targetEmail,
    codeHash,
    expiresAt,
    requestedIpHash: params.ipHash,
  });

  const template =
    params.purpose === "verify_email"
      ? "otp_verify"
      : params.purpose === "reset_password"
        ? "otp_reset"
        : "otp_change_email";

  await enqueueEmailJob(tx, {
    userId: params.userId,
    recipientEmail: params.targetEmail,
    template,
    payload: { code },
  });

  return code;
}

async function verifyAndConsumeOtpTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  params: {
    config: AppConfig;
    userId: string;
    purpose: "verify_email" | "reset_password" | "change_email";
    targetEmail: string;
    code: string;
  },
): Promise<{ ok: true } | { ok: false; error: AppError }> {
  const now = new Date();
  const rows = await tx
    .select()
    .from(emailOtps)
    .where(
      and(
        eq(emailOtps.userId, params.userId),
        eq(emailOtps.purpose, params.purpose),
        eq(emailOtps.targetEmail, params.targetEmail),
        isNull(emailOtps.consumedAt),
        isNull(emailOtps.invalidatedAt),
      ),
    )
    .orderBy(desc(emailOtps.createdAt))
    .limit(1)
    .for("update");

  const otp = rows[0];
  if (!otp) {
    return {
      ok: false,
      error: new AppError(400, "OTP_INVALID", "Invalid or expired verification code."),
    };
  }

  if (otp.expiresAt <= now) {
    await tx.update(emailOtps).set({ invalidatedAt: now }).where(eq(emailOtps.id, otp.id));
    return {
      ok: false,
      error: new AppError(400, "OTP_EXPIRED", "Verification code has expired."),
    };
  }

  const candidateHash = hashOtpCode(
    params.config.OTP_HMAC_PEPPER,
    params.userId,
    params.purpose,
    params.code,
  );

  if (!safeHexEqual(candidateHash, otp.codeHash)) {
    const nextAttempts = otp.attempts + 1;
    const locked = nextAttempts >= otp.maxAttempts;
    await tx
      .update(emailOtps)
      .set({
        attempts: nextAttempts,
        ...(locked ? { invalidatedAt: now } : {}),
      })
      .where(eq(emailOtps.id, otp.id));

    return {
      ok: false,
      error: locked
        ? new AppError(
            429,
            "OTP_LOCKED",
            "Too many incorrect attempts. Please request a new code.",
          )
        : new AppError(400, "OTP_INVALID", "Invalid verification code."),
    };
  }

  await tx.update(emailOtps).set({ consumedAt: now }).where(eq(emailOtps.id, otp.id));
  return { ok: true };
}

async function createSessionTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  params: {
    config: AppConfig;
    userId: string;
    userAgent?: string;
    ipHash: string;
    revokeOldTokenHash?: string;
  },
): Promise<{ rawToken: string; expiresAt: Date }> {
  const now = new Date();
  if (params.revokeOldTokenHash) {
    await tx
      .update(sessions)
      .set({ revokedAt: now, revocationReason: "rotated" })
      .where(and(eq(sessions.tokenHash, params.revokeOldTokenHash), isNull(sessions.revokedAt)));
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(now.getTime() + params.config.SESSION_IDLE_DAYS * 86_400_000);
  const absoluteExpiresAt = new Date(
    now.getTime() + params.config.SESSION_ABSOLUTE_DAYS * 86_400_000,
  );

  await tx.insert(sessions).values({
    tokenHash,
    userId: params.userId,
    userAgent: params.userAgent?.slice(0, 256) ?? null,
    ipHash: params.ipHash,
    expiresAt,
    absoluteExpiresAt,
  });

  return { rawToken, expiresAt };
}

export interface AuthModuleDeps {
  db: Database;
  config: AppConfig;
  outboxWorker: OutboxWorker;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthModuleDeps): void {
  const { db, config, outboxWorker } = deps;
  const { requireAuth } = createAuthGuards(db, config);

  const clientIpHash = (req: FastifyRequest) => hashIp(config.IP_HASH_SALT, req.ip);

  // POST /api/v1/auth/register
  app.post("/api/v1/auth/register", async (request, reply) => {
    const body = registerBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `reg-ip:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 20,
    });

    if (body.communityId) {
      const comm = await db
        .select({ id: communities.id })
        .from(communities)
        .where(and(eq(communities.id, body.communityId), eq(communities.isActive, true)))
        .limit(1);
      if (comm.length === 0) {
        throw new AppError(400, "VALIDATION_ERROR", "Selected community is invalid.");
      }
    }

    const existing = await db
      .select()
      .from(users)
      .where(eq(users.email, body.email))
      .limit(1);

    if (existing.length > 0) {
      const user = existing[0]!;
      await db.transaction(async (tx) => {
        if (user.emailVerifiedAt === null && user.status === "active") {
          const recent = await tx
            .select({ createdAt: emailOtps.createdAt })
            .from(emailOtps)
            .where(and(eq(emailOtps.userId, user.id), eq(emailOtps.purpose, "verify_email")))
            .orderBy(desc(emailOtps.createdAt))
            .limit(1);
          const withinCooldown =
            recent[0] && Date.now() - recent[0].createdAt.getTime() < OTP_COOLDOWN_MS;
          if (!withinCooldown) {
            await issueOtpTx(tx, {
              config,
              userId: user.id,
              purpose: "verify_email",
              targetEmail: user.email,
              ipHash,
            });
          }
        } else if (user.status !== "deleted") {
          await enqueueEmailJob(tx, {
            userId: user.id,
            recipientEmail: user.email,
            template: "register_existing_notice",
            payload: {},
          });
        }
      });

      void outboxWorker.triggerPoll();
      return reply.code(202).send({
        message: "If the email is eligible, a verification code has been sent.",
      });
    }

    const passwordHash = await hashPassword(body.password);

    await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(users)
        .values({
          email: body.email,
          passwordHash,
          displayName: body.displayName,
          phone: body.phone ?? null,
          phoneVerified: false,
          defaultCommunityId: body.communityId ?? null,
        })
        .returning({ id: users.id, email: users.email });

      const created = inserted[0]!;
      await issueOtpTx(tx, {
        config,
        userId: created.id,
        purpose: "verify_email",
        targetEmail: created.email,
        ipHash,
      });

      await tx.insert(auditEvents).values({
        actorId: created.id,
        actorRole: "user",
        action: "auth.registered",
        entityType: "user",
        entityId: created.id,
        ipHash,
        requestId: request.id,
      });
    });

    void outboxWorker.triggerPoll();
    return reply.code(202).send({
      message: "If the email is eligible, a verification code has been sent.",
    });
  });

  // POST /api/v1/auth/verify-email
  app.post("/api/v1/auth/verify-email", async (request, reply) => {
    const body = verifyEmailBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "otp_verify",
      rawKey: `verify:${body.email}:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 15,
    });

    const found = await db
      .select()
      .from(users)
      .where(and(eq(users.email, body.email), ne(users.status, "deleted")))
      .limit(1);

    const user = found[0];
    if (!user) {
      throw new AppError(400, "OTP_INVALID", "Invalid or expired verification code.");
    }

    const otpError = await db.transaction(async (tx) => {
      const check = await verifyAndConsumeOtpTx(tx, {
        config,
        userId: user.id,
        purpose: "verify_email",
        targetEmail: user.email,
        code: body.code,
      });
      if (!check.ok) return check.error;

      await tx
        .update(users)
        .set({ emailVerifiedAt: sql`COALESCE(${users.emailVerifiedAt}, now())` })
        .where(eq(users.id, user.id));

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorRole: user.role,
        action: "auth.email_verified",
        entityType: "user",
        entityId: user.id,
        ipHash,
        requestId: request.id,
      });
      return null;
    });

    if (otpError) throw otpError;

    return reply.code(200).send({ verified: true });
  });

  // POST /api/v1/auth/resend-otp
  app.post("/api/v1/auth/resend-otp", async (request, reply) => {
    const body = resendOtpBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `ip:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 20,
    });

    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `email:${body.purpose}:${body.email}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 5,
    });

    const found = await db
      .select()
      .from(users)
      .where(and(eq(users.email, body.email), ne(users.status, "deleted")))
      .limit(1);

    const user = found[0];
    if (user) {
      const eligible =
        (body.purpose === "verify_email" &&
          user.emailVerifiedAt === null &&
          user.status === "active") ||
        (body.purpose === "reset_password" &&
          user.emailVerifiedAt !== null &&
          (user.status === "active" || user.status === "restricted"));

      if (eligible) {
        const recent = await db
          .select({ createdAt: emailOtps.createdAt })
          .from(emailOtps)
          .where(and(eq(emailOtps.userId, user.id), eq(emailOtps.purpose, body.purpose)))
          .orderBy(desc(emailOtps.createdAt))
          .limit(1);

        if (recent[0] && Date.now() - recent[0].createdAt.getTime() < OTP_COOLDOWN_MS) {
          throw new AppError(429, "RATE_LIMITED", "Please wait 60 seconds before requesting a new code.");
        }

        await db.transaction(async (tx) => {
          await issueOtpTx(tx, {
            config,
            userId: user.id,
            purpose: body.purpose,
            targetEmail: user.email,
            ipHash,
          });
        });
        void outboxWorker.triggerPoll();
      }
    }

    return reply.code(202).send({
      message: "If the account is eligible, a new code has been sent.",
    });
  });

  // POST /api/v1/auth/login
  app.post("/api/v1/auth/login", async (request, reply) => {
    const body = loginBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "login",
      rawKey: `ip:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 40,
    });

    const found = await db
      .select()
      .from(users)
      .where(eq(users.email, body.email))
      .limit(1);

    const user = found[0];
    if (!user || user.status === "deleted") {
      await verifyPassword(await getDummyPasswordHash(), body.password);
      throw new AppError(401, "UNAUTHORIZED", "Invalid email or password.");
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new AppError(
        429,
        "RATE_LIMITED",
        "Account temporarily locked due to repeated failed attempts.",
      );
    }

    const passwordValid = await verifyPassword(user.passwordHash, body.password);
    if (!passwordValid) {
      const nextFails = user.failedLoginCount + 1;
      const shouldLock = nextFails >= MAX_LOGIN_FAILURES;
      await db
        .update(users)
        .set({
          failedLoginCount: shouldLock ? 0 : nextFails,
          lockedUntil: shouldLock ? new Date(Date.now() + LOCKOUT_MS) : null,
        })
        .where(eq(users.id, user.id));

      throw new AppError(401, "UNAUTHORIZED", "Invalid email or password.");
    }

    const effectiveStatus =
      user.status === "suspended" && user.suspendedUntil && user.suspendedUntil <= new Date()
        ? "active"
        : user.status;

    if (effectiveStatus === "banned") {
      throw new AppError(403, "ACCOUNT_RESTRICTED", "Your account has been permanently banned.");
    }
    // Note: suspended users may sign in ONLY to reach allow-listed appeal/logout routes;
    // requireAuth() still rejects suspended sessions with 403 ACCOUNT_RESTRICTED everywhere else.

    if (user.emailVerifiedAt === null) {
      throw new AppError(403, "EMAIL_NOT_VERIFIED", "Please verify your email before signing in.");
    }

    const rawExistingCookie = request.cookies?.[config.SESSION_COOKIE_NAME];
    const oldTokenHash = rawExistingCookie ? hashSessionToken(rawExistingCookie) : undefined;

    const { rawToken, expiresAt, updatedUser } = await db.transaction(async (tx) => {
      const updated = await tx
        .update(users)
        .set({ failedLoginCount: 0, lockedUntil: null })
        .where(eq(users.id, user.id))
        .returning();

      const session = await createSessionTx(tx, {
        config,
        userId: user.id,
        userAgent: request.headers["user-agent"],
        ipHash,
        revokeOldTokenHash: oldTokenHash,
      });

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorRole: user.role,
        action: "auth.login",
        entityType: "user",
        entityId: user.id,
        ipHash,
        requestId: request.id,
      });

      return { ...session, updatedUser: updated[0]! };
    });

    setSessionCookie(reply, config, rawToken, expiresAt);
    return reply.code(200).send({ user: toUserDto(updatedUser) });
  });

  // POST /api/v1/auth/logout
  app.post("/api/v1/auth/logout", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowSuspended: true,
      allowRestricted: true,
      requireVerified: false,
    });

    await db
      .update(sessions)
      .set({ revokedAt: new Date(), revocationReason: "logout" })
      .where(eq(sessions.tokenHash, authUser.sessionTokenHash));

    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });

  // POST /api/v1/auth/logout-all
  app.post("/api/v1/auth/logout-all", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowSuspended: true,
      allowRestricted: true,
      requireVerified: false,
    });
    const ipHash = clientIpHash(request);

    await db.transaction(async (tx) => {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revocationReason: "logout_all" })
        .where(and(eq(sessions.userId, authUser.id), isNull(sessions.revokedAt)));

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "auth.logout_all",
        entityType: "user",
        entityId: authUser.id,
        ipHash,
        requestId: request.id,
      });
    });

    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });

  // POST /api/v1/auth/forgot-password
  app.post("/api/v1/auth/forgot-password", async (request, reply) => {
    const body = forgotPasswordBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `forgot-ip:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 20,
    });

    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `forgot-email:${body.email}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 5,
    });

    const found = await db
      .select()
      .from(users)
      .where(and(eq(users.email, body.email), ne(users.status, "deleted")))
      .limit(1);

    const user = found[0];
    if (
      user &&
      user.emailVerifiedAt !== null &&
      (user.status === "active" || user.status === "restricted")
    ) {
      const recent = await db
        .select({ createdAt: emailOtps.createdAt })
        .from(emailOtps)
        .where(and(eq(emailOtps.userId, user.id), eq(emailOtps.purpose, "reset_password")))
        .orderBy(desc(emailOtps.createdAt))
        .limit(1);

      const withinCooldown =
        recent[0] && Date.now() - recent[0].createdAt.getTime() < OTP_COOLDOWN_MS;
      if (!withinCooldown) {
        await db.transaction(async (tx) => {
          await issueOtpTx(tx, {
            config,
            userId: user.id,
            purpose: "reset_password",
            targetEmail: user.email,
            ipHash,
          });
        });
        void outboxWorker.triggerPoll();
      }
    }

    return reply.code(202).send({
      message: "If the account is eligible, a password reset code has been sent.",
    });
  });

  // POST /api/v1/auth/reset-password
  app.post("/api/v1/auth/reset-password", async (request, reply) => {
    const body = resetPasswordBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "otp_verify",
      rawKey: `reset:${body.email}:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 15,
    });

    const found = await db
      .select()
      .from(users)
      .where(and(eq(users.email, body.email), ne(users.status, "deleted")))
      .limit(1);

    const user = found[0];
    if (!user || user.emailVerifiedAt === null || user.status === "banned") {
      throw new AppError(400, "OTP_INVALID", "Invalid or expired verification code.");
    }

    const newHash = await hashPassword(body.newPassword);

    const otpError = await db.transaction(async (tx) => {
      const check = await verifyAndConsumeOtpTx(tx, {
        config,
        userId: user.id,
        purpose: "reset_password",
        targetEmail: user.email,
        code: body.code,
      });
      if (!check.ok) return check.error;

      await tx
        .update(users)
        .set({ passwordHash: newHash, failedLoginCount: 0, lockedUntil: null })
        .where(eq(users.id, user.id));

      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revocationReason: "password_reset" })
        .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));

      await enqueueEmailJob(tx, {
        userId: user.id,
        recipientEmail: user.email,
        template: "password_changed_notice",
        payload: {},
      });

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorRole: user.role,
        action: "auth.password_reset",
        entityType: "user",
        entityId: user.id,
        ipHash,
        requestId: request.id,
      });
      return null;
    });

    if (otpError) throw otpError;

    void outboxWorker.triggerPoll();
    clearSessionCookie(reply, config);
    return reply.code(200).send({ reset: true });
  });

  // GET /api/v1/me
  app.get("/api/v1/me", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const rows = await db.select().from(users).where(eq(users.id, authUser.id)).limit(1);
    const user = rows[0];
    if (!user) throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
    return reply.code(200).send({ user: toUserDto(user) });
  });

  // PATCH /api/v1/me
  app.patch("/api/v1/me", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const body = updateMeBodySchema.parse(request.body);

    if (body.defaultCommunityId) {
      const comm = await db
        .select({ id: communities.id })
        .from(communities)
        .where(and(eq(communities.id, body.defaultCommunityId), eq(communities.isActive, true)))
        .limit(1);
      if (comm.length === 0) {
        throw new AppError(400, "VALIDATION_ERROR", "Selected community is invalid.");
      }
    }

    const updates: Partial<typeof users.$inferInsert> = {};
    if (body.displayName !== undefined) updates.displayName = body.displayName;
    if (body.phone !== undefined) updates.phone = body.phone;
    if (body.bio !== undefined) updates.bio = body.bio;
    if (body.defaultCommunityId !== undefined) updates.defaultCommunityId = body.defaultCommunityId;

    const rows =
      Object.keys(updates).length > 0
        ? await db.update(users).set(updates).where(eq(users.id, authUser.id)).returning()
        : await db.select().from(users).where(eq(users.id, authUser.id)).limit(1);

    return reply.code(200).send({ user: toUserDto(rows[0]!) });
  });

  // POST /api/v1/me/change-email/request
  app.post("/api/v1/me/change-email/request", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const body = changeEmailRequestBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `email-change:${authUser.id}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 5,
    });

    const rows = await db.select().from(users).where(eq(users.id, authUser.id)).limit(1);
    const user = rows[0];
    if (!user) throw new AppError(401, "UNAUTHORIZED", "Authentication required.");

    const passwordOk = await verifyPassword(user.passwordHash, body.currentPassword);
    if (!passwordOk) {
      throw new AppError(401, "UNAUTHORIZED", "Current password is incorrect.");
    }
    if (body.newEmail === user.email) {
      throw new AppError(400, "VALIDATION_ERROR", "New email must differ from current email.");
    }

    const taken = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, body.newEmail))
      .limit(1);
    if (taken.length > 0) {
      throw new AppError(409, "DUPLICATE_RESOURCE", "Email address is already in use.");
    }

    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ pendingEmail: body.newEmail })
        .where(eq(users.id, user.id));

      await issueOtpTx(tx, {
        config,
        userId: user.id,
        purpose: "change_email",
        targetEmail: body.newEmail,
        ipHash,
      });

      await enqueueEmailJob(tx, {
        userId: user.id,
        recipientEmail: user.email,
        template: "email_change_alert",
        payload: {},
      });
    });

    void outboxWorker.triggerPoll();
    return reply.code(202).send({ message: "Verification code sent to your new email address." });
  });

  // POST /api/v1/me/change-email/confirm
  app.post("/api/v1/me/change-email/confirm", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const body = changeEmailConfirmBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    await consumeSecurityCounter(db, {
      scope: "otp_verify",
      rawKey: `change-email:${authUser.id}:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 15,
    });

    const rows = await db.select().from(users).where(eq(users.id, authUser.id)).limit(1);
    const user = rows[0];
    if (!user || !user.pendingEmail) {
      throw new AppError(400, "VALIDATION_ERROR", "No pending email change found.");
    }
    const newEmail = user.pendingEmail;
    const oldEmail = user.email;

    const txResult = await db.transaction(async (tx) => {
      const check = await verifyAndConsumeOtpTx(tx, {
        config,
        userId: user.id,
        purpose: "change_email",
        targetEmail: newEmail,
        code: body.code,
      });
      if (!check.ok) return { error: check.error } as const;

      const updated = await tx
        .update(users)
        .set({ email: newEmail, pendingEmail: null })
        .where(eq(users.id, user.id))
        .returning();

      // Revoke all active sessions & rotate current session
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revocationReason: "email_change" })
        .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));

      const newSession = await createSessionTx(tx, {
        config,
        userId: user.id,
        userAgent: request.headers["user-agent"],
        ipHash,
      });

      await enqueueEmailJob(tx, {
        userId: user.id,
        recipientEmail: oldEmail,
        template: "generic_notice",
        payload: {
          subject: "Your ShareHub email was changed",
          message: "Your ShareHub account email was changed. If this wasn't you, contact support.",
        },
      });

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorRole: user.role,
        action: "auth.email_changed",
        entityType: "user",
        entityId: user.id,
        ipHash,
        requestId: request.id,
      });

      return { ...newSession, updatedUser: updated[0]!, error: null } as const;
    });

    if (txResult.error) throw txResult.error;

    void outboxWorker.triggerPoll();
    setSessionCookie(reply, config, txResult.rawToken, txResult.expiresAt);
    return reply.code(200).send({ user: toUserDto(txResult.updatedUser) });
  });

  // DELETE /api/v1/me
  app.delete("/api/v1/me", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const body = deleteAccountBodySchema.parse(request.body);
    const ipHash = clientIpHash(request);

    const rows = await db.select().from(users).where(eq(users.id, authUser.id)).limit(1);
    const user = rows[0];
    if (!user) throw new AppError(401, "UNAUTHORIZED", "Authentication required.");

    const passwordOk = await verifyPassword(user.passwordHash, body.currentPassword);
    if (!passwordOk) {
      throw new AppError(401, "UNAUTHORIZED", "Current password is incorrect.");
    }

    const activeBorrows = await db
      .select({ id: borrowRequests.id })
      .from(borrowRequests)
      .where(
        and(
          sql`(${borrowRequests.ownerId} = ${user.id} OR ${borrowRequests.borrowerId} = ${user.id})`,
          inArray(borrowRequests.status, [
            "approved",
            "handover_pending",
            "active",
            "return_pending",
            "disputed",
          ]),
        ),
      )
      .limit(1);

    if (activeBorrows.length > 0) {
      throw new AppError(
        409,
        "INVALID_STATE_TRANSITION",
        "Complete or resolve active borrows before deleting your account.",
      );
    }

    await db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(users)
        .set({
          email: `deleted-${user.id}@deleted.invalid`,
          pendingEmail: null,
          passwordHash: "!deleted",
          displayName: "Deleted User",
          phone: null,
          bio: null,
          status: "deleted",
          deletedAt: now,
        })
        .where(eq(users.id, user.id));

      await tx
        .update(listings)
        .set({ status: "removed", deletedAt: now })
        .where(and(eq(listings.ownerId, user.id), isNull(listings.deletedAt)));

      await tx
        .update(sessions)
        .set({ revokedAt: now, revocationReason: "account_deleted" })
        .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorRole: user.role,
        action: "auth.account_deleted",
        entityType: "user",
        entityId: user.id,
        ipHash,
        requestId: request.id,
      });
    });

    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });
}
