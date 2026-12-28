import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { AppError, formatErrorEnvelope, mapDatabaseError, toPublicError } from "../src/lib/errors.js";
import {
  generateOtpCode,
  generateSessionToken,
  hashOtpCode,
  hashPassword,
  hashSessionToken,
  safeHexEqual,
  verifyPassword,
} from "../src/lib/security.js";
import { indianPhoneSchema, slugify } from "../src/lib/validation.js";
import { buildApp, REDACT_PATHS } from "../src/app.js";
import {
  createRealTestApp,
  HAS_TEST_DB,
  isSslDatabaseUrl,
  makeMockDbContext,
  makeTestConfig,
  resolveTestDatabaseUrl,
} from "./helpers.js";
import { runMigrations } from "../src/db/migrate.js";
import { runSeed } from "../src/db/seed.js";

describe("Phase 0: Configuration & Security Primitives", () => {
  it("fails fast when required env secrets are missing or too short", () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: "",
        OTP_HMAC_PEPPER: "short",
        IP_HASH_SALT: "short",
      }),
    ).toThrow(/Invalid environment configuration/);
  });

  it("forbids wildcard CORS and disabled SSL in production", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@host/db",
        DATABASE_SSL: "false",
        ALLOWED_ORIGINS: "*",
        OTP_HMAC_PEPPER: "a".repeat(32),
        IP_HASH_SALT: "b".repeat(32),
      }),
    ).toThrow(/ALLOWED_ORIGINS|DATABASE_SSL/);
  });

  it("validates and normalizes Indian mobile numbers strictly", () => {
    expect(indianPhoneSchema.parse("9876543210")).toBe("9876543210");
    expect(indianPhoneSchema.parse("+91 98765-43210")).toBe("9876543210");
    expect(indianPhoneSchema.safeParse("5876543210").success).toBe(false);
    expect(indianPhoneSchema.safeParse("98765").success).toBe(false);
    expect(indianPhoneSchema.safeParse("98765432101").success).toBe(false);
    expect(indianPhoneSchema.safeParse("+91-abc1234567").success).toBe(false);
  });

  it("hashes and verifies passwords with Argon2id", async () => {
    const hashed = await hashPassword("StrongPass!2026");
    expect(hashed).toContain("$argon2id$");
    expect(await verifyPassword(hashed, "StrongPass!2026")).toBe(true);
    expect(await verifyPassword(hashed, "WrongPass!2026")).toBe(false);
  });

  it("generates and timing-safe checks HMAC-hashed 6-digit OTPs", () => {
    const otp = generateOtpCode();
    expect(otp).toMatch(/^\d{6}$/);
    const pepper = "p".repeat(32);
    const h1 = hashOtpCode(pepper, "user-1", "verify_email", otp);
    const h2 = hashOtpCode(pepper, "user-1", "verify_email", otp);
    const hWrongPurpose = hashOtpCode(pepper, "user-1", "reset_password", otp);
    expect(safeHexEqual(h1, h2)).toBe(true);
    expect(safeHexEqual(h1, hWrongPurpose)).toBe(false);
  });

  it("hashes opaque session tokens deterministically with SHA-256", () => {
    const t = generateSessionToken();
    expect(t.length).toBeGreaterThanOrEqual(40);
    expect(hashSessionToken(t)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashSessionToken(t)).not.toBe(t);
  });

  it("redacts sensitive fields in Pino config", () => {
    expect(REDACT_PATHS).toContain("req.headers.cookie");
    expect(REDACT_PATHS).toContain("*.password");
    expect(REDACT_PATHS).toContain("*.otp");
    expect(REDACT_PATHS).toContain("*.proofDetails");
  });

  it("maps PG errors safely and never leaks stack traces", () => {
    expect(mapDatabaseError({ code: "23P01" })?.code).toBe("BOOKING_CONFLICT");
    expect(mapDatabaseError({ code: "23505" })?.code).toBe("DUPLICATE_RESOURCE");
    const internal = toPublicError(new Error("SELECT password_hash FROM users"));
    const envelope = formatErrorEnvelope(internal, "req_test");
    expect(envelope.error.code).toBe("INTERNAL_ERROR");
    expect(envelope.error.message).not.toContain("password_hash");
  });

  it("slugifies titles safely", () => {
    expect(slugify("Bosch Drill Machine (13mm)!!")).toBe("bosch-drill-machine-13mm");
  });
});

describe("Phase 0: Fastify Foundation API", () => {
  it("returns 200 on /health with security & noindex headers", async () => {
    const { app } = await buildApp({
      config: makeTestConfig(),
      dbContext: makeMockDbContext(async () => true),
    });
    const res = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-request-id"]).toBeTruthy();
    await app.close();
  });

  it("returns 503 on /health/ready when DB is unreachable", async () => {
    const { app } = await buildApp({
      config: makeTestConfig(),
      dbContext: makeMockDbContext(async () => {
        throw new Error("conn refused");
      }),
    });
    const res = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: "degraded", db: "down" });
    await app.close();
  });

  it("returns generic JSON 404 on unknown routes and rejects bad JSON", async () => {
    const { app } = await buildApp({
      config: makeTestConfig(),
      dbContext: makeMockDbContext(async () => true),
    });
    app.post("/api/v1/_test-echo", async (req) => req.body);
    app.get("/api/v1/_test-boom", async () => {
      throw new AppError(500, "INTERNAL_ERROR", "secret db string", { expose: false });
    });

    const notFound = await app.inject({ method: "GET", url: "/api/v1/does-not-exist" });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe("NOT_FOUND");
    expect(notFound.json().error.requestId).toBeTruthy();

    const badJson = await app.inject({
      method: "POST",
      url: "/api/v1/_test-echo",
      headers: { "content-type": "application/json" },
      payload: "{bad-json",
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json().error.code).toBe("VALIDATION_ERROR");

    const boom = await app.inject({ method: "GET", url: "/api/v1/_test-boom" });
    expect(boom.statusCode).toBe(500);
    expect(boom.json().error.message).not.toContain("secret db string");
    await app.close();
  });
});

describe.skipIf(!HAS_TEST_DB)("Phase 0: Real PostgreSQL 16 Constraints & Migrations", () => {
  it("applies migrations, seeds idempotently, and enforces DB invariants", async () => {
    const dbUrl = resolveTestDatabaseUrl()!;
    const ssl = isSslDatabaseUrl(dbUrl);

    await runMigrations(dbUrl, ssl);
    await runSeed(dbUrl, ssl);
    await runSeed(dbUrl, ssl);

    const { built, dbContext } = await createRealTestApp();
    try {
      const ready = await built.app.inject({ method: "GET", url: "/api/v1/health/ready" });
      expect(ready.statusCode).toBe(200);
      expect(ready.json().db).toBe("up");

      // Check composite FK rejects mismatched detail table
      const catRes = await dbContext.pool.query<{ id: string }>(
        "SELECT id FROM categories WHERE slug = 'tools-equipment'",
      );
      const commRes = await dbContext.pool.query<{ id: string }>(
        "SELECT id FROM communities WHERE slug = 'main-campus'",
      );
      const u1 = await dbContext.pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, 'dummyhash', 'Owner') RETURNING id`,
        [`owner-${Date.now()}@example.com`],
      );
      const u2 = await dbContext.pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, 'dummyhash', 'Borrower') RETURNING id`,
        [`borrower-${Date.now()}@example.com`],
      );
      const listing = await dbContext.pool.query<{ id: string }>(
        `INSERT INTO listings (short_id, slug, owner_id, community_id, category_id, kind, title, description)
         VALUES ($1, 'test-drill', $2, $3, $4, 'lend', 'Test Drill', 'A reliable drill for testing constraints.')
         RETURNING id`,
        [`t${Date.now().toString(36).slice(-7)}`, u1.rows[0]!.id, commRes.rows[0]!.id, catRes.rows[0]!.id],
      );

      await expect(
        dbContext.pool.query(
          `INSERT INTO sell_details (listing_id, kind, condition, price_paise)
           VALUES ($1, 'sell', 'good', 10000)`,
          [listing.rows[0]!.id],
        ),
      ).rejects.toMatchObject({ code: "23503" });

      // Check back-to-back [10,12) and [12,15) bookings succeed, while [10,13) collides (23P01)
      await dbContext.pool.query(
        `INSERT INTO borrow_requests (listing_id, owner_id, borrower_id, start_date, end_date, status, agreed_rent_paise, agreed_deposit_paise)
         VALUES ($1, $2, $3, '2027-01-10', '2027-01-12', 'approved', 5000, 0)`,
        [listing.rows[0]!.id, u1.rows[0]!.id, u2.rows[0]!.id],
      );
      await dbContext.pool.query(
        `INSERT INTO borrow_requests (listing_id, owner_id, borrower_id, start_date, end_date, status, agreed_rent_paise, agreed_deposit_paise)
         VALUES ($1, $2, $3, '2027-01-12', '2027-01-15', 'approved', 5000, 0)`,
        [listing.rows[0]!.id, u1.rows[0]!.id, u2.rows[0]!.id],
      );
      await expect(
        dbContext.pool.query(
          `INSERT INTO borrow_requests (listing_id, owner_id, borrower_id, start_date, end_date, status, agreed_rent_paise, agreed_deposit_paise)
           VALUES ($1, $2, $3, '2027-01-11', '2027-01-13', 'approved', 5000, 0)`,
          [listing.rows[0]!.id, u1.rows[0]!.id, u2.rows[0]!.id],
        ),
      ).rejects.toMatchObject({ code: "23P01" });

      // Check immutability trigger on audit_events
      const ev = await dbContext.pool.query<{ id: string }>(
        `INSERT INTO audit_events (action, entity_type) VALUES ('test.event', 'system') RETURNING id`,
      );
      await expect(
        dbContext.pool.query("DELETE FROM audit_events WHERE id = $1", [ev.rows[0]!.id]),
      ).rejects.toThrow(/append-only/);
    } finally {
      await built.app.close();
      await dbContext.close();
    }
  }, 30_000);
});
