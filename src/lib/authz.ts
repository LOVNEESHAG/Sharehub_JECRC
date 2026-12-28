import type { FastifyReply, FastifyRequest } from "fastify";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import { AppError } from "./errors.js";
import { hashSessionToken } from "./security.js";

export type UserRole = "user" | "moderator" | "admin";
export type UserStatus = "active" | "restricted" | "suspended" | "banned" | "deleted";

export interface AuthUser {
  id: string;
  role: UserRole;
  status: UserStatus;
  emailVerified: boolean;
  sessionTokenHash: string;
}

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function enforceCsrfOrigin(config: AppConfig) {
  const allowed = new Set(config.ALLOWED_ORIGINS.map((o) => o.toLowerCase()));

  return async function csrfHook(request: FastifyRequest): Promise<void> {
    if (SAFE_METHODS.has(request.method)) return;
    const hasSessionCookie = Boolean(request.cookies?.[config.SESSION_COOKIE_NAME]);
    if (!hasSessionCookie) return;

    const originHeader = request.headers.origin;
    const refererHeader = request.headers.referer;
    let requestOrigin: string | null = null;

    if (typeof originHeader === "string" && originHeader.length > 0) {
      requestOrigin = originHeader.toLowerCase();
    } else if (typeof refererHeader === "string" && refererHeader.length > 0) {
      try {
        requestOrigin = new URL(refererHeader).origin.toLowerCase();
      } catch {
        requestOrigin = null;
      }
    }

    if (!requestOrigin || !allowed.has(requestOrigin)) {
      throw new AppError(403, "FORBIDDEN", "Invalid or missing request origin.");
    }
  };
}

export async function resolveAuthUser(
  request: FastifyRequest,
  db: Database,
  cookieName: string,
): Promise<AuthUser | undefined> {
  const rawToken = request.cookies?.[cookieName];
  if (!rawToken || rawToken.length < 20) return undefined;

  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      userId: users.id,
      role: users.role,
      status: users.status,
      emailVerifiedAt: users.emailVerifiedAt,
      restrictedUntil: users.restrictedUntil,
      suspendedUntil: users.suspendedUntil,
      absoluteExpiresAt: sessions.absoluteExpiresAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now),
        gt(sessions.absoluteExpiresAt, now),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return undefined;

  if (row.status === "banned" || row.status === "deleted") {
    return undefined;
  }

  let effectiveStatus: UserStatus = row.status;
  if (
    row.status === "suspended" &&
    row.suspendedUntil !== null &&
    row.suspendedUntil <= now
  ) {
    effectiveStatus = "active";
  } else if (
    row.status === "restricted" &&
    row.restrictedUntil !== null &&
    row.restrictedUntil <= now
  ) {
    effectiveStatus = "active";
  }

  return {
    id: row.userId,
    role: row.role,
    status: effectiveStatus,
    emailVerified: row.emailVerifiedAt !== null,
    sessionTokenHash: tokenHash,
  };
}

export function createAuthGuards(db: Database, config: AppConfig) {
  async function requireAuth(
    request: FastifyRequest,
    _reply: FastifyReply,
    options?: { allowSuspended?: boolean; allowRestricted?: boolean; requireVerified?: boolean },
  ): Promise<AuthUser> {
    const user =
      request.authUser ?? (await resolveAuthUser(request, db, config.SESSION_COOKIE_NAME));
    if (!user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
    }
    request.authUser = user;

    if (user.status === "suspended" && !options?.allowSuspended) {
      throw new AppError(403, "ACCOUNT_RESTRICTED", "Account is currently suspended.");
    }
    if (user.status === "restricted" && !options?.allowRestricted && !options?.allowSuspended) {
      throw new AppError(403, "ACCOUNT_RESTRICTED", "Account is temporarily restricted.");
    }
    if ((options?.requireVerified ?? true) && !user.emailVerified) {
      throw new AppError(403, "EMAIL_NOT_VERIFIED", "Please verify your email first.");
    }
    return user;
  }

  function requireRole(allowedRoles: UserRole[]) {
    return async function roleGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
      const user = await requireAuth(request, reply, { requireVerified: true });
      if (!allowedRoles.includes(user.role)) {
        throw new AppError(403, "FORBIDDEN", "Insufficient permissions.");
      }
    };
  }

  return { requireAuth, requireRole };
}
