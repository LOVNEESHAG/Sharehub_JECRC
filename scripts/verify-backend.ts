/**
 * ShareHub — Single-Command Backend Health & 84-Endpoint Verification Script
 *
 * Run:  npm run verify:backend
 * Safe: Refuses to run against NEON_BRANCH=production.
 * Out:  Prints grouped visual status report + writes local gitignored backend-health-report.json
 */
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { loadConfig } from "../src/config.js";
import { createDb, isSslDatabaseUrl, loadEnvFiles } from "../src/db/index.js";
import {
  categories,
  communities,
  moderationActions,
  notificationJobs,
  platformSettings,
  users,
} from "../src/db/schema.js";
import { buildApp } from "../src/app.js";
import { computeTotpAt, hashPassword } from "../src/lib/security.js";
import { FakeEmailProvider, InMemoryStorageAdapter } from "../tests/helpers.js";

loadEnvFiles();

type Status = "PASS" | "FAIL" | "PARTIAL" | "BLOCKED" | "NOT TESTED";

interface CheckResult {
  group: string;
  name: string;
  method?: string;
  path?: string;
  status: Status;
  httpStatus?: number;
  detail: string;
}

const ORIGIN = "http://localhost:3001";
const PW = "VerifyPass!2026";
const results: CheckResult[] = [];

function record(r: CheckResult): void {
  results.push(r);
}

function cookieOf(setCookie: string | string[] | undefined, name: string): string {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const hit = arr.find((c) => c.startsWith(`${name}=`));
  if (!hit) throw new Error(`Missing cookie ${name}`);
  return hit.split(";")[0]!;
}

function otpOf(text: string): string {
  const m = text.match(/\b(\d{6})\b/);
  if (!m) throw new Error("OTP not found in test email");
  return m[1]!;
}

function isoDate(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

async function main(): Promise<void> {
  // Hard safety guard: never run verification mutations against production!
  if (process.env.NEON_BRANCH === "production") {
    console.error("REFUSED: verify:backend will not run against NEON_BRANCH=production.");
    process.exit(1);
  }

  const dbUrl =
    process.env.TEST_DATABASE_URL ??
    process.env.DATABASE_URL_UNPOOLED ??
    process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error("Missing DATABASE_URL / TEST_DATABASE_URL in environment.");
    process.exit(1);
  }

  // 1. Config & Environment Validation
  try {
    loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: dbUrl,
      DATABASE_SSL: "true",
      ALLOWED_ORIGINS: "*",
      OTP_HMAC_PEPPER: "x".repeat(32),
      IP_HASH_SALT: "y".repeat(32),
      MFA_ENCRYPTION_KEY: "z".repeat(32),
    });
    record({ group: "Config", name: "Production rejects wildcard CORS", status: "FAIL", detail: "Accepted '*'" });
  } catch {
    record({ group: "Config", name: "Production rejects wildcard CORS", status: "PASS", detail: "Fail-fast enforced" });
  }

  try {
    loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: dbUrl,
      DATABASE_SSL: "true",
      ALLOWED_ORIGINS: "https://sharehub.example",
      OTP_HMAC_PEPPER: "x".repeat(32),
      IP_HASH_SALT: "y".repeat(32),
    });
    record({ group: "Config", name: "Production requires MFA_ENCRYPTION_KEY", status: "FAIL", detail: "Accepted missing key" });
  } catch {
    record({ group: "Config", name: "Production requires MFA_ENCRYPTION_KEY", status: "PASS", detail: "Fail-fast enforced" });
  }

  // External Services Presence Check (never prints secrets)
  const hasR2 = Boolean(
    process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.R2_QUARANTINE_BUCKET &&
      process.env.R2_PUBLIC_BUCKET,
  );
  record({
    group: "External",
    name: "Cloudflare R2 (live bucket credentials)",
    status: hasR2 ? "PASS" : "BLOCKED",
    detail: hasR2 ? "Credentials present" : "R2_* env vars not configured yet (tested via InMemoryStorageAdapter)",
  });
  record({
    group: "External",
    name: "Resend Email API (live key)",
    status: process.env.RESEND_API_KEY ? "PASS" : "BLOCKED",
    detail: process.env.RESEND_API_KEY ? "Key present" : "RESEND_API_KEY not configured yet (tested via FakeEmailProvider)",
  });
  record({
    group: "External",
    name: "Brevo Failover Email API (live key)",
    status: process.env.BREVO_API_KEY ? "PASS" : "BLOCKED",
    detail: process.env.BREVO_API_KEY ? "Key present" : "BREVO_API_KEY not configured yet",
  });
  record({
    group: "External",
    name: "Sentry Error Monitoring (DSN)",
    status: process.env.SENTRY_DSN ? "PASS" : "BLOCKED",
    detail: process.env.SENTRY_DSN ? "DSN present" : "SENTRY_DSN not configured yet",
  });

  // Boot real Fastify app against real PG16
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: dbUrl,
    DATABASE_SSL: isSslDatabaseUrl(dbUrl) ? "true" : "false",
    OTP_HMAC_PEPPER: "verify-backend-otp-pepper-min-32-characters!!",
    IP_HASH_SALT: "verify-backend-ip-hash-salt-min-32-characters!",
    MFA_ENCRYPTION_KEY: "verify-backend-mfa-key-min-32-characters!!!!",
    ALLOWED_ORIGINS: ORIGIN,
    EMAIL_PROVIDER: "console",
    OUTBOX_WORKER_ENABLED: "false",
  });

  const dbContext = createDb(config);
  const email = new FakeEmailProvider();
  const storage = new InMemoryStorageAdapter();
  const built = await buildApp({ config, dbContext, emailProvider: email, storage });
  const { app, outboxWorker } = built;

  const checkEndpoint = async (
    group: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    expectedStatus: number | number[],
    opts: { headers?: Record<string, string>; payload?: unknown; label?: string; assert?: (body: unknown, res: { statusCode: number; headers: Record<string, unknown> }) => string | null } = {},
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: opts.headers,
      payload: opts.payload as Record<string, unknown> | undefined,
    });
    const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
    const okStatus = allowed.includes(res.statusCode);
    let detail = `HTTP ${res.statusCode}`;
    let status: Status = okStatus ? "PASS" : "FAIL";
    if (okStatus && opts.assert) {
      let body: unknown = null;
      try { body = res.json(); } catch { body = null; }
      const errMsg = opts.assert(body, { statusCode: res.statusCode, headers: res.headers as Record<string, unknown> });
      if (errMsg) {
        status = "FAIL";
        detail = `HTTP ${res.statusCode} — ${errMsg}`;
      }
    } else if (!okStatus) {
      detail = `Expected ${allowed.join("/")}, got ${res.statusCode}`;
    }
    record({ group, name: opts.label ?? `${method} ${url}`, method, path: url, status, httpStatus: res.statusCode, detail });
    return res;
  };

  try {
    // 2. Database Health Checks
    const pingOk = await dbContext.ping();
    record({
      group: "Database",
      name: "PostgreSQL SELECT 1 & pool",
      status: pingOk ? "PASS" : "FAIL",
      detail: `ping=${pingOk}, total=${dbContext.pool.totalCount}, idle=${dbContext.pool.idleCount}`,
    });

    const exts = await dbContext.pool.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname IN ('pgcrypto','citext','btree_gist') ORDER BY extname",
    );
    const extNames = exts.rows.map((r) => r.extname);
    record({
      group: "Database",
      name: "Required extensions (pgcrypto, citext, btree_gist)",
      status: extNames.length === 3 ? "PASS" : "FAIL",
      detail: `Found: ${extNames.join(", ")}`,
    });

    const migs = await dbContext.pool.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename",
    );
    record({
      group: "Database",
      name: "Migrations applied (0000..0004)",
      status: migs.rows.length >= 5 ? "PASS" : "FAIL",
      detail: `${migs.rows.length} applied: ${migs.rows.map((r) => r.filename).join(", ")}`,
    });

    const gist = await dbContext.pool.query<{ conname: string }>(
      "SELECT conname FROM pg_constraint WHERE conname = 'borrow_no_overlap'",
    );
    record({
      group: "Database",
      name: "GiST exclusion constraint borrow_no_overlap",
      status: gist.rows.length === 1 ? "PASS" : "FAIL",
      detail: gist.rows.length === 1 ? "Present" : "Missing",
    });

    const trgs = await dbContext.pool.query<{ tgname: string }>(
      "SELECT DISTINCT tgname FROM pg_trigger WHERE tgname IN ('trg_audit_events_immutable','trg_moderation_actions_immutable','trg_borrow_events_immutable')",
    );
    record({
      group: "Database",
      name: "Append-only immutability triggers",
      status: trgs.rows.length === 3 ? "PASS" : "FAIL",
      detail: `${trgs.rows.length}/3 active`,
    });

    // Safe write + ROLLBACK test (leaves zero persisted rows)
    const client = await dbContext.pool.connect();
    try {
      await client.query("BEGIN");
      const slug = `rollback-probe-${Date.now()}`;
      await client.query(
        "INSERT INTO categories (slug, name, allowed_kinds) VALUES ($1, 'Probe', ARRAY['lend']::listing_kind[])",
        [slug],
      );
      await client.query("ROLLBACK");
      const check = await client.query("SELECT 1 FROM categories WHERE slug = $1", [slug]);
      record({
        group: "Database",
        name: "Safe write + ROLLBACK transaction integrity",
        status: check.rowCount === 0 ? "PASS" : "FAIL",
        detail: check.rowCount === 0 ? "Rolled back cleanly" : "Row persisted after rollback",
      });
    } finally {
      client.release();
    }

    // Clear rate-limit counters for repeatable runs
    await dbContext.pool.query("DELETE FROM security_counters");

    const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const [comm] = await dbContext.db.select({ id: communities.id }).from(communities).where(eq(communities.slug, "main-campus"));
    const [booksCat] = await dbContext.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, "books-study"));
    const [idsCat] = await dbContext.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, "ids-keys-docs"));
    const communityId = comm!.id;
    const booksCatId = booksCat!.id;
    const idsCatId = idsCat!.id;

    // 3. System Health Endpoints (2)
    await checkEndpoint("System", "GET", "/api/v1/health", 200, {
      assert: (b) => ((b as { status?: string })?.status === "ok" ? null : "Missing status=ok"),
    });
    await checkEndpoint("System", "GET", "/api/v1/health/ready", 200, {
      assert: (b) => ((b as { db?: string })?.db === "up" ? null : "DB not up"),
    });

    // Security probes (headers, 404, malformed JSON, unauth)
    const unauth = await app.inject({ method: "GET", url: "/api/v1/me" });
    record({
      group: "Security",
      name: "Unauthenticated GET /me returns 401 + noindex",
      status: unauth.statusCode === 401 && unauth.headers["x-robots-tag"] === "noindex, nofollow" ? "PASS" : "FAIL",
      httpStatus: unauth.statusCode,
      detail: `HTTP ${unauth.statusCode}, X-Robots-Tag=${String(unauth.headers["x-robots-tag"])}`,
    });
    const nf = await app.inject({ method: "GET", url: "/api/v1/does-not-exist" });
    record({
      group: "Security",
      name: "Unknown route returns safe 404 JSON",
      status: nf.statusCode === 404 && !JSON.stringify(nf.json()).toLowerCase().includes("stack") ? "PASS" : "FAIL",
      httpStatus: nf.statusCode,
      detail: `HTTP ${nf.statusCode}`,
    });

    // 4. Auth & Account Endpoints (13)
    const ownerEmail = `vowner-${tag}@example.com`;
    const otherEmail = `vother-${tag}@example.com`;
    const changedEmail = `vnew-${tag}@example.com`;

    const idx0 = email.sent.length;
    await checkEndpoint("Auth", "POST", "/api/v1/auth/register", 202, {
      payload: { email: ownerEmail, password: PW, displayName: "VOwner", phone: "9876543210" },
    });
    await outboxWorker.triggerPoll();
    // Advance OTP timestamp past the 60s resend cooldown so we verify the real resend path
    await dbContext.db.execute(sql`
      UPDATE email_otps SET created_at = now() - interval '2 minutes'
      WHERE target_email = ${ownerEmail}
    `);
    await checkEndpoint("Auth", "POST", "/api/v1/auth/resend-otp", 202, {
      payload: { email: ownerEmail, purpose: "verify_email" },
    });
    await outboxWorker.triggerPoll();
    const ownerOtp = otpOf([...email.sent.slice(idx0)].reverse().find((m) => m.to === ownerEmail)!.text);
    await checkEndpoint("Auth", "POST", "/api/v1/auth/verify-email", 200, {
      payload: { email: ownerEmail, code: ownerOtp },
    });
    const ownerLogin = await checkEndpoint("Auth", "POST", "/api/v1/auth/login", 200, {
      payload: { email: ownerEmail, password: PW },
    });
    const ownerCookie = cookieOf(ownerLogin.headers["set-cookie"], "sh_session");

    await checkEndpoint("Auth", "GET", "/api/v1/me", 200, { headers: { cookie: ownerCookie } });
    await checkEndpoint("Auth", "PATCH", "/api/v1/me", 200, {
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { displayName: "VOwner Updated", phone: "9876543211" },
    });

    // Email change flow
    const idxEC = email.sent.length;
    await checkEndpoint("Auth", "POST", "/api/v1/me/change-email/request", 202, {
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { newEmail: changedEmail, currentPassword: PW },
    });
    await outboxWorker.triggerPoll();
    const ecOtp = otpOf(email.sent.slice(idxEC).find((m) => m.to === changedEmail)!.text);
    const ecConfirm = await checkEndpoint("Auth", "POST", "/api/v1/me/change-email/confirm", 200, {
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { code: ecOtp },
    });
    const ownerCookie2 = cookieOf(ecConfirm.headers["set-cookie"], "sh_session");

    // Forgot + reset password
    const idxFP = email.sent.length;
    await checkEndpoint("Auth", "POST", "/api/v1/auth/forgot-password", 202, {
      payload: { email: changedEmail },
    });
    await outboxWorker.triggerPoll();
    const fpOtp = otpOf(email.sent.slice(idxFP).find((m) => m.to === changedEmail)!.text);
    await checkEndpoint("Auth", "POST", "/api/v1/auth/reset-password", 200, {
      payload: { email: changedEmail, code: fpOtp, newPassword: PW },
    });
    // Re-login after password reset revoked sessions
    const ownerRelogin = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: changedEmail, password: PW } });
    const activeOwnerCookie = cookieOf(ownerRelogin.headers["set-cookie"], "sh_session");
    void ownerCookie2;

    // Create second user (for borrower/buyer/claimant + logout/logout-all/delete)
    const idx1 = email.sent.length;
    await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { email: otherEmail, password: PW, displayName: "VOther", phone: "9876543222" } });
    await outboxWorker.triggerPoll();
    await app.inject({ method: "POST", url: "/api/v1/auth/verify-email", payload: { email: otherEmail, code: otpOf(email.sent.slice(idx1).find((m) => m.to === otherEmail)!.text) } });
    const otherLogin = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: otherEmail, password: PW } });
    const otherCookie = cookieOf(otherLogin.headers["set-cookie"], "sh_session");

    // Disposable user for logout, logout-all, and DELETE /me
    const dispEmail = `vdisp-${tag}@example.com`;
    const idxD = email.sent.length;
    await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { email: dispEmail, password: PW, displayName: "VDisp" } });
    await outboxWorker.triggerPoll();
    await app.inject({ method: "POST", url: "/api/v1/auth/verify-email", payload: { email: dispEmail, code: otpOf(email.sent.slice(idxD).find((m) => m.to === dispEmail)!.text) } });
    const dLog1 = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: dispEmail, password: PW } });
    const dCookie1 = cookieOf(dLog1.headers["set-cookie"], "sh_session");
    await checkEndpoint("Auth", "POST", "/api/v1/auth/logout", 204, { headers: { cookie: dCookie1, origin: ORIGIN } });
    const dLog2 = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: dispEmail, password: PW } });
    const dCookie2 = cookieOf(dLog2.headers["set-cookie"], "sh_session");
    await checkEndpoint("Auth", "POST", "/api/v1/auth/logout-all", 204, { headers: { cookie: dCookie2, origin: ORIGIN } });
    const dLog3 = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: dispEmail, password: PW } });
    const dCookie3 = cookieOf(dLog3.headers["set-cookie"], "sh_session");
    await checkEndpoint("Auth", "DELETE", "/api/v1/me", 204, { headers: { cookie: dCookie3, origin: ORIGIN }, payload: { currentPassword: PW } });

    // 5. Catalog, Images (in-memory) & SEO Endpoints (12)
    await checkEndpoint("Catalog", "GET", "/api/v1/communities", 200);
    await checkEndpoint("Catalog", "GET", "/api/v1/categories", 200);
    const lendRes = await checkEndpoint("Catalog", "POST", "/api/v1/listings", 201, {
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
      payload: {
        kind: "lend",
        communityId,
        categoryId: booksCatId,
        title: `Verify Lend Book ${tag}`,
        description: "End-to-end backend verification lend listing.",
        details: { condition: "good", rentPerDayPaise: 5000, depositPaise: 10000 },
      },
    });
    const lendId = lendRes.json().listing.id as string;
    const lendShortId = lendRes.json().listing.shortId as string;

    await checkEndpoint("Catalog", "GET", "/api/v1/listings", 200);
    await checkEndpoint("Catalog", "GET", `/api/v1/listings/${lendShortId}`, 200, { label: "GET /api/v1/listings/:shortId" });
    await checkEndpoint("Catalog", "GET", "/api/v1/my/listings", 200, { headers: { cookie: activeOwnerCookie } });
    await checkEndpoint("Catalog", "PATCH", `/api/v1/listings/${lendId}`, 200, {
      label: "PATCH /api/v1/listings/:id",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
      payload: { title: `Verify Lend Book Updated ${tag}` },
    });

    // Image presign -> confirm -> delete (in-memory storage adapter)
    const testPng = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();
    const presignRes = await checkEndpoint("Catalog", "POST", `/api/v1/listings/${lendId}/images/presign`, 201, {
      label: "POST /api/v1/listings/:id/images/presign (mock R2)",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN, "idempotency-key": `presign-${tag}` },
      payload: { mimeType: "image/png", byteSize: testPng.length },
    });
    const imageId = presignRes.json().imageId as string;
    const [imgRow] = await dbContext.db.execute<{ temp_object_key: string }>(sql`SELECT temp_object_key FROM listing_images WHERE id = ${imageId}::uuid`).then((r) => r.rows);
    storage.quarantine.set(imgRow!.temp_object_key, { body: testPng, contentType: "image/png" });
    await checkEndpoint("Catalog", "POST", `/api/v1/listings/${lendId}/images/${imageId}/confirm`, 200, {
      label: "POST /api/v1/listings/:id/images/:imageId/confirm (mock R2)",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
    });
    await checkEndpoint("Catalog", "DELETE", `/api/v1/listings/${lendId}/images/${imageId}`, 204, {
      label: "DELETE /api/v1/listings/:id/images/:imageId (mock R2)",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
    });
    await checkEndpoint("Catalog", "GET", "/api/v1/seo/sitemap-data?type=listings", 200, { label: "GET /api/v1/seo/sitemap-data" });

    // Disposable listing for DELETE /listings/:id
    const tmpList = await app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
      payload: { kind: "wanted", communityId, categoryId: booksCatId, title: `Verify Temp Wanted ${tag}`, description: "Temporary wanted listing for delete test.", details: { isNegotiable: true } },
    });
    await checkEndpoint("Catalog", "DELETE", `/api/v1/listings/${tmpList.json().listing.id}`, 204, {
      label: "DELETE /api/v1/listings/:id",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
    });

    // 6. Borrow & Lend Endpoints (10)
    await checkEndpoint("Borrow", "GET", `/api/v1/listings/${lendShortId}/availability`, 200, { label: "GET /api/v1/listings/:shortId/availability" });
    const brMain = await checkEndpoint("Borrow", "POST", `/api/v1/listings/${lendShortId}/borrow-requests`, 201, {
      label: "POST /api/v1/listings/:shortId/borrow-requests",
      headers: { cookie: otherCookie, origin: ORIGIN },
      payload: { startDate: isoDate(5), endDate: isoDate(7) },
    });
    const brMainId = brMain.json().request.id as string;
    await checkEndpoint("Borrow", "GET", "/api/v1/borrow-requests?role=borrower", 200, { label: "GET /api/v1/borrow-requests", headers: { cookie: otherCookie } });
    await checkEndpoint("Borrow", "GET", `/api/v1/borrow-requests/${brMainId}`, 200, { label: "GET /api/v1/borrow-requests/:id", headers: { cookie: otherCookie } });
    await checkEndpoint("Borrow", "POST", `/api/v1/borrow-requests/${brMainId}/approve`, 200, { label: "POST /api/v1/borrow-requests/:id/approve", headers: { cookie: activeOwnerCookie, origin: ORIGIN } });
    await checkEndpoint("Borrow", "POST", `/api/v1/borrow-requests/${brMainId}/confirm-handover`, 200, { label: "POST /api/v1/borrow-requests/:id/confirm-handover", headers: { cookie: activeOwnerCookie, origin: ORIGIN } });
    await app.inject({ method: "POST", url: `/api/v1/borrow-requests/${brMainId}/confirm-handover`, headers: { cookie: otherCookie, origin: ORIGIN } });
    await checkEndpoint("Borrow", "POST", `/api/v1/borrow-requests/${brMainId}/confirm-return`, 200, { label: "POST /api/v1/borrow-requests/:id/confirm-return", headers: { cookie: activeOwnerCookie, origin: ORIGIN } });
    await app.inject({ method: "POST", url: `/api/v1/borrow-requests/${brMainId}/confirm-return`, headers: { cookie: otherCookie, origin: ORIGIN } });

    const brRej = await app.inject({ method: "POST", url: `/api/v1/listings/${lendShortId}/borrow-requests`, headers: { cookie: otherCookie, origin: ORIGIN }, payload: { startDate: isoDate(10), endDate: isoDate(12) } });
    await checkEndpoint("Borrow", "POST", `/api/v1/borrow-requests/${brRej.json().request.id}/reject`, 200, { label: "POST /api/v1/borrow-requests/:id/reject", headers: { cookie: activeOwnerCookie, origin: ORIGIN } });

    const brCan = await app.inject({ method: "POST", url: `/api/v1/listings/${lendShortId}/borrow-requests`, headers: { cookie: otherCookie, origin: ORIGIN }, payload: { startDate: isoDate(14), endDate: isoDate(16) } });
    await checkEndpoint("Borrow", "POST", `/api/v1/borrow-requests/${brCan.json().request.id}/cancel`, 200, { label: "POST /api/v1/borrow-requests/:id/cancel", headers: { cookie: otherCookie, origin: ORIGIN } });

    const brDisp = await app.inject({ method: "POST", url: `/api/v1/listings/${lendShortId}/borrow-requests`, headers: { cookie: otherCookie, origin: ORIGIN }, payload: { startDate: isoDate(20), endDate: isoDate(22) } });
    const brDispId = brDisp.json().request.id as string;
    await app.inject({ method: "POST", url: `/api/v1/borrow-requests/${brDispId}/approve`, headers: { cookie: activeOwnerCookie, origin: ORIGIN } });
    await checkEndpoint("Borrow", "POST", `/api/v1/borrow-requests/${brDispId}/dispute`, 201, {
      label: "POST /api/v1/borrow-requests/:id/dispute",
      headers: { cookie: otherCookie, origin: ORIGIN },
      payload: { reason: "dispute", details: "Automated backend verification dispute check." },
    });

    // 7. Interactions & Contact Grants Endpoints (12)
    const sellRes = await app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
      payload: { kind: "sell", communityId, categoryId: booksCatId, title: `Verify Sell Book ${tag}`, description: "Verification sell listing for enquiry test.", details: { condition: "good", pricePaise: 20000, isNegotiable: true } },
    });
    const sellShortId = sellRes.json().listing.shortId as string;

    const enqRes = await checkEndpoint("Interactions", "POST", `/api/v1/listings/${sellShortId}/enquiries`, 201, {
      label: "POST /api/v1/listings/:shortId/enquiries",
      headers: { cookie: otherCookie, origin: ORIGIN },
      payload: { message: "Still available?", offeredPricePaise: 18000 },
    });
    const enqId = enqRes.json().enquiry.id as string;
    await checkEndpoint("Interactions", "GET", "/api/v1/enquiries?role=sent", 200, { label: "GET /api/v1/enquiries", headers: { cookie: otherCookie } });
    const respRes = await checkEndpoint("Interactions", "POST", `/api/v1/enquiries/${enqId}/respond`, 200, {
      label: "POST /api/v1/enquiries/:id/respond",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
      payload: { reply: "Yes, call me!", shareContact: true },
    });
    const grantId = respRes.json().contactGrantId as string;
    await checkEndpoint("Interactions", "GET", `/api/v1/contacts/${grantId}`, 200, { label: "GET /api/v1/contacts/:grantId", headers: { cookie: otherCookie } });
    await checkEndpoint("Interactions", "POST", `/api/v1/contacts/${grantId}/revoke`, 200, { label: "POST /api/v1/contacts/:grantId/revoke", headers: { cookie: activeOwnerCookie, origin: ORIGIN }, payload: { reason: "Verification complete" } });
    await checkEndpoint("Interactions", "POST", `/api/v1/enquiries/${enqId}/close`, 200, { label: "POST /api/v1/enquiries/:id/close", headers: { cookie: activeOwnerCookie, origin: ORIGIN } });

    const lostRes = await app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
      payload: { kind: "lost", communityId, categoryId: idsCatId, title: `Verify Lost Key ${tag}`, description: "Verification lost listing for claim tests.", approxArea: "Library", details: { eventDate: isoDate(-1) } },
    });
    const lostShortId = lostRes.json().listing.shortId as string;

    const clmApprove = await checkEndpoint("Interactions", "POST", `/api/v1/listings/${lostShortId}/claims`, 201, {
      label: "POST /api/v1/listings/:shortId/claims",
      headers: { cookie: otherCookie, origin: ORIGIN },
      payload: { proofDetails: "Unique scratch mark verification proof string." },
    });
    const clmId = clmApprove.json().claim.id as string;
    await checkEndpoint("Interactions", "GET", "/api/v1/claims?role=submitted", 200, { label: "GET /api/v1/claims", headers: { cookie: otherCookie } });
    await checkEndpoint("Interactions", "GET", `/api/v1/claims/${clmId}`, 200, { label: "GET /api/v1/claims/:id", headers: { cookie: otherCookie } });
    await checkEndpoint("Interactions", "POST", `/api/v1/claims/${clmId}/approve`, 200, { label: "POST /api/v1/claims/:id/approve", headers: { cookie: activeOwnerCookie, origin: ORIGIN } });

    const clmRej = await app.inject({ method: "POST", url: `/api/v1/listings/${lostShortId}/claims`, headers: { cookie: otherCookie, origin: ORIGIN }, payload: { proofDetails: "Reject verification proof string." } });
    await checkEndpoint("Interactions", "POST", `/api/v1/claims/${clmRej.json().claim.id}/reject`, 200, { label: "POST /api/v1/claims/:id/reject", headers: { cookie: activeOwnerCookie, origin: ORIGIN } });

    const clmWdr = await app.inject({ method: "POST", url: `/api/v1/listings/${lostShortId}/claims`, headers: { cookie: otherCookie, origin: ORIGIN }, payload: { proofDetails: "Withdraw verification proof string." } });
    await checkEndpoint("Interactions", "POST", `/api/v1/claims/${clmWdr.json().claim.id}/withdraw`, 200, { label: "POST /api/v1/claims/:id/withdraw", headers: { cookie: otherCookie, origin: ORIGIN } });

    // 8. Admin Auth, RBAC, Moderation, Taxonomy, Settings, Audit & Ops (35)
    const saEmail = `vsuper-${tag}@example.com`;
    const adEmail = `vadmin-${tag}@example.com`;
    const pwHash = await hashPassword(PW);
    const [saRow] = await dbContext.db.insert(users).values({ email: saEmail, passwordHash: pwHash, displayName: "VSuper", role: "super_admin", status: "active", emailVerifiedAt: new Date() }).returning({ id: users.id });
    const [adRow] = await dbContext.db.insert(users).values({ email: adEmail, passwordHash: pwHash, displayName: "VAdmin", role: "admin", status: "active", emailVerifiedAt: new Date() }).returning({ id: users.id });
    const [otherRow] = await dbContext.db.select({ id: users.id }).from(users).where(eq(users.email, otherEmail));

    const saLog = await checkEndpoint("AdminAuth", "POST", "/api/v1/admin/auth/login", 200, { payload: { email: saEmail, password: PW } });
    let saCookie = cookieOf(saLog.headers["set-cookie"], "sh_admin_session");
    const setupRes = await checkEndpoint("AdminAuth", "POST", "/api/v1/admin/auth/mfa/setup", 200, { headers: { cookie: saCookie, origin: ORIGIN } });
    const totpSecret = setupRes.json().secret as string;
    const confirmRes = await checkEndpoint("AdminAuth", "POST", "/api/v1/admin/auth/mfa/confirm", 200, {
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { code: computeTotpAt(totpSecret, Math.floor(Date.now() / 30_000)) },
    });
    const recoveryCode = (confirmRes.json().recoveryCodes as string[])[0]!;
    saCookie = cookieOf(confirmRes.headers["set-cookie"], "sh_admin_session");
    await checkEndpoint("AdminAuth", "GET", "/api/v1/admin/auth/me", 200, { headers: { cookie: saCookie } });
    await checkEndpoint("AdminAuth", "POST", "/api/v1/admin/auth/logout", 204, { headers: { cookie: saCookie, origin: ORIGIN } });
    const saRelog = await app.inject({ method: "POST", url: "/api/v1/admin/auth/login", payload: { email: saEmail, password: PW } });
    const verRes = await checkEndpoint("AdminAuth", "POST", "/api/v1/admin/auth/mfa/verify", 200, {
      headers: { cookie: cookieOf(saRelog.headers["set-cookie"], "sh_admin_session"), origin: ORIGIN },
      payload: { code: recoveryCode },
    });
    saCookie = cookieOf(verRes.headers["set-cookie"], "sh_admin_session");

    const idxAF = email.sent.length;
    await checkEndpoint("AdminAuth", "POST", "/api/v1/admin/auth/forgot-password", 202, { payload: { email: adEmail } });
    await outboxWorker.triggerPoll();
    const afOtp = otpOf(email.sent.slice(idxAF).find((m) => m.to === adEmail)!.text);
    await checkEndpoint("AdminAuth", "POST", "/api/v1/admin/auth/reset-password", 200, { payload: { email: adEmail, code: afOtp, newPassword: PW } });
    const adLog = await app.inject({ method: "POST", url: "/api/v1/admin/auth/login", payload: { email: adEmail, password: PW } });
    const adCookie = cookieOf(adLog.headers["set-cookie"], "sh_admin_session");

    // Admin Dashboard, Users, Listings, Borrows, Reports, Appeals, Taxonomy, Settings, Audit, Ops
    await checkEndpoint("Admin", "GET", "/api/v1/admin/dashboard", 200, { headers: { cookie: saCookie } });
    await checkEndpoint("Admin", "GET", "/api/v1/admin/users", 200, { headers: { cookie: saCookie } });
    await checkEndpoint("Admin", "GET", `/api/v1/admin/users/${otherRow!.id}`, 200, { label: "GET /api/v1/admin/users/:id", headers: { cookie: saCookie } });

    const totpStep = () => computeTotpAt(totpSecret, Math.floor(Date.now() / 30_000));
    await checkEndpoint("Admin", "POST", `/api/v1/admin/users/${otherRow!.id}/moderate`, 200, {
      label: "POST /api/v1/admin/users/:id/moderate",
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { action: "suspend", reason: "Verify appeal flow", confirmPassword: PW, totpCode: totpStep() },
    });
    const [modAct] = await dbContext.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(and(eq(moderationActions.targetId, otherRow!.id), eq(moderationActions.action, "suspend_user")))
      .orderBy(desc(moderationActions.createdAt))
      .limit(1);

    // Suspended user submits appeal -> admin decides
    const suspLog = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: otherEmail, password: PW } });
    const suspCookie = cookieOf(suspLog.headers["set-cookie"], "sh_session");
    const appRes = await checkEndpoint("Admin", "POST", "/api/v1/appeals", 201, {
      headers: { cookie: suspCookie, origin: ORIGIN },
      payload: { moderationActionId: modAct!.id, reason: "Requesting reinstatement during verify check." },
    });
    await checkEndpoint("Admin", "GET", "/api/v1/admin/appeals", 200, { headers: { cookie: adCookie } });
    await checkEndpoint("Admin", "POST", `/api/v1/admin/appeals/${appRes.json().appeal.id}/decide`, 200, {
      label: "POST /api/v1/admin/appeals/:id/decide",
      headers: { cookie: adCookie, origin: ORIGIN },
      payload: { status: "overturned", decisionNote: "Reinstated cleanly." },
    });

    await checkEndpoint("Admin", "POST", `/api/v1/admin/users/${otherRow!.id}/role`, 200, {
      label: "POST /api/v1/admin/users/:id/role",
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { role: "support", reason: "Role check", confirmPassword: PW, totpCode: totpStep() },
    });
    await dbContext.db.update(users).set({ role: "user" }).where(eq(users.id, otherRow!.id));

    await checkEndpoint("Admin", "GET", "/api/v1/admin/listings", 200, { headers: { cookie: saCookie } });
    await checkEndpoint("Admin", "POST", `/api/v1/admin/listings/${lendId}/moderate`, 200, {
      label: "POST /api/v1/admin/listings/:id/moderate",
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { action: "hide", reason: "Verify listing moderate" },
    });

    await checkEndpoint("Admin", "GET", "/api/v1/admin/borrow-requests", 200, { headers: { cookie: saCookie } });
    await checkEndpoint("Admin", "POST", `/api/v1/admin/borrow-requests/${brDispId}/resolve-dispute`, 200, {
      label: "POST /api/v1/admin/borrow-requests/:id/resolve-dispute",
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { outcome: "cancelled", resolutionNote: "Dispute resolved cleanly." },
    });

    const repRes = await checkEndpoint("Admin", "POST", "/api/v1/reports", 201, {
      headers: { cookie: activeOwnerCookie, origin: ORIGIN },
      payload: { targetType: "listing", targetId: lendId, reason: "spam", details: "Verify report flow" },
    });
    const repId = repRes.json().report.id as string;
    await checkEndpoint("Admin", "GET", "/api/v1/admin/reports", 200, { headers: { cookie: saCookie } });
    await checkEndpoint("Admin", "POST", `/api/v1/admin/reports/${repId}/assign`, 200, {
      label: "POST /api/v1/admin/reports/:id/assign",
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { priority: "high" },
    });
    await checkEndpoint("Admin", "POST", `/api/v1/admin/reports/${repId}/resolve`, 200, {
      label: "POST /api/v1/admin/reports/:id/resolve",
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { status: "dismissed", resolutionNote: "Verify report closed." },
    });

    // Taxonomy GET / POST / PATCH
    await checkEndpoint("Admin", "GET", "/api/v1/admin/communities", 200, { headers: { cookie: adCookie } });
    const commCreate = await checkEndpoint("Admin", "POST", "/api/v1/admin/communities", 201, {
      headers: { cookie: adCookie, origin: ORIGIN },
      payload: { name: `VComm ${tag}`, city: "Jaipur", state: "Rajasthan", pincode: "302022" },
    });
    await checkEndpoint("Admin", "PATCH", `/api/v1/admin/communities/${commCreate.json().community.id}`, 200, {
      label: "PATCH /api/v1/admin/communities/:id",
      headers: { cookie: adCookie, origin: ORIGIN },
      payload: { isActive: false },
    });

    await checkEndpoint("Admin", "GET", "/api/v1/admin/categories", 200, { headers: { cookie: adCookie } });
    const catCreate = await checkEndpoint("Admin", "POST", "/api/v1/admin/categories", 201, {
      headers: { cookie: adCookie, origin: ORIGIN },
      payload: { name: `VCat ${tag}`, allowedKinds: ["lend"], sortOrder: 99 },
    });
    await checkEndpoint("Admin", "PATCH", `/api/v1/admin/categories/${catCreate.json().category.id}`, 200, {
      label: "PATCH /api/v1/admin/categories/:id",
      headers: { cookie: adCookie, origin: ORIGIN },
      payload: { isActive: false },
    });

    await checkEndpoint("Admin", "GET", "/api/v1/admin/settings", 200, { headers: { cookie: adCookie } });
    await checkEndpoint("Admin", "PATCH", "/api/v1/admin/settings/max_images_per_listing", 200, {
      label: "PATCH /api/v1/admin/settings/:key",
      headers: { cookie: saCookie, origin: ORIGIN },
      payload: { value: 6, reason: "Verify settings patch", confirmPassword: PW, totpCode: totpStep() },
    });
    await dbContext.db.update(platformSettings).set({ value: 5 }).where(eq(platformSettings.key, "max_images_per_listing"));

    await checkEndpoint("Admin", "GET", "/api/v1/admin/audit-events", 200, { headers: { cookie: adCookie } });
    await checkEndpoint("Admin", "GET", "/api/v1/admin/ops/status", 200, { headers: { cookie: adCookie } });

    const [deadJob] = await dbContext.db
      .insert(notificationJobs)
      .values({ recipientEmail: ownerEmail, template: "generic_notice", payload: { subject: "Verify replay", message: "ok" }, status: "dead", attempts: 5 })
      .returning({ id: notificationJobs.id });
    await checkEndpoint("Admin", "POST", `/api/v1/admin/ops/outbox/${deadJob!.id}/replay`, 200, {
      label: "POST /api/v1/admin/ops/outbox/:jobId/replay",
      headers: { cookie: adCookie, origin: ORIGIN },
    });

    void saRow;
    void adRow;
  } finally {
    await app.close();
    await dbContext.close();
  }

  // Visual Report Summary
  const counts: Record<Status, number> = { PASS: 0, FAIL: 0, PARTIAL: 0, BLOCKED: 0, "NOT TESTED": 0 };
  for (const r of results) counts[r.status] += 1;

  const grouped = new Map<string, CheckResult[]>();
  for (const r of results) {
    const arr = grouped.get(r.group) ?? [];
    arr.push(r);
    grouped.set(r.group, arr);
  }

  console.log("\n=== SHAREHUB BACKEND HEALTH REPORT ===");
  for (const [group, items] of grouped) {
    const gPass = items.filter((i) => i.status === "PASS").length;
    console.log(`\n[${group}] (${gPass}/${items.length} PASS)`);
    for (const i of items) {
      const tag = i.status.padEnd(10);
      console.log(`  ${tag} ${i.name} — ${i.detail}`);
    }
  }

  const endpointResults = results.filter((r) => Boolean(r.method));
  console.log("\n=== SUMMARY ===");
  console.log(`Total checks: ${results.length} | Endpoints verified: ${endpointResults.length}`);
  console.log(
    `PASS: ${counts.PASS} | FAIL: ${counts.FAIL} | PARTIAL: ${counts.PARTIAL} | BLOCKED: ${counts.BLOCKED} | NOT TESTED: ${counts["NOT TESTED"]}`,
  );

  const reportPath = path.resolve("backend-health-report.json");
  fs.writeFileSync(
    reportPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), counts, totalEndpoints: endpointResults.length, results }, null, 2),
    "utf8",
  );
  console.log(`Local developer report saved to: ${reportPath} (gitignored)`);

  if (counts.FAIL > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("verify:backend failed:", err);
  process.exit(1);
});
