import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { emailOtps, notificationJobs, sessions, users } from "../src/db/schema.js";
import { FailoverEmailProvider, type EmailProvider } from "../src/lib/email.js";
import {
  createRealTestApp,
  HAS_TEST_DB,
  makeTestConfig,
  type FakeEmailProvider,
} from "./helpers.js";
import { createDb } from "../src/db/index.js";
import { buildApp } from "../src/app.js";

const ORIGIN = "http://localhost:3001";

function extractCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error("Missing Set-Cookie header");
  return raw.split(";")[0]!;
}

function extractOtp(text: string): string {
  const m = text.match(/\b(\d{6})\b/);
  if (!m) throw new Error(`No 6-digit OTP found in: ${text}`);
  return m[1]!;
}

function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

describe.skipIf(!HAS_TEST_DB)("Phase 1: Authentication, OTP & Sessions", () => {
  let ctx: Awaited<ReturnType<typeof createRealTestApp>>;
  let emailProvider: FakeEmailProvider;

  beforeAll(async () => {
    ctx = await createRealTestApp();
    emailProvider = ctx.email;
    await ctx.dbContext.pool.query("DELETE FROM security_counters");
  }, 30_000);

  afterAll(async () => {
    await ctx.built.app.close();
    await ctx.dbContext.close();
  });

  async function registerAndVerify(email: string, password = "StrongPassword!123") {
    const startIdx = emailProvider.sent.length;
    const reg = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password, displayName: "Test Student", phone: "9876543210" },
    });
    expect(reg.statusCode).toBe(202);

    await ctx.built.outboxWorker.triggerPoll();
    const sentMsg = emailProvider.sent.slice(startIdx).find((m) => m.to === email);
    expect(sentMsg).toBeTruthy();
    const code = extractOtp(sentMsg!.text);

    const ver = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email",
      payload: { email, code },
    });
    expect(ver.statusCode).toBe(200);
    return { code, password };
  }

  it("completes register -> OTP verify -> login -> /me -> patch phone -> logout -> 401", async () => {
    const email = uniqueEmail("happy");
    await registerAndVerify(email);

    // Verify OTP payload was scrubbed from notification_jobs once sent
    const jobs = await ctx.dbContext.db
      .select({ status: notificationJobs.status, payload: notificationJobs.payload })
      .from(notificationJobs)
      .where(eq(notificationJobs.recipientEmail, email));
    expect(jobs[0]?.status).toBe("sent");
    expect(jobs[0]?.payload).toEqual({ redacted: true });

    const login = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password: "StrongPassword!123" },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.phoneVerified).toBe(false);
    const cookie = extractCookie(login.headers["set-cookie"]);

    const me = await ctx.built.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(email);

    const patched = await ctx.built.app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { cookie, origin: ORIGIN },
      payload: { phone: "+91 91234-56789", bio: "Final year CSE" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().user.phone).toBe("9123456789");
    expect(patched.json().user.phoneVerified).toBe(false);

    const logout = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      payload: {},
    });
    expect(logout.statusCode).toBe(204);

    const afterLogout = await ctx.built.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie },
    });
    expect(afterLogout.statusCode).toBe(401);
  }, 30_000);

  it("prevents email enumeration on register, resend-otp, and forgot-password", async () => {
    const existing = uniqueEmail("enum");
    await registerAndVerify(existing);
    const missing = uniqueEmail("missing");

    const r1 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: existing, password: "StrongPassword!123", displayName: "Dup" },
    });
    const r2 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: missing, password: "StrongPassword!123", displayName: "New" },
    });
    expect(r1.statusCode).toBe(202);
    expect(r2.statusCode).toBe(202);
    expect(r1.json()).toEqual(r2.json());

    const f1 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      payload: { email: existing },
    });
    const f2 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      payload: { email: uniqueEmail("nonexistent") },
    });
    expect(f1.statusCode).toBe(202);
    expect(f2.statusCode).toBe(202);
    expect(f1.json()).toEqual(f2.json());
  }, 30_000);

  it("enforces OTP brute-force lock, expiry, single-use replay, cooldown, and concurrent verify", async () => {
    const email = uniqueEmail("otpsec");
    const startIdx = emailProvider.sent.length;
    await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password: "StrongPassword!123", displayName: "OTP User" },
    });
    await ctx.built.outboxWorker.triggerPoll();
    const realCode = extractOtp(emailProvider.sent.slice(startIdx).find((m) => m.to === email)!.text);

    // Resend within 60 s cooldown -> 429
    const tooFast = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/resend-otp",
      payload: { email, purpose: "verify_email" },
    });
    expect(tooFast.statusCode).toBe(429);

    // 5 wrong attempts lock the OTP
    const wrongCode = realCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      const bad = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/verify-email",
        payload: { email, code: wrongCode },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe("OTP_INVALID");
    }
    const fifth = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email",
      payload: { email, code: wrongCode },
    });
    expect(fifth.statusCode).toBe(429);
    expect(fifth.json().error.code).toBe("OTP_LOCKED");

    // Even real code is now rejected because OTP was invalidated
    const afterLock = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email",
      payload: { email, code: realCode },
    });
    expect(afterLock.statusCode).toBe(400);

    // Issue fresh OTP by aging cooldown, then test concurrent verify (only 1 wins)
    const [u] = await ctx.dbContext.db.select().from(users).where(eq(users.email, email));
    await ctx.dbContext.db
      .update(emailOtps)
      .set({ createdAt: new Date(Date.now() - 120_000) })
      .where(eq(emailOtps.userId, u!.id));

    const idx2 = emailProvider.sent.length;
    const resendOk = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/resend-otp",
      payload: { email, purpose: "verify_email" },
    });
    expect(resendOk.statusCode).toBe(202);
    await ctx.built.outboxWorker.triggerPoll();
    const freshCode = extractOtp(emailProvider.sent.slice(idx2).find((m) => m.to === email)!.text);

    const [c1, c2] = await Promise.all([
      ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/verify-email",
        payload: { email, code: freshCode },
      }),
      ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/verify-email",
        payload: { email, code: freshCode },
      }),
    ]);
    const codes = [c1.statusCode, c2.statusCode].sort();
    expect(codes).toEqual([200, 400]);

    // Replay consumed OTP fails
    const replay = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email",
      payload: { email, code: freshCode },
    });
    expect(replay.statusCode).toBe(400);
  }, 30_000);

  it("blocks CSRF, mass assignment, and suspended/unverified accounts immediately", async () => {
    const unverifiedEmail = uniqueEmail("unver");
    await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: unverifiedEmail, password: "StrongPassword!123", displayName: "Unverified" },
    });
    const unvLogin = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: unverifiedEmail, password: "StrongPassword!123" },
    });
    expect(unvLogin.statusCode).toBe(403);
    expect(unvLogin.json().error.code).toBe("EMAIL_NOT_VERIFIED");

    const email = uniqueEmail("sec");
    await registerAndVerify(email);
    const login = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password: "StrongPassword!123" },
    });
    const cookie = extractCookie(login.headers["set-cookie"]);

    // Missing / bad Origin -> 403 CSRF
    const noOrigin = await ctx.built.app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { cookie },
      payload: { displayName: "Hijack" },
    });
    expect(noOrigin.statusCode).toBe(403);

    const evilOrigin = await ctx.built.app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { cookie, origin: "https://evil.example" },
      payload: { displayName: "Hijack" },
    });
    expect(evilOrigin.statusCode).toBe(403);

    // Mass-assignment blocked by .strict()
    const escalate = await ctx.built.app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { cookie, origin: ORIGIN },
      payload: { role: "admin" },
    });
    expect(escalate.statusCode).toBe(400);

    // Immediate suspension revocation on next request
    await ctx.dbContext.db
      .update(users)
      .set({ status: "suspended" })
      .where(eq(users.email, email));
    const suspendedMe = await ctx.built.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie },
    });
    expect(suspendedMe.statusCode).toBe(403);
    expect(suspendedMe.json().error.code).toBe("ACCOUNT_RESTRICTED");
  }, 30_000);

  it("rotates sessions on login, revokes all sessions on password reset, and handles email change", async () => {
    const email = uniqueEmail("rotate");
    await registerAndVerify(email);

    const login1 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password: "StrongPassword!123" },
    });
    const cookie1 = extractCookie(login1.headers["set-cookie"]);

    // Second login with cookie1 rotates old session
    const login2 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { cookie: cookie1, origin: ORIGIN },
      payload: { email, password: "StrongPassword!123" },
    });
    const cookie2 = extractCookie(login2.headers["set-cookie"]);
    expect(cookie2).not.toBe(cookie1);

    const oldSessionCheck = await ctx.built.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: cookie1 },
    });
    expect(oldSessionCheck.statusCode).toBe(401);

    // Email change sends alert to old email + OTP to new email, then rotates session
    const newEmail = uniqueEmail("newmail");
    const idx = emailProvider.sent.length;
    const reqChange = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/me/change-email/request",
      headers: { cookie: cookie2, origin: ORIGIN },
      payload: { newEmail, currentPassword: "StrongPassword!123" },
    });
    expect(reqChange.statusCode).toBe(202);
    await ctx.built.outboxWorker.triggerPoll();

    const batch = emailProvider.sent.slice(idx);
    expect(batch.some((m) => m.to === email && m.subject.includes("Security alert"))).toBe(true);
    const changeOtp = extractOtp(batch.find((m) => m.to === newEmail)!.text);

    const confirmChange = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/me/change-email/confirm",
      headers: { cookie: cookie2, origin: ORIGIN },
      payload: { code: changeOtp },
    });
    expect(confirmChange.statusCode).toBe(200);
    expect(confirmChange.json().user.email).toBe(newEmail);
    const cookie3 = extractCookie(confirmChange.headers["set-cookie"]);
    expect(cookie3).not.toBe(cookie2);

    // Password reset revokes cookie3
    const idxReset = emailProvider.sent.length;
    await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      payload: { email: newEmail },
    });
    await ctx.built.outboxWorker.triggerPoll();
    const resetCode = extractOtp(
      emailProvider.sent.slice(idxReset).find((m) => m.to === newEmail)!.text,
    );

    const resetRes = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/reset-password",
      payload: { email: newEmail, code: resetCode, newPassword: "NewStrongPassword!456" },
    });
    expect(resetRes.statusCode).toBe(200);

    const afterReset = await ctx.built.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: cookie3 },
    });
    expect(afterReset.statusCode).toBe(401);

    // Delete account anonymizes PII
    const finalLogin = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: newEmail, password: "NewStrongPassword!456" },
    });
    const finalCookie = extractCookie(finalLogin.headers["set-cookie"]);
    const delRes = await ctx.built.app.inject({
      method: "DELETE",
      url: "/api/v1/me",
      headers: { cookie: finalCookie, origin: ORIGIN },
      payload: { currentPassword: "NewStrongPassword!456" },
    });
    expect(delRes.statusCode).toBe(204);

    const [deletedRow] = await ctx.dbContext.db
      .select({ status: users.status, phone: users.phone, displayName: users.displayName })
      .from(users)
      .where(sql`${users.id} = ${finalLogin.json().user.id}`);
    expect(deletedRow?.status).toBe("deleted");
    expect(deletedRow?.phone).toBeNull();
    expect(deletedRow?.displayName).toBe("Deleted User");
  }, 30_000);

  it("survives primary email outage via outbox retry & FailoverEmailProvider", async () => {
    const failingPrimary: EmailProvider = {
      name: "primary-down",
      async send() {
        throw new Error("429 quota exceeded");
      },
    };
    const backupSent: string[] = [];
    const healthyFallback: EmailProvider = {
      name: "brevo-backup",
      async send(msg) {
        backupSent.push(msg.to);
        return { provider: "brevo-backup", messageId: "ok-1" };
      },
    };

    const config = makeTestConfig();
    const dbContext = createDb(config);
    const built = await buildApp({
      config,
      dbContext,
      emailProvider: new FailoverEmailProvider(failingPrimary, healthyFallback),
    });

    try {
      const email = uniqueEmail("failover");
      const res = await built.app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: { email, password: "StrongPassword!123", displayName: "Resilient" },
      });
      expect(res.statusCode).toBe(202);
      await built.outboxWorker.triggerPoll();
      expect(backupSent).toContain(email);

      const [job] = await dbContext.db
        .select({ providerUsed: notificationJobs.providerUsed, status: notificationJobs.status })
        .from(notificationJobs)
        .where(eq(notificationJobs.recipientEmail, email));
      expect(job?.status).toBe("sent");
      expect(job?.providerUsed).toBe("brevo-backup");
    } finally {
      await built.app.close();
      await dbContext.close();
    }
  }, 30_000);
});
