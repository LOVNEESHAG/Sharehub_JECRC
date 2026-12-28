import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Pool } from "pg";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/index.js";
import {
  appeals,
  auditEvents,
  borrowEvents,
  borrowRequests,
  categories,
  communities,
  contactAccessGrants,
  emailOtps,
  listingImages,
  listings,
  moderationActions,
  notificationJobs,
  platformSettings,
  reports,
  sessions,
  users,
} from "../db/schema.js";
import { createAuthGuards, isStaffRole, ROLE_RANK, type UserRole } from "../lib/authz.js";
import { AppError } from "../lib/errors.js";
import { runIdempotent } from "../lib/idempotency.js";
import { enqueueEmailJob, type OutboxWorker } from "../lib/outbox.js";
import { consumeSecurityCounter } from "../lib/rateLimit.js";
import type { StorageAdapter } from "../lib/storage.js";
import {
  buildOtpAuthUri,
  decryptSecret,
  encryptSecret,
  generateOtpCode,
  generateRecoveryCodes,
  generateSessionToken,
  generateTotpSecretBase32,
  hashIp,
  hashOtpCode,
  hashPassword,
  hashSessionToken,
  safeHexEqual,
  sha256Hex,
  verifyPassword,
  verifyTotpCode,
} from "../lib/security.js";
import { runInteractionsCleanup } from "./interactions.js";
import {
  emailSchema,
  otpCodeSchema,
  paginationQuerySchema,
  passwordSchema,
  slugify,
  uuidSchema,
} from "../lib/validation.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const ADMIN_MAX_LOGIN_FAILS = 5;
const ADMIN_LOCKOUT_MS = 30 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const APPEAL_WINDOW_MS = 30 * DAY_MS;

const SETTING_SCHEMAS: Record<string, z.ZodType> = {
  max_listings_per_user_day: z.number().int().min(1).max(100),
  max_images_per_listing: z.number().int().min(1).max(10),
  max_claims_per_user_day: z.number().int().min(1).max(20),
  max_reports_per_user_day: z.number().int().min(1).max(50),
  borrow_pending_timeout_hours: z.number().int().min(1).max(336),
  maintenance_mode: z.boolean(),
  registrations_enabled: z.boolean(),
};

// Cached dummy Argon2id hash to equalize timing without hashing on every non-staff login attempt.
let dummyAdminHashPromise: Promise<string> | null = null;
function getDummyAdminPasswordHash(): Promise<string> {
  if (!dummyAdminHashPromise) {
    dummyAdminHashPromise = hashPassword("dummy-admin-constant-time-placeholder");
  }
  return dummyAdminHashPromise;
}

function getMfaKey(config: AppConfig): string {
  return (
    config.MFA_ENCRYPTION_KEY ??
    createHash("sha256").update(config.OTP_HMAC_PEPPER).digest("hex")
  );
}

function setAdminCookie(
  reply: FastifyReply,
  config: AppConfig,
  rawToken: string,
  expiresAt: Date,
): void {
  const isProdLike = config.NODE_ENV === "production" || config.NODE_ENV === "staging";
  reply.setCookie(config.ADMIN_SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isProdLike,
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

function clearAdminCookie(reply: FastifyReply, config: AppConfig): void {
  const isProdLike = config.NODE_ENV === "production" || config.NODE_ENV === "staging";
  reply.clearCookie(config.ADMIN_SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isProdLike,
    sameSite: "lax",
    path: "/",
  });
}

async function createAdminSessionTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  params: {
    config: AppConfig;
    userId: string;
    userAgent?: string;
    ipHash: string;
    mfaVerifiedAt: Date | null;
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
  const expiresAt = new Date(now.getTime() + params.config.ADMIN_SESSION_IDLE_HOURS * HOUR_MS);
  const absoluteExpiresAt = new Date(
    now.getTime() + params.config.ADMIN_SESSION_ABSOLUTE_HOURS * HOUR_MS,
  );

  await tx.insert(sessions).values({
    tokenHash,
    userId: params.userId,
    scope: "admin",
    mfaVerifiedAt: params.mfaVerifiedAt,
    userAgent: params.userAgent?.slice(0, 256) ?? null,
    ipHash: params.ipHash,
    expiresAt,
    absoluteExpiresAt,
  });

  return { rawToken, expiresAt };
}

function toSafeAdminUserDto(u: typeof users.$inferSelect) {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    status: u.status,
    emailVerifiedAt: u.emailVerifiedAt,
    restrictedUntil: u.restrictedUntil,
    suspendedUntil: u.suspendedUntil,
    completedBorrowsCount: u.completedBorrowsCount,
    mfaEnabled: u.mfaEnabledAt !== null,
    createdAt: u.createdAt,
  };
}

function encodeCursor(id: string, ts: Date): string {
  return Buffer.from(JSON.stringify({ id, ts: ts.toISOString() }), "utf8").toString("base64url");
}

function decodeCursor(raw: string | undefined): { id: string; ts: string } | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { id?: string; ts?: string };
    if (!p.id || !p.ts || !uuidSchema.safeParse(p.id).success) throw new Error("bad");
    return { id: p.id, ts: p.ts };
  } catch {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid pagination cursor.");
  }
}

/**
 * Complete retention & cleanup job for worker / tests.
 * Purges expired ephemeral rows without touching active user/marketplace records.
 */
export async function runRetentionCleanup(
  db: Database,
  storage?: StorageAdapter,
): Promise<{
  expiredOtps: number;
  expiredSessions: number;
  expiredIdempotency: number;
  expiredCounters: number;
  oldSentEmails: number;
  orphanImages: number;
  orphanStorageErrors: number;
  expiredGrants: number;
  redactedClaims: number;
}> {
  const otps = await db.execute(sql`
    DELETE FROM email_otps WHERE expires_at < now() - interval '24 hours'
  `);
  const sess = await db.execute(sql`
    DELETE FROM sessions
    WHERE (expires_at < now() - interval '7 days')
       OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')
  `);
  const idem = await db.execute(sql`
    DELETE FROM idempotency_keys WHERE expires_at < now()
  `);
  const cnt = await db.execute(sql`
    DELETE FROM security_counters WHERE expires_at < now()
  `);
  const emails = await db.execute(sql`
    DELETE FROM notification_jobs
    WHERE status = 'sent' AND sent_at < now() - interval '30 days'
  `);

  const staleImages = await db
    .select({
      id: listingImages.id,
      tempObjectKey: listingImages.tempObjectKey,
      approvedObjectKey: listingImages.approvedObjectKey,
    })
    .from(listingImages)
    .where(
      sql`${listingImages.status} IN ('initiated', 'uploaded', 'rejected', 'deleted')
          AND ${listingImages.cleanupAfter} IS NOT NULL
          AND ${listingImages.cleanupAfter} < now()`,
    )
    .limit(100);

  let orphanImages = 0;
  let orphanStorageErrors = 0;
  const deletableIds: string[] = [];

  for (const img of staleImages) {
    let storageOk = true;
    if (storage && storage.enabled) {
      try {
        await storage.deleteQuarantine(img.tempObjectKey);
        if (img.approvedObjectKey) {
          await storage.deletePublic(img.approvedObjectKey);
        }
      } catch {
        storageOk = false;
        orphanStorageErrors += 1;
      }
    }
    if (storageOk) {
      deletableIds.push(img.id);
    }
  }

  if (deletableIds.length > 0) {
    const deleted = await db
      .delete(listingImages)
      .where(inArray(listingImages.id, deletableIds))
      .returning({ id: listingImages.id });
    orphanImages = deleted.length;
  }

  const inter = await runInteractionsCleanup(db);

  return {
    expiredOtps: otps.rowCount ?? 0,
    expiredSessions: sess.rowCount ?? 0,
    expiredIdempotency: idem.rowCount ?? 0,
    expiredCounters: cnt.rowCount ?? 0,
    oldSentEmails: emails.rowCount ?? 0,
    orphanImages,
    orphanStorageErrors,
    ...inter,
  };
}

export interface ModerationModuleDeps {
  db: Database;
  pool: Pool;
  config: AppConfig;
  outboxWorker: OutboxWorker;
  storage: StorageAdapter;
}

export function registerModerationRoutes(app: FastifyInstance, deps: ModerationModuleDeps): void {
  const { db, pool, config, outboxWorker } = deps;
  const { requireAuth, requireAdminAuth } = createAuthGuards(db, config);
  const ipHashOf = (req: FastifyRequest) => hashIp(config.IP_HASH_SALT, req.ip);
  const mfaKey = getMfaKey(config);

  async function verifyStepUp(
    adminId: string,
    params: { confirmPassword?: string; totpCode?: string; requireTotpIfEnabled: boolean },
  ): Promise<void> {
    const [u] = await db.select().from(users).where(eq(users.id, adminId)).limit(1);
    if (!u) throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
    if (!params.confirmPassword) {
      throw new AppError(400, "VALIDATION_ERROR", "confirmPassword is required for this sensitive action.");
    }
    const pwOk = await verifyPassword(u.passwordHash, params.confirmPassword);
    if (!pwOk) {
      throw new AppError(401, "UNAUTHORIZED", "Step-up password verification failed.");
    }
    if (params.requireTotpIfEnabled && u.mfaEnabledAt && u.mfaSecretEncrypted) {
      if (!params.totpCode) {
        throw new AppError(400, "VALIDATION_ERROR", "totpCode is required for this sensitive action.");
      }
      const secret = decryptSecret(u.mfaSecretEncrypted, mfaKey);
      if (!verifyTotpCode(secret, params.totpCode)) {
        throw new AppError(401, "UNAUTHORIZED", "Invalid TOTP verification code.");
      }
    }
  }

  // =========================================================================
  // 1. DEDICATED ADMIN AUTH (/api/v1/admin/auth/*) — NO public registration!
  // =========================================================================
  app.post("/api/v1/admin/auth/login", async (request, reply) => {
    const body = z
      .object({
        email: emailSchema,
        password: z.string().min(1).max(128),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    await consumeSecurityCounter(db, {
      scope: "admin_login",
      rawKey: `ip:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 20,
    });

    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);

    // Non-staff / missing / deleted accounts return identical generic 401!
    if (!user || user.status === "deleted" || !isStaffRole(user.role)) {
      await verifyPassword(await getDummyAdminPasswordHash(), body.password);
      throw new AppError(401, "UNAUTHORIZED", "Invalid credentials.");
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new AppError(429, "RATE_LIMITED", "Account temporarily locked due to failed attempts.");
    }

    const ok = await verifyPassword(user.passwordHash, body.password);
    if (!ok) {
      const nextFails = user.failedLoginCount + 1;
      const shouldLock = nextFails >= ADMIN_MAX_LOGIN_FAILS;
      await db
        .update(users)
        .set({
          failedLoginCount: shouldLock ? 0 : nextFails,
          lockedUntil: shouldLock ? new Date(Date.now() + ADMIN_LOCKOUT_MS) : null,
        })
        .where(eq(users.id, user.id));
      throw new AppError(401, "UNAUTHORIZED", "Invalid credentials.");
    }

    if (user.status !== "active" || user.emailVerifiedAt === null) {
      throw new AppError(403, "ACCOUNT_RESTRICTED", "Staff account is not active or email is unverified.");
    }

    const rawExisting = request.cookies?.[config.ADMIN_SESSION_COOKIE_NAME];
    const oldHash = rawExisting ? hashSessionToken(rawExisting) : undefined;
    const mfaEnabled = user.mfaEnabledAt !== null;
    const mfaSetupRequired = user.role === "super_admin" && !mfaEnabled;

    const { rawToken, expiresAt } = await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ failedLoginCount: 0, lockedUntil: null })
        .where(eq(users.id, user.id));

      const session = await createAdminSessionTx(tx, {
        config,
        userId: user.id,
        userAgent: request.headers["user-agent"],
        ipHash,
        mfaVerifiedAt: null,
        revokeOldTokenHash: oldHash,
      });

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorRole: user.role,
        action: "admin.auth.login",
        entityType: "user",
        entityId: user.id,
        metadata: { mfaRequired: mfaEnabled, mfaSetupRequired },
        ipHash,
        requestId: request.id,
      });
      return session;
    });

    setAdminCookie(reply, config, rawToken, expiresAt);
    return reply.code(200).send({
      user: toSafeAdminUserDto(user),
      mfaRequired: mfaEnabled,
      mfaSetupRequired,
    });
  });

  app.post("/api/v1/admin/auth/mfa/setup", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { allowPendingMfa: true });
    await consumeSecurityCounter(db, {
      scope: "mfa_verify",
      rawKey: `admin-setup:${admin.id}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 5,
    });
    const [u] = await db.select().from(users).where(eq(users.id, admin.id)).limit(1);
    if (!u) throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
    if (u.mfaEnabledAt !== null) {
      throw new AppError(409, "INVALID_STATE_TRANSITION", "MFA is already enabled.");
    }

    const secretBase32 = generateTotpSecretBase32();
    const encrypted = encryptSecret(secretBase32, mfaKey);
    await db
      .update(users)
      .set({ mfaSecretEncrypted: encrypted })
      .where(eq(users.id, u.id));

    return {
      secret: secretBase32,
      otpAuthUri: buildOtpAuthUri({ secretBase32, accountEmail: u.email }),
    };
  });

  app.post("/api/v1/admin/auth/mfa/confirm", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { allowPendingMfa: true });
    const body = z.object({ code: otpCodeSchema }).strict().parse(request.body);
    const ipHash = ipHashOf(request);

    await consumeSecurityCounter(db, {
      scope: "mfa_verify",
      rawKey: `admin-confirm:${admin.id}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 5,
    });

    const [u] = await db.select().from(users).where(eq(users.id, admin.id)).limit(1);
    if (!u || !u.mfaSecretEncrypted) {
      throw new AppError(400, "VALIDATION_ERROR", "Run MFA setup first.");
    }
    if (u.mfaEnabledAt !== null) {
      throw new AppError(409, "INVALID_STATE_TRANSITION", "MFA is already enabled.");
    }

    const secret = decryptSecret(u.mfaSecretEncrypted, mfaKey);
    if (!verifyTotpCode(secret, body.code)) {
      throw new AppError(400, "OTP_INVALID", "Invalid authenticator code.");
    }

    const recovery = generateRecoveryCodes(10);
    const { rawToken, expiresAt } = await db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(users)
        .set({
          mfaEnabledAt: now,
          mfaRecoveryCodesHash: recovery.hashed,
        })
        .where(eq(users.id, u.id));

      const s = await createAdminSessionTx(tx, {
        config,
        userId: u.id,
        userAgent: request.headers["user-agent"],
        ipHash,
        mfaVerifiedAt: now,
        revokeOldTokenHash: admin.sessionTokenHash,
      });

      await tx.insert(auditEvents).values({
        actorId: u.id,
        actorRole: u.role,
        action: "admin.mfa.enabled",
        entityType: "user",
        entityId: u.id,
        ipHash,
        requestId: request.id,
      });
      return s;
    });

    setAdminCookie(reply, config, rawToken, expiresAt);
    return { mfaEnabled: true, recoveryCodes: recovery.plain };
  });

  app.post("/api/v1/admin/auth/mfa/verify", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { allowPendingMfa: true });
    const body = z
      .object({
        code: z.string().trim().min(6).max(20),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    await consumeSecurityCounter(db, {
      scope: "mfa_verify",
      rawKey: `admin:${admin.id}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 5,
    });

    const [u] = await db.select().from(users).where(eq(users.id, admin.id)).limit(1);
    if (!u || !u.mfaSecretEncrypted || !u.mfaEnabledAt) {
      throw new AppError(400, "VALIDATION_ERROR", "MFA is not enabled on this account.");
    }

    let verified = false;
    let usedRecoveryHash: string | null = null;

    if (/^\d{6}$/.test(body.code)) {
      const secret = decryptSecret(u.mfaSecretEncrypted, mfaKey);
      verified = verifyTotpCode(secret, body.code);
    } else {
      const candidateHash = sha256Hex(body.code.toUpperCase());
      const stored = u.mfaRecoveryCodesHash ?? [];
      for (const h of stored) {
        if (safeHexEqual(candidateHash, h)) {
          verified = true;
          usedRecoveryHash = h;
          break;
        }
      }
    }

    if (!verified) {
      throw new AppError(401, "UNAUTHORIZED", "Invalid MFA or recovery code.");
    }

    const { rawToken, expiresAt } = await db.transaction(async (tx) => {
      const now = new Date();
      if (usedRecoveryHash) {
        const remaining = (u.mfaRecoveryCodesHash ?? []).filter((h) => h !== usedRecoveryHash);
        await tx
          .update(users)
          .set({ mfaRecoveryCodesHash: remaining })
          .where(eq(users.id, u.id));
      }

      const s = await createAdminSessionTx(tx, {
        config,
        userId: u.id,
        userAgent: request.headers["user-agent"],
        ipHash,
        mfaVerifiedAt: now,
        revokeOldTokenHash: admin.sessionTokenHash,
      });

      await tx.insert(auditEvents).values({
        actorId: u.id,
        actorRole: u.role,
        action: usedRecoveryHash ? "admin.mfa.recovery_used" : "admin.mfa.verified",
        entityType: "user",
        entityId: u.id,
        ipHash,
        requestId: request.id,
      });
      return s;
    });

    setAdminCookie(reply, config, rawToken, expiresAt);
    return { verified: true };
  });

  app.post("/api/v1/admin/auth/logout", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { allowPendingMfa: true });
    await db
      .update(sessions)
      .set({ revokedAt: new Date(), revocationReason: "logout" })
      .where(eq(sessions.tokenHash, admin.sessionTokenHash));
    clearAdminCookie(reply, config);
    return reply.code(204).send();
  });

  app.get("/api/v1/admin/auth/me", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { allowPendingMfa: true });
    const [u] = await db.select().from(users).where(eq(users.id, admin.id)).limit(1);
    if (!u) throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
    return {
      user: toSafeAdminUserDto(u),
      mfaVerified: admin.mfaVerified,
    };
  });

  app.post("/api/v1/admin/auth/forgot-password", async (request, reply) => {
    const body = z.object({ email: emailSchema }).strict().parse(request.body);
    const ipHash = ipHashOf(request);
    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `admin-forgot-ip:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 20,
    });
    await consumeSecurityCounter(db, {
      scope: "otp_send",
      rawKey: `admin-forgot:${body.email}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 3600,
      maxCount: 5,
    });

    const [u] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (u && isStaffRole(u.role) && u.status === "active") {
      const code = generateOtpCode();
      const codeHash = hashOtpCode(config.OTP_HMAC_PEPPER, u.id, "reset_password", code);
      await db.transaction(async (tx) => {
        await tx
          .update(emailOtps)
          .set({ invalidatedAt: new Date() })
          .where(
            and(
              eq(emailOtps.userId, u.id),
              eq(emailOtps.purpose, "reset_password"),
              isNull(emailOtps.consumedAt),
              isNull(emailOtps.invalidatedAt),
            ),
          );
        await tx.insert(emailOtps).values({
          userId: u.id,
          purpose: "reset_password",
          targetEmail: u.email,
          codeHash,
          expiresAt: new Date(Date.now() + OTP_TTL_MS),
          requestedIpHash: ipHash,
        });
        await enqueueEmailJob(tx, {
          userId: u.id,
          recipientEmail: u.email,
          template: "otp_reset",
          payload: { code },
        });
      });
      void outboxWorker.triggerPoll();
    }
    return reply.code(202).send({ message: "If eligible, a reset code has been sent." });
  });

  app.post("/api/v1/admin/auth/reset-password", async (request, reply) => {
    const body = z
      .object({
        email: emailSchema,
        code: otpCodeSchema,
        newPassword: passwordSchema,
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    await consumeSecurityCounter(db, {
      scope: "otp_verify",
      rawKey: `admin-reset-ip:${request.ip}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 20,
    });
    await consumeSecurityCounter(db, {
      scope: "otp_verify",
      rawKey: `admin-reset:${body.email}`,
      salt: config.IP_HASH_SALT,
      windowSeconds: 900,
      maxCount: 10,
    });

    const [u] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (!u || !isStaffRole(u.role) || u.status !== "active") {
      throw new AppError(400, "OTP_INVALID", "Invalid or expired verification code.");
    }

    const newHash = await hashPassword(body.newPassword);
    const err = await db.transaction(async (tx) => {
      const [otp] = await tx
        .select()
        .from(emailOtps)
        .where(
          and(
            eq(emailOtps.userId, u.id),
            eq(emailOtps.purpose, "reset_password"),
            isNull(emailOtps.consumedAt),
            isNull(emailOtps.invalidatedAt),
          ),
        )
        .orderBy(desc(emailOtps.createdAt))
        .limit(1)
        .for("update");
      if (!otp || otp.expiresAt <= new Date()) {
        return new AppError(400, "OTP_INVALID", "Invalid or expired verification code.");
      }
      const candidate = hashOtpCode(config.OTP_HMAC_PEPPER, u.id, "reset_password", body.code);
      if (!safeHexEqual(candidate, otp.codeHash)) {
        const next = otp.attempts + 1;
        await tx
          .update(emailOtps)
          .set({ attempts: next, ...(next >= otp.maxAttempts ? { invalidatedAt: new Date() } : {}) })
          .where(eq(emailOtps.id, otp.id));
        return next >= otp.maxAttempts
          ? new AppError(429, "OTP_LOCKED", "Too many incorrect attempts.")
          : new AppError(400, "OTP_INVALID", "Invalid verification code.");
      }
      await tx.update(emailOtps).set({ consumedAt: new Date() }).where(eq(emailOtps.id, otp.id));
      await tx
        .update(users)
        .set({ passwordHash: newHash, failedLoginCount: 0, lockedUntil: null })
        .where(eq(users.id, u.id));
      // Revoke ALL user + admin sessions!
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revocationReason: "password_reset" })
        .where(and(eq(sessions.userId, u.id), isNull(sessions.revokedAt)));
      await tx.insert(auditEvents).values({
        actorId: u.id,
        actorRole: u.role,
        action: "admin.auth.password_reset",
        entityType: "user",
        entityId: u.id,
        ipHash,
        requestId: request.id,
      });
      await enqueueEmailJob(tx, {
        userId: u.id,
        recipientEmail: u.email,
        template: "password_changed_notice",
        payload: {},
      });
      return null;
    });

    if (err) throw err;
    void outboxWorker.triggerPoll();
    clearAdminCookie(reply, config);
    return { reset: true };
  });

  // =========================================================================
  // 2. USER REPORTS & APPEALS (regular verified/suspended users)
  // =========================================================================
  app.post("/api/v1/reports", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const body = z
      .object({
        targetType: z.enum(["listing", "user", "borrow_request", "enquiry", "claim"]),
        targetId: uuidSchema,
        reason: z.enum([
          "scam",
          "spam",
          "prohibited_item",
          "harassment",
          "fake_listing",
          "privacy_leak",
          "dispute",
          "other",
        ]),
        details: z.string().trim().max(1500).optional(),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: "/api/v1/reports",
        requestBody: request.body,
      },
      async () => {
        await consumeSecurityCounter(db, {
          scope: "report_create",
          rawKey: `user:${authUser.id}`,
          salt: config.IP_HASH_SALT,
          windowSeconds: 86_400,
          maxCount: 10,
        });

        const defaultPriority =
          body.reason === "privacy_leak" || body.reason === "scam" ? "high" : "medium";

        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(reports)
            .values({
              reporterId: authUser.id,
              targetType: body.targetType,
              targetId: body.targetId,
              reason: body.reason,
              priority: defaultPriority,
              details: body.details ?? null,
            })
            .returning();

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "report.created",
            entityType: "report",
            entityId: row!.id,
            metadata: { targetType: body.targetType, reason: body.reason },
            ipHash,
            requestId: request.id,
          });
          return row!;
        });

        return { statusCode: 201, body: { report: created } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // Allow-listed for suspended/restricted users to appeal their own action!
  app.post("/api/v1/appeals", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowSuspended: true,
      allowRestricted: true,
      requireVerified: true,
    });
    const body = z
      .object({
        moderationActionId: uuidSchema,
        reason: z.string().trim().min(10).max(1500),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const [action] = await db
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.id, body.moderationActionId))
      .limit(1);

    if (!action || action.targetType !== "user" || action.targetId !== authUser.id) {
      throw new AppError(404, "NOT_FOUND", "Moderation action not found.");
    }
    if (action.action === "warn") {
      throw new AppError(400, "VALIDATION_ERROR", "Warnings are not eligible for appeal.");
    }
    if (Date.now() - action.createdAt.getTime() > APPEAL_WINDOW_MS) {
      throw new AppError(400, "VALIDATION_ERROR", "Appeal window (30 days) has expired.");
    }

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(appeals)
        .values({
          moderationActionId: action.id,
          appellantId: authUser.id,
          reason: body.reason,
        })
        .returning();

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "appeal.created",
        entityType: "appeal",
        entityId: row!.id,
        ipHash,
        requestId: request.id,
      });
      return row!;
    });

    return reply.code(201).send({ appeal: created });
  });

  // =========================================================================
  // 3. ADMIN DASHBOARD (support+)
  // =========================================================================
  app.get("/api/v1/admin/dashboard", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "support" });

    const [userStats, listingStats, borrowStats, reportStats, emailStats] = await Promise.all([
      db.execute<{ total: string; active: string; suspended: string; banned: string }>(sql`
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status = 'active') AS active,
          COUNT(*) FILTER (WHERE status = 'suspended') AS suspended,
          COUNT(*) FILTER (WHERE status = 'banned') AS banned
        FROM users WHERE status <> 'deleted'
      `),
      db.execute<{ total: string; active: string; hidden: string }>(sql`
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status = 'active' AND deleted_at IS NULL) AS active,
          COUNT(*) FILTER (WHERE status = 'hidden') AS hidden
        FROM listings
      `),
      db.execute<{ pending: string; active: string; completed: string; disputed: string }>(sql`
        SELECT
          COUNT(*) FILTER (WHERE status = 'pending') AS pending,
          COUNT(*) FILTER (WHERE status IN ('approved', 'handover_pending', 'active', 'return_pending')) AS active,
          COUNT(*) FILTER (WHERE status = 'completed') AS completed,
          COUNT(*) FILTER (WHERE status = 'disputed') AS disputed
        FROM borrow_requests
      `),
      db.execute<{ open_total: string; critical: string; high: string }>(sql`
        SELECT
          COUNT(*) FILTER (WHERE status IN ('open', 'assigned', 'reviewing')) AS open_total,
          COUNT(*) FILTER (WHERE status IN ('open', 'assigned', 'reviewing') AND priority = 'critical') AS critical,
          COUNT(*) FILTER (WHERE status IN ('open', 'assigned', 'reviewing') AND priority = 'high') AS high
        FROM reports
      `),
      db.execute<{ pending: string; dead: string }>(sql`
        SELECT
          COUNT(*) FILTER (WHERE status IN ('pending', 'failed')) AS pending,
          COUNT(*) FILTER (WHERE status = 'dead') AS dead
        FROM notification_jobs
      `),
    ]);

    return {
      stats: {
        users: {
          total: Number(userStats.rows[0]?.total ?? 0),
          active: Number(userStats.rows[0]?.active ?? 0),
          suspended: Number(userStats.rows[0]?.suspended ?? 0),
          banned: Number(userStats.rows[0]?.banned ?? 0),
        },
        listings: {
          total: Number(listingStats.rows[0]?.total ?? 0),
          active: Number(listingStats.rows[0]?.active ?? 0),
          hidden: Number(listingStats.rows[0]?.hidden ?? 0),
        },
        borrows: {
          pending: Number(borrowStats.rows[0]?.pending ?? 0),
          active: Number(borrowStats.rows[0]?.active ?? 0),
          completed: Number(borrowStats.rows[0]?.completed ?? 0),
          disputed: Number(borrowStats.rows[0]?.disputed ?? 0),
        },
        reports: {
          open: Number(reportStats.rows[0]?.open_total ?? 0),
          critical: Number(reportStats.rows[0]?.critical ?? 0),
          high: Number(reportStats.rows[0]?.high ?? 0),
        },
        outbox: {
          pending: Number(emailStats.rows[0]?.pending ?? 0),
          dead: Number(emailStats.rows[0]?.dead ?? 0),
        },
      },
    };
  });

  // =========================================================================
  // 4. USER MANAGEMENT & ROLE ASSIGNMENT
  // =========================================================================
  app.get("/api/v1/admin/users", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "support" });
    const q = paginationQuerySchema
      .extend({
        q: z.string().trim().max(80).optional(),
        role: z.enum(["user", "support", "moderator", "admin", "super_admin"]).optional(),
        status: z.enum(["active", "restricted", "suspended", "banned", "deleted"]).optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const parts = [sql`true`];
    if (q.role) parts.push(sql`${users.role} = ${q.role}::user_role`);
    if (q.status) parts.push(sql`${users.status} = ${q.status}::user_status`);
    if (q.q) {
      parts.push(sql`(${users.displayName} ILIKE ${`%${q.q}%`} OR ${users.email}::text ILIKE ${`%${q.q}%`})`);
    }
    if (cursor) {
      parts.push(
        sql`(${users.createdAt} < ${cursor.ts}::timestamptz OR (${users.createdAt} = ${cursor.ts}::timestamptz AND ${users.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(users)
      .where(and(...parts))
      .orderBy(desc(users.createdAt), desc(users.id))
      .limit(q.limit + 1);
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];

    return {
      data: page.map(toSafeAdminUserDto),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  app.get("/api/v1/admin/users/:id", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "support" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const [u] = await db.select().from(users).where(eq(users.id, params.id)).limit(1);
    if (!u) throw new AppError(404, "NOT_FOUND", "User not found.");

    const [recentListings, recentBorrows, recentReports, recentActions] = await Promise.all([
      db
        .select({ id: listings.id, shortId: listings.shortId, title: listings.title, status: listings.status })
        .from(listings)
        .where(eq(listings.ownerId, u.id))
        .orderBy(desc(listings.createdAt))
        .limit(10),
      db
        .select({
          id: borrowRequests.id,
          listingId: borrowRequests.listingId,
          status: borrowRequests.status,
          startDate: borrowRequests.startDate,
          endDate: borrowRequests.endDate,
          createdAt: borrowRequests.createdAt,
        })
        .from(borrowRequests)
        .where(sql`(${borrowRequests.borrowerId} = ${u.id}::uuid OR ${borrowRequests.ownerId} = ${u.id}::uuid)`)
        .orderBy(desc(borrowRequests.createdAt))
        .limit(10),
      db
        .select({
          id: reports.id,
          targetType: reports.targetType,
          reason: reports.reason,
          priority: reports.priority,
          status: reports.status,
          createdAt: reports.createdAt,
        })
        .from(reports)
        .where(and(eq(reports.targetType, "user"), eq(reports.targetId, u.id)))
        .orderBy(desc(reports.createdAt))
        .limit(10),
      db
        .select()
        .from(moderationActions)
        .where(and(eq(moderationActions.targetType, "user"), eq(moderationActions.targetId, u.id)))
        .orderBy(desc(moderationActions.createdAt))
        .limit(20),
    ]);

    return {
      user: toSafeAdminUserDto(u),
      activity: { recentListings, recentBorrows, recentReports, recentActions },
    };
  });

  app.post("/api/v1/admin/users/:id/moderate", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "moderator" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        action: z.enum(["warn", "restrict", "suspend", "ban", "reinstate"]),
        reason: z.string().trim().min(5).max(500),
        expiresAt: z.string().datetime().optional(),
        confirmPassword: z.string().optional(),
        totpCode: z.string().optional(),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const needsAdmin = ["suspend", "ban", "reinstate"].includes(body.action);
    if (needsAdmin && ROLE_RANK[admin.role] < ROLE_RANK.admin) {
      throw new AppError(403, "FORBIDDEN", "Admin role required for suspend, ban, or reinstate.");
    }
    if (params.id === admin.id) {
      throw new AppError(400, "VALIDATION_ERROR", "You cannot moderate your own account.");
    }
    if (body.expiresAt !== undefined) {
      if (body.action !== "restrict" && body.action !== "suspend") {
        throw new AppError(400, "VALIDATION_ERROR", "expiresAt is only valid for restrict or suspend.");
      }
      if (new Date(body.expiresAt).getTime() <= Date.now()) {
        throw new AppError(400, "VALIDATION_ERROR", "expiresAt must be in the future.");
      }
    }
    if (body.action === "ban" || body.action === "suspend") {
      const [precheck] = await db
        .select({ role: users.role, status: users.status })
        .from(users)
        .where(eq(users.id, params.id))
        .limit(1);
      if (!precheck) throw new AppError(404, "NOT_FOUND", "User not found.");
      if (precheck.status === "deleted") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", "Deleted accounts cannot be moderated.");
      }
      if (ROLE_RANK[precheck.role] >= ROLE_RANK[admin.role] && admin.role !== "super_admin") {
        throw new AppError(403, "FORBIDDEN", "Cannot moderate an account with equal or higher role.");
      }
      await verifyStepUp(admin.id, {
        confirmPassword: body.confirmPassword,
        totpCode: body.totpCode,
        requireTotpIfEnabled: true,
      });
    }

    const updatedUser = await db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(users)
        .where(eq(users.id, params.id))
        .limit(1)
        .for("update");
      if (!target) throw new AppError(404, "NOT_FOUND", "User not found.");
      if (target.status === "deleted") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", "Deleted accounts cannot be moderated.");
      }

      if (ROLE_RANK[target.role] >= ROLE_RANK[admin.role] && admin.role !== "super_admin") {
        throw new AppError(403, "FORBIDDEN", "Cannot moderate an account with equal or higher role.");
      }

      const modActionType =
        body.action === "warn"
          ? "warn"
          : body.action === "restrict"
            ? "restrict_user"
            : body.action === "suspend"
              ? "suspend_user"
              : body.action === "ban"
                ? "ban_user"
                : "reinstate_user";

      const expDate = body.expiresAt ? new Date(body.expiresAt) : null;
      let userRow = target;

      if (body.action !== "warn") {
        const nextStatus =
          body.action === "restrict"
            ? "restricted"
            : body.action === "suspend"
              ? "suspended"
              : body.action === "ban"
                ? "banned"
                : "active";

        const [u2] = await tx
          .update(users)
          .set({
            status: nextStatus,
            restrictedUntil: body.action === "restrict" ? expDate : null,
            suspendedUntil: body.action === "suspend" ? expDate : null,
          })
          .where(eq(users.id, target.id))
          .returning();
        userRow = u2!;
      }

      if (body.action === "suspend" || body.action === "ban") {
        await tx
          .update(sessions)
          .set({
            revokedAt: new Date(),
            revocationReason: body.action === "ban" ? "banned" : "suspended",
          })
          .where(and(eq(sessions.userId, target.id), isNull(sessions.revokedAt)));
        if (body.action === "ban") {
          await tx
            .update(contactAccessGrants)
            .set({ status: "revoked", revokedBy: admin.id, revokedAt: new Date(), revocationReason: "banned" })
            .where(
              and(
                eq(contactAccessGrants.grantorId, target.id),
                eq(contactAccessGrants.status, "active"),
              ),
            );
        }
      }

      await tx.insert(moderationActions).values({
        moderatorId: admin.id,
        targetType: "user",
        targetId: target.id,
        action: modActionType,
        reason: body.reason,
        expiresAt: expDate,
      });

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: `moderation.user.${body.action}`,
        entityType: "user",
        entityId: target.id,
        metadata: { reason: body.reason },
        ipHash,
        requestId: request.id,
      });

      await enqueueEmailJob(tx, {
        userId: target.id,
        recipientEmail: target.email,
        template: "generic_notice",
        payload: {
          subject: "ShareHub account moderation update",
          message: `Action taken on your account: ${body.action}. Reason: ${body.reason}`,
        },
      });

      return userRow;
    });

    void outboxWorker.triggerPoll();
    return { user: toSafeAdminUserDto(updatedUser) };
  });

  app.post("/api/v1/admin/users/:id/role", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "super_admin" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        role: z.enum(["user", "support", "moderator", "admin", "super_admin"]),
        reason: z.string().trim().min(5).max(500),
        confirmPassword: z.string(),
        totpCode: z.string(),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    if (params.id === admin.id) {
      throw new AppError(400, "VALIDATION_ERROR", "You cannot modify your own role.");
    }
    await verifyStepUp(admin.id, {
      confirmPassword: body.confirmPassword,
      totpCode: body.totpCode,
      requireTotpIfEnabled: true,
    });

    const updated = await db.transaction(async (tx) => {
      const [target] = await tx.select().from(users).where(eq(users.id, params.id)).limit(1).for("update");
      if (!target) throw new AppError(404, "NOT_FOUND", "User not found.");

      const [res] = await tx
        .update(users)
        .set({ role: body.role as UserRole })
        .where(eq(users.id, target.id))
        .returning();

      // Revoke target's admin sessions so new privileges take effect cleanly on re-login.
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revocationReason: "role_changed" })
        .where(
          and(
            eq(sessions.userId, target.id),
            eq(sessions.scope, "admin"),
            isNull(sessions.revokedAt),
          ),
        );

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "admin.role_changed",
        entityType: "user",
        entityId: target.id,
        metadata: { fromRole: target.role, toRole: body.role, reason: body.reason },
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    return { user: toSafeAdminUserDto(updated) };
  });

  // =========================================================================
  // 5. LISTINGS, BORROWS, DISPUTES, REPORTS, APPEALS & TAXONOMY
  // =========================================================================
  app.get("/api/v1/admin/listings", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "support" });
    const q = paginationQuerySchema
      .extend({
        status: z.enum(["draft", "active", "paused", "completed", "expired", "hidden", "removed"]).optional(),
        kind: z.enum(["lend", "sell", "lost", "found", "wanted"]).optional(),
        reportedOnly: z.enum(["true", "false"]).optional(),
        q: z.string().trim().max(80).optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const parts = [sql`true`];
    if (q.status) parts.push(sql`${listings.status} = ${q.status}::listing_status`);
    if (q.kind) parts.push(sql`${listings.kind} = ${q.kind}::listing_kind`);
    if (q.q) parts.push(sql`${listings.title} ILIKE ${`%${q.q}%`}`);
    if (q.reportedOnly === "true") {
      parts.push(sql`EXISTS (
        SELECT 1 FROM reports r
        WHERE r.target_type = 'listing' AND r.target_id = ${listings.id}
          AND r.status IN ('open', 'assigned', 'reviewing')
      )`);
    }
    if (cursor) {
      parts.push(
        sql`(${listings.createdAt} < ${cursor.ts}::timestamptz OR (${listings.createdAt} = ${cursor.ts}::timestamptz AND ${listings.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select({
        id: listings.id,
        shortId: listings.shortId,
        slug: listings.slug,
        ownerId: listings.ownerId,
        communityId: listings.communityId,
        categoryId: listings.categoryId,
        kind: listings.kind,
        status: listings.status,
        title: listings.title,
        description: listings.description,
        approxArea: listings.approxArea,
        publishedAt: listings.publishedAt,
        expiresAt: listings.expiresAt,
        createdAt: listings.createdAt,
        updatedAt: listings.updatedAt,
        deletedAt: listings.deletedAt,
      })
      .from(listings)
      .where(and(...parts))
      .orderBy(desc(listings.createdAt), desc(listings.id))
      .limit(q.limit + 1);
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];

    return {
      data: page,
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  app.post("/api/v1/admin/listings/:id/moderate", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "moderator" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        action: z.enum(["hide", "restore", "remove"]),
        reason: z.string().trim().min(5).max(500),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(listings).where(eq(listings.id, params.id)).limit(1).for("update");
      if (!row) throw new AppError(404, "NOT_FOUND", "Listing not found.");

      const nextStatus =
        body.action === "hide" ? "hidden" : body.action === "restore" ? "active" : "removed";
      const modAction =
        body.action === "hide"
          ? "hide_listing"
          : body.action === "restore"
            ? "restore_listing"
            : "remove_listing";

      const [res] = await tx
        .update(listings)
        .set({
          status: nextStatus,
          ...(body.action === "remove" ? { deletedAt: new Date() } : {}),
          ...(body.action === "restore" ? { deletedAt: null } : {}),
        })
        .where(eq(listings.id, row.id))
        .returning();

      await tx.insert(moderationActions).values({
        moderatorId: admin.id,
        targetType: "listing",
        targetId: row.id,
        action: modAction,
        reason: body.reason,
      });

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: `moderation.listing.${body.action}`,
        entityType: "listing",
        entityId: row.id,
        metadata: { reason: body.reason },
        ipHash,
        requestId: request.id,
      });

      const [owner] = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, row.ownerId))
        .limit(1);
      if (owner) {
        await enqueueEmailJob(tx, {
          userId: owner.id,
          recipientEmail: owner.email,
          template: "generic_notice",
          payload: {
            subject: "ShareHub listing moderation update",
            message: `Your listing "${row.title}" was updated (${body.action}). Reason: ${body.reason}`,
          },
        });
      }

      return res!;
    });

    void outboxWorker.triggerPoll();
    return { listing: updated };
  });

  app.get("/api/v1/admin/borrow-requests", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "support" });
    const q = paginationQuerySchema
      .extend({
        status: z
          .enum([
            "pending",
            "approved",
            "rejected",
            "cancelled",
            "handover_pending",
            "active",
            "return_pending",
            "completed",
            "disputed",
          ])
          .optional(),
        disputedOnly: z.enum(["true", "false"]).optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);
    const parts = [sql`true`];
    if (q.disputedOnly === "true") {
      parts.push(sql`${borrowRequests.status} = 'disputed'::borrow_status`);
    } else if (q.status) {
      parts.push(sql`${borrowRequests.status} = ${q.status}::borrow_status`);
    }
    if (cursor) {
      parts.push(
        sql`(${borrowRequests.createdAt} < ${cursor.ts}::timestamptz OR (${borrowRequests.createdAt} = ${cursor.ts}::timestamptz AND ${borrowRequests.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(borrowRequests)
      .where(and(...parts))
      .orderBy(desc(borrowRequests.createdAt), desc(borrowRequests.id))
      .limit(q.limit + 1);
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];

    return {
      data: page.map((r) => ({
        ...r,
        agreedRentPaise: Number(r.agreedRentPaise),
        agreedDepositPaise: Number(r.agreedDepositPaise),
      })),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  app.post("/api/v1/admin/borrow-requests/:id/resolve-dispute", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "support" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        outcome: z.enum(["completed", "cancelled"]),
        resolutionNote: z.string().trim().min(5).max(500),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(borrowRequests)
        .where(eq(borrowRequests.id, params.id))
        .limit(1)
        .for("update");
      if (!row) throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
      if (row.status !== "disputed") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", "Only disputed requests can be resolved here.");
      }

      const now = new Date();
      const [res] = await tx
        .update(borrowRequests)
        .set({
          status: body.outcome,
          decisionNote: body.resolutionNote,
          stateDeadlineAt: null,
          ...(body.outcome === "completed" ? { completedAt: now } : {}),
        })
        .where(eq(borrowRequests.id, row.id))
        .returning();

      await tx
        .update(reports)
        .set({
          status: "resolved",
          resolvedBy: admin.id,
          resolutionNote: body.resolutionNote,
          resolvedAt: now,
        })
        .where(
          and(
            eq(reports.targetType, "borrow_request"),
            eq(reports.targetId, row.id),
            inArray(reports.status, ["open", "assigned", "reviewing"]),
          ),
        );

      const grantExpiryMs = body.outcome === "completed" ? 7 * DAY_MS : DAY_MS;
      await tx
        .update(contactAccessGrants)
        .set({ expiresAt: new Date(now.getTime() + grantExpiryMs) })
        .where(
          and(
            eq(contactAccessGrants.contextType, "borrow_request"),
            eq(contactAccessGrants.contextId, row.id),
            eq(contactAccessGrants.status, "active"),
          ),
        );

      if (body.outcome === "completed") {
        await tx
          .update(users)
          .set({ completedBorrowsCount: sql`${users.completedBorrowsCount} + 1` })
          .where(inArray(users.id, [row.ownerId, row.borrowerId]));
      }

      const parties = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(inArray(users.id, [row.ownerId, row.borrowerId]));
      for (const p of parties) {
        await enqueueEmailJob(tx, {
          userId: p.id,
          recipientEmail: p.email,
          template: "generic_notice",
          payload: {
            subject: "ShareHub dispute resolved",
            message: `Your borrow request dispute has been resolved as "${body.outcome}". Note: ${body.resolutionNote}`,
          },
        });
      }

      await tx.insert(borrowEvents).values({
        borrowRequestId: row.id,
        actorId: admin.id,
        actorRole: admin.role,
        fromStatus: "disputed",
        toStatus: body.outcome,
        eventType: "resolved",
        note: body.resolutionNote,
      });

      await tx.insert(moderationActions).values({
        moderatorId: admin.id,
        targetType: "borrow_request",
        targetId: row.id,
        action: "resolve_dispute",
        reason: body.resolutionNote,
      });

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "moderation.dispute_resolved",
        entityType: "borrow_request",
        entityId: row.id,
        metadata: { outcome: body.outcome },
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    void outboxWorker.triggerPoll();
    return {
      request: {
        ...updated,
        agreedRentPaise: Number(updated.agreedRentPaise),
        agreedDepositPaise: Number(updated.agreedDepositPaise),
      },
    };
  });

  app.get("/api/v1/admin/reports", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "support" });
    const q = paginationQuerySchema
      .extend({
        status: z.enum(["open", "assigned", "reviewing", "resolved", "dismissed"]).optional(),
        priority: z.enum(["low", "medium", "high", "critical"]).optional(),
        assignedTo: uuidSchema.optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const parts = [sql`true`];
    if (q.status) parts.push(sql`${reports.status} = ${q.status}::report_status`);
    if (q.priority) parts.push(sql`${reports.priority} = ${q.priority}::report_priority`);
    if (q.assignedTo) parts.push(sql`${reports.assignedModeratorId} = ${q.assignedTo}::uuid`);
    if (cursor) {
      parts.push(
        sql`(${reports.createdAt} > ${cursor.ts}::timestamptz OR (${reports.createdAt} = ${cursor.ts}::timestamptz AND ${reports.id} > ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(reports)
      .where(and(...parts))
      .orderBy(desc(reports.priority), reports.createdAt, reports.id)
      .limit(q.limit + 1);
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];

    return {
      data: page,
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  app.post("/api/v1/admin/reports/:id/assign", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "moderator" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        moderatorId: uuidSchema.optional(),
        priority: z.enum(["low", "medium", "high", "critical"]).optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const ipHash = ipHashOf(request);
    const assigneeId = body.moderatorId ?? admin.id;

    const updated = await db.transaction(async (tx) => {
      if (assigneeId !== admin.id) {
        const [assignee] = await tx
          .select({ id: users.id, role: users.role, status: users.status })
          .from(users)
          .where(eq(users.id, assigneeId))
          .limit(1);
        if (!assignee || !isStaffRole(assignee.role) || assignee.status !== "active") {
          throw new AppError(400, "VALIDATION_ERROR", "Assignee must be an active staff account.");
        }
      }

      const [res] = await tx
        .update(reports)
        .set({
          assignedModeratorId: assigneeId,
          status: "assigned",
          ...(body.priority ? { priority: body.priority } : {}),
        })
        .where(eq(reports.id, params.id))
        .returning();
      if (!res) throw new AppError(404, "NOT_FOUND", "Report not found.");

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "report.assigned",
        entityType: "report",
        entityId: res.id,
        metadata: { assignedTo: assigneeId, priority: res.priority },
        ipHash,
        requestId: request.id,
      });

      return res;
    });

    return { report: updated };
  });

  app.post("/api/v1/admin/reports/:id/resolve", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "moderator" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        status: z.enum(["resolved", "dismissed"]),
        resolutionNote: z.string().trim().min(5).max(500),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(reports).where(eq(reports.id, params.id)).limit(1).for("update");
      if (!row) throw new AppError(404, "NOT_FOUND", "Report not found.");
      if (row.status === "resolved" || row.status === "dismissed") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", "Report is already closed.");
      }

      const [res] = await tx
        .update(reports)
        .set({
          status: body.status,
          resolvedBy: admin.id,
          resolutionNote: body.resolutionNote,
          resolvedAt: new Date(),
        })
        .where(eq(reports.id, row.id))
        .returning();

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: `report.${body.status}`,
        entityType: "report",
        entityId: row.id,
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    return { report: updated };
  });

  app.get("/api/v1/admin/appeals", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "admin" });
    const q = paginationQuerySchema
      .extend({
        status: z.enum(["open", "under_review", "upheld", "overturned"]).optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const parts = [sql`true`];
    if (q.status) parts.push(sql`${appeals.status} = ${q.status}::appeal_status`);
    if (cursor) {
      parts.push(
        sql`(${appeals.createdAt} < ${cursor.ts}::timestamptz OR (${appeals.createdAt} = ${cursor.ts}::timestamptz AND ${appeals.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(appeals)
      .where(and(...parts))
      .orderBy(desc(appeals.createdAt), desc(appeals.id))
      .limit(q.limit + 1);
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];

    return {
      data: page,
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  app.post("/api/v1/admin/appeals/:id/decide", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "admin" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        status: z.enum(["upheld", "overturned"]),
        decisionNote: z.string().trim().min(5).max(500),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const updated = await db.transaction(async (tx) => {
      const [ap] = await tx.select().from(appeals).where(eq(appeals.id, params.id)).limit(1).for("update");
      if (!ap) throw new AppError(404, "NOT_FOUND", "Appeal not found.");
      if (ap.status === "upheld" || ap.status === "overturned") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", "Appeal already decided.");
      }

      const [origAction] = await tx
        .select()
        .from(moderationActions)
        .where(eq(moderationActions.id, ap.moderationActionId))
        .limit(1);
      if (origAction && origAction.moderatorId === admin.id && admin.role !== "super_admin") {
        throw new AppError(403, "FORBIDDEN", "Cannot decide an appeal on your own moderation action.");
      }

      const [res] = await tx
        .update(appeals)
        .set({
          status: body.status,
          reviewedBy: admin.id,
          decisionNote: body.decisionNote,
          decidedAt: new Date(),
        })
        .where(eq(appeals.id, ap.id))
        .returning();

      if (body.status === "overturned") {
        const [targetUser] = await tx
          .select({ status: users.status })
          .from(users)
          .where(eq(users.id, ap.appellantId))
          .limit(1)
          .for("update");
        if (targetUser && (targetUser.status === "suspended" || targetUser.status === "restricted")) {
          await tx
            .update(users)
            .set({ status: "active", suspendedUntil: null, restrictedUntil: null })
            .where(eq(users.id, ap.appellantId));
          await tx.insert(moderationActions).values({
            moderatorId: admin.id,
            targetType: "user",
            targetId: ap.appellantId,
            action: "reinstate_user",
            reason: `Appeal overturned: ${body.decisionNote}`,
          });
        }
      }

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: `appeal.${body.status}`,
        entityType: "appeal",
        entityId: ap.id,
        ipHash,
        requestId: request.id,
      });

      const [appellant] = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, ap.appellantId))
        .limit(1);
      if (appellant) {
        await enqueueEmailJob(tx, {
          userId: appellant.id,
          recipientEmail: appellant.email,
          template: "generic_notice",
          payload: {
            subject: "ShareHub appeal decision",
            message: `Your appeal has been ${body.status}. Note: ${body.decisionNote}`,
          },
        });
      }

      return res!;
    });

    void outboxWorker.triggerPoll();
    return { appeal: updated };
  });

  // Taxonomy (admin+)
  app.get("/api/v1/admin/communities", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "admin" });
    return { data: await db.select().from(communities).orderBy(communities.city, communities.name) };
  });

  app.post("/api/v1/admin/communities", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "admin" });
    const body = z
      .object({
        name: z.string().trim().min(2).max(80),
        city: z.string().trim().min(2).max(60),
        state: z.string().trim().min(2).max(60),
        pincode: z.string().regex(/^[1-9]\d{5}$/).optional(),
      })
      .strict()
      .parse(request.body);
    const slug = slugify(`${body.name}-${body.city}`, 80);
    const ipHash = ipHashOf(request);
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(communities)
        .values({ ...body, slug, isActive: true })
        .returning();
      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "community.created",
        entityType: "community",
        entityId: created!.id,
        ipHash,
        requestId: request.id,
      });
      return created!;
    });
    return reply.code(201).send({ community: row });
  });

  app.patch("/api/v1/admin/communities/:id", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "admin" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        name: z.string().trim().min(2).max(80).optional(),
        city: z.string().trim().min(2).max(60).optional(),
        state: z.string().trim().min(2).max(60).optional(),
        pincode: z.string().regex(/^[1-9]\d{5}$/).nullable().optional(),
        isActive: z.boolean().optional(),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const row = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(communities)
        .set(body)
        .where(eq(communities.id, params.id))
        .returning();
      if (!updated) throw new AppError(404, "NOT_FOUND", "Community not found.");
      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "community.updated",
        entityType: "community",
        entityId: updated.id,
        ipHash,
        requestId: request.id,
      });
      return updated;
    });
    return { community: row };
  });

  app.get("/api/v1/admin/categories", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "admin" });
    return { data: await db.select().from(categories).orderBy(categories.sortOrder, categories.name) };
  });

  app.post("/api/v1/admin/categories", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "admin" });
    const body = z
      .object({
        name: z.string().trim().min(2).max(60),
        allowedKinds: z.array(z.enum(["lend", "sell", "lost", "found", "wanted"])).min(1),
        sortOrder: z.number().int().min(0).max(999).default(50),
      })
      .strict()
      .parse(request.body);
    const slug = slugify(body.name, 60);
    const ipHash = ipHashOf(request);
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(categories)
        .values({ name: body.name, slug, allowedKinds: body.allowedKinds, sortOrder: body.sortOrder })
        .returning();
      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "category.created",
        entityType: "category",
        entityId: created!.id,
        ipHash,
        requestId: request.id,
      });
      return created!;
    });
    return reply.code(201).send({ category: row });
  });

  app.patch("/api/v1/admin/categories/:id", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "admin" });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = z
      .object({
        name: z.string().trim().min(2).max(60).optional(),
        allowedKinds: z.array(z.enum(["lend", "sell", "lost", "found", "wanted"])).min(1).optional(),
        sortOrder: z.number().int().min(0).max(999).optional(),
        isActive: z.boolean().optional(),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const row = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(categories)
        .set(body)
        .where(eq(categories.id, params.id))
        .returning();
      if (!updated) throw new AppError(404, "NOT_FOUND", "Category not found.");
      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "category.updated",
        entityType: "category",
        entityId: updated.id,
        ipHash,
        requestId: request.id,
      });
      return updated;
    });
    return { category: row };
  });

  // =========================================================================
  // 6. PLATFORM SETTINGS, AUDIT LOGS & OPS
  // =========================================================================
  app.get("/api/v1/admin/settings", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "admin" });
    const rows = await db.select().from(platformSettings).orderBy(platformSettings.key);
    return { settings: rows };
  });

  app.patch("/api/v1/admin/settings/:key", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "super_admin" });
    const params = z.object({ key: z.string().min(2).max(80) }).parse(request.params);
    const body = z
      .object({
        value: z.union([z.number(), z.boolean(), z.string()]),
        reason: z.string().trim().min(5).max(300),
        confirmPassword: z.string(),
        totpCode: z.string(),
      })
      .strict()
      .parse(request.body);
    const ipHash = ipHashOf(request);

    const valueSchema = SETTING_SCHEMAS[params.key];
    if (valueSchema) {
      const check = valueSchema.safeParse(body.value);
      if (!check.success) {
        throw new AppError(400, "VALIDATION_ERROR", `Invalid value for setting '${params.key}'.`);
      }
    }

    await verifyStepUp(admin.id, {
      confirmPassword: body.confirmPassword,
      totpCode: body.totpCode,
      requireTotpIfEnabled: true,
    });

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(platformSettings)
        .where(eq(platformSettings.key, params.key))
        .limit(1)
        .for("update");
      if (!existing) throw new AppError(404, "NOT_FOUND", "Setting not found.");

      const [res] = await tx
        .update(platformSettings)
        .set({ value: body.value, updatedBy: admin.id })
        .where(eq(platformSettings.key, params.key))
        .returning();

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "settings.updated",
        entityType: "platform_setting",
        metadata: {
          key: params.key,
          before: existing.value,
          after: body.value,
          reason: body.reason,
        },
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    return { setting: updated };
  });

  app.get("/api/v1/admin/audit-events", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "admin" });
    const q = paginationQuerySchema
      .extend({
        entityType: z.string().max(40).optional(),
        entityId: uuidSchema.optional(),
        actorId: uuidSchema.optional(),
        action: z.string().max(80).optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const parts = [sql`true`];
    if (q.entityType) parts.push(sql`${auditEvents.entityType} = ${q.entityType}`);
    if (q.entityId) parts.push(sql`${auditEvents.entityId} = ${q.entityId}::uuid`);
    if (q.actorId) parts.push(sql`${auditEvents.actorId} = ${q.actorId}::uuid`);
    if (q.action) parts.push(sql`${auditEvents.action} = ${q.action}`);
    if (cursor) {
      parts.push(
        sql`(${auditEvents.createdAt} < ${cursor.ts}::timestamptz OR (${auditEvents.createdAt} = ${cursor.ts}::timestamptz AND ${auditEvents.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(auditEvents)
      .where(and(...parts))
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(q.limit + 1);
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];

    return {
      data: page,
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  app.get("/api/v1/admin/ops/status", async (request, reply) => {
    await requireAdminAuth(request, reply, { minRole: "admin" });
    const [outboxRes, orphanRes] = await Promise.all([
      db.execute<{ pending: string; failed: string; dead: string; oldest_pending_sec: string | null }>(sql`
        SELECT
          COUNT(*) FILTER (WHERE status = 'pending') AS pending,
          COUNT(*) FILTER (WHERE status = 'failed') AS failed,
          COUNT(*) FILTER (WHERE status = 'dead') AS dead,
          EXTRACT(EPOCH FROM (now() - MIN(created_at) FILTER (WHERE status IN ('pending', 'failed'))))::bigint AS oldest_pending_sec
        FROM notification_jobs
      `),
      db.execute<{ orphans: string }>(sql`
        SELECT COUNT(*) AS orphans
        FROM listing_images
        WHERE status IN ('initiated', 'uploaded', 'rejected', 'deleted')
          AND cleanup_after IS NOT NULL AND cleanup_after <= now()
      `),
    ]);
    return {
      ops: {
        worker: outboxWorker.getHeartbeat(),
        outbox: {
          pending: Number(outboxRes.rows[0]?.pending ?? 0),
          failed: Number(outboxRes.rows[0]?.failed ?? 0),
          dead: Number(outboxRes.rows[0]?.dead ?? 0),
          oldestPendingAgeSeconds:
            outboxRes.rows[0]?.oldest_pending_sec !== null &&
            outboxRes.rows[0]?.oldest_pending_sec !== undefined
              ? Math.max(0, Number(outboxRes.rows[0].oldest_pending_sec))
              : null,
        },
        dbPool: {
          totalCount: pool.totalCount,
          idleCount: pool.idleCount,
          waitingCount: pool.waitingCount,
        },
        orphanUploads: Number(orphanRes.rows[0]?.orphans ?? 0),
      },
    };
  });

  app.post("/api/v1/admin/ops/outbox/:jobId/replay", async (request, reply) => {
    const admin = await requireAdminAuth(request, reply, { minRole: "admin" });
    const params = z.object({ jobId: uuidSchema }).parse(request.params);
    const ipHash = ipHashOf(request);

    const updated = await db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(notificationJobs)
        .where(eq(notificationJobs.id, params.jobId))
        .limit(1)
        .for("update");
      if (!job) throw new AppError(404, "NOT_FOUND", "Notification job not found.");
      if (job.status !== "dead" && job.status !== "failed") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", "Only dead or failed jobs can be replayed.");
      }

      const [res] = await tx
        .update(notificationJobs)
        .set({ status: "pending", attempts: 0, nextRunAt: new Date(), lastError: null })
        .where(eq(notificationJobs.id, job.id))
        .returning({ id: notificationJobs.id, status: notificationJobs.status });

      await tx.insert(auditEvents).values({
        actorId: admin.id,
        actorRole: admin.role,
        action: "ops.outbox_replayed",
        entityType: "notification_job",
        entityId: job.id,
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    void outboxWorker.triggerPoll();
    return { job: updated };
  });
}
