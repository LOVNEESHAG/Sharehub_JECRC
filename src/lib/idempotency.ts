import { and, eq, gt } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { idempotencyKeys } from "../db/schema.js";
import { AppError } from "./errors.js";
import { sha256Hex } from "./security.js";
import { idempotencyKeySchema } from "./validation.js";

export interface IdempotentResult<T> {
  replayed: boolean;
  statusCode: number;
  body: T;
}

/**
 * DB-backed Idempotency-Key wrapper (24 h TTL).
 * - Same key + same payload => replays stored response.
 * - Same key + different payload => 409 IDEMPOTENCY_CONFLICT.
 * - Concurrent in-flight request => 409 REQUEST_IN_PROGRESS.
 */
export async function runIdempotent<T>(
  db: Database,
  params: {
    userId: string;
    rawKey: string | undefined;
    method: string;
    path: string;
    requestBody: unknown;
    required?: boolean;
  },
  handler: () => Promise<{ statusCode: number; body: T }>,
): Promise<IdempotentResult<T>> {
  if (!params.rawKey) {
    if (params.required) {
      throw new AppError(400, "VALIDATION_ERROR", "Idempotency-Key header is required.");
    }
    const res = await handler();
    return { replayed: false, ...res };
  }

  const parsedKey = idempotencyKeySchema.safeParse(params.rawKey);
  if (!parsedKey.success) {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid Idempotency-Key header.");
  }

  const key = parsedKey.data;
  const requestHash = sha256Hex(JSON.stringify(params.requestBody ?? null));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const inserted = await db
    .insert(idempotencyKeys)
    .values({
      userId: params.userId,
      key,
      method: params.method,
      path: params.path,
      requestHash,
      expiresAt,
    })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });

  if (inserted.length === 0) {
    const existing = await db
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.userId, params.userId),
          eq(idempotencyKeys.key, key),
          eq(idempotencyKeys.method, params.method),
          eq(idempotencyKeys.path, params.path),
          gt(idempotencyKeys.expiresAt, now),
        ),
      )
      .limit(1);

    const row = existing[0];
    if (!row) {
      throw new AppError(409, "REQUEST_IN_PROGRESS", "Please retry with a new Idempotency-Key.");
    }
    if (row.requestHash !== requestHash) {
      throw new AppError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Idempotency-Key was already used with a different request payload.",
      );
    }
    if (row.responseStatus === null) {
      throw new AppError(409, "REQUEST_IN_PROGRESS", "A matching request is already in progress.");
    }
    return {
      replayed: true,
      statusCode: row.responseStatus,
      body: row.responseBody as T,
    };
  }

  try {
    const result = await handler();
    await db
      .update(idempotencyKeys)
      .set({
        responseStatus: result.statusCode,
        responseBody: result.body as unknown as Record<string, unknown>,
      })
      .where(
        and(
          eq(idempotencyKeys.userId, params.userId),
          eq(idempotencyKeys.key, key),
          eq(idempotencyKeys.method, params.method),
          eq(idempotencyKeys.path, params.path),
        ),
      );
    return { replayed: false, ...result };
  } catch (err) {
    await db
      .delete(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.userId, params.userId),
          eq(idempotencyKeys.key, key),
          eq(idempotencyKeys.method, params.method),
          eq(idempotencyKeys.path, params.path),
        ),
      );
    throw err;
  }
}
