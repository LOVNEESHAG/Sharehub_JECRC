import type { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { AppError } from "./errors.js";
import { sha256Hex } from "./security.js";

export async function registerRateLimit(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute",
    keyGenerator: (req) => req.ip,
    errorResponseBuilder: (_req, context) => ({
      error: {
        code: "RATE_LIMITED",
        message: `Rate limit exceeded. Retry in ${Math.ceil(context.ttl / 1000)} seconds.`,
        requestId: _req.id,
      },
    }),
  });
}

/**
 * Restart-proof PostgreSQL-backed counter for security-sensitive quotas
 * (OTP sends/verifies, login failures, claims, reports).
 */
export async function consumeSecurityCounter(
  db: Database,
  params: {
    scope:
      | "otp_send"
      | "otp_verify"
      | "login"
      | "admin_login"
      | "mfa_verify"
      | "search"
      | "enquiry_create"
      | "claim_create"
      | "report_create"
      | "listing_create";
    rawKey: string;
    salt: string;
    windowSeconds: number;
    maxCount: number;
  },
): Promise<{ count: number; windowStart: Date }> {
  const keyHash = sha256Hex(`${params.salt}:${params.scope}:${params.rawKey.toLowerCase()}`);
  const nowMs = Date.now();
  const windowMs = params.windowSeconds * 1000;
  const windowStart = new Date(Math.floor(nowMs / windowMs) * windowMs);
  const expiresAt = new Date(windowStart.getTime() + windowMs);

  const result = await db.execute<{ count: number }>(sql`
    INSERT INTO security_counters (scope, key_hash, window_start, count, expires_at)
    VALUES (${params.scope}, ${keyHash}, ${windowStart}, 1, ${expiresAt})
    ON CONFLICT (scope, key_hash, window_start)
    DO UPDATE SET count = security_counters.count + 1
    RETURNING count
  `);

  const count = Number(result.rows[0]?.count ?? 1);
  if (count > params.maxCount) {
    throw new AppError(429, "RATE_LIMITED", "Too many attempts. Please try again later.");
  }

  return { count, windowStart };
}
