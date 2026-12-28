import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  auditEvents,
  borrowRequests,
  categories,
  communities,
  contactAccessGrants,
  emailOtps,
  idempotencyKeys,
  listingImages,
  listings,
  moderationActions,
  notificationJobs,
  platformSettings,
  reports,
  securityCounters,
  sessions,
  users,
} from "../src/db/schema.js";
import {
  computeTotpAt,
  decryptSecret,
  encryptSecret,
  generateTotpSecretBase32,
  hashPassword,
  sha256Hex,
  verifyTotpCode,
} from "../src/lib/security.js";
import { runRetentionCleanup } from "../src/modules/moderation.js";
import { createRealTestApp, HAS_TEST_DB } from "./helpers.js";

const ORIGIN = "http://localhost:3001";
const PW = "StrongPassword!123";

function extractCookieByName(
  setCookieHeader: string | string[] | undefined,
  name: string,
): string {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const match = arr.find((c) => c.startsWith(`${name}=`));
  if (!match) throw new Error(`Missing cookie ${name} in ${JSON.stringify(arr)}`);
  return match.split(";")[0]!;
}

function extractOtp(text: string): string {
  const m = text.match(/\b(\d{6})\b/);
  if (!m) throw new Error(`No OTP found in: ${text}`);
  return m[1]!;
}

function isoDate(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

describe("Phase 5 Unit: AES-256-GCM & RFC 6238 TOTP", () => {
  it("encrypts/decrypts secrets and rejects tampered payloads", () => {
    const key = "unit-test-mfa-key-at-least-32-chars-long";
    const secret = generateTotpSecretBase32();
    const encrypted = encryptSecret(secret, key);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted, key)).toBe(secret);

    const tampered = `${encrypted.slice(0, -2)}AA`;
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it("verifies TOTP within ±1 step window and rejects invalid codes", () => {
    const secret = generateTotpSecretBase32();
    const now = Date.now();
    const step = Math.floor(now / 30_000);
    expect(verifyTotpCode(secret, computeTotpAt(secret, step), now)).toBe(true);
    expect(verifyTotpCode(secret, computeTotpAt(secret, step - 1), now)).toBe(true);
    expect(verifyTotpCode(secret, computeTotpAt(secret, step + 1), now)).toBe(true);
    expect(verifyTotpCode(secret, computeTotpAt(secret, step + 5), now)).toBe(false);
    expect(verifyTotpCode(secret, "abcdef", now)).toBe(false);
  });
});

describe.skipIf(!HAS_TEST_DB)(
  "Phase 5: Admin Auth, MFA, 4-Tier Staff RBAC, Moderation & Ops",
  () => {
    let ctx: Awaited<ReturnType<typeof createRealTestApp>>;
    let communityId = "";
    let toolsCatId = "";

    const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let userA: { id: string; email: string; cookie: string };
    let userB: { id: string; email: string; cookie: string };
    let targetUser: { id: string; email: string; cookie: string };
    let supportUser: { id: string; email: string; adminCookie: string };
    let modUser: { id: string; email: string; adminCookie: string };
    let adminUser: { id: string; email: string; adminCookie: string };
    let admin2User: { id: string; email: string; adminCookie: string };
    let superAdmin: {
      id: string;
      email: string;
      adminCookie: string;
      totpSecret: string;
      recoveryCodes: string[];
    };

    beforeAll(async () => {
      ctx = await createRealTestApp();
      await ctx.dbContext.pool.query("DELETE FROM security_counters");

      const [comm] = await ctx.dbContext.db
        .select({ id: communities.id })
        .from(communities)
        .where(eq(communities.slug, "main-campus"));
      const [tools] = await ctx.dbContext.db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.slug, "tools-equipment"));
      communityId = comm!.id;
      toolsCatId = tools!.id;

      const makeVerifiedUser = async (prefix: string, phone: string) => {
        const email = `${prefix}-${tag}@example.com`;
        const idx = ctx.email.sent.length;
        const reg = await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/auth/register",
          payload: { email, password: PW, displayName: prefix, phone },
        });
        expect(reg.statusCode).toBe(202);
        await ctx.built.outboxWorker.triggerPoll();
        const otp = extractOtp(ctx.email.sent.slice(idx).find((m) => m.to === email)!.text);
        const ver = await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/auth/verify-email",
          payload: { email, code: otp },
        });
        expect(ver.statusCode).toBe(200);
        const login = await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: { email, password: PW },
        });
        expect(login.statusCode).toBe(200);
        const [u] = await ctx.dbContext.db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email));
        return {
          id: u!.id,
          email,
          cookie: extractCookieByName(login.headers["set-cookie"], "sh_session"),
        };
      };

      const makeStaff = async (
        prefix: string,
        role: "support" | "moderator" | "admin" | "super_admin",
      ) => {
        const email = `${prefix}-${tag}@example.com`;
        const passwordHash = await hashPassword(PW);
        const [u] = await ctx.dbContext.db
          .insert(users)
          .values({
            email,
            passwordHash,
            displayName: prefix,
            role,
            status: "active",
            emailVerifiedAt: new Date(),
          })
          .returning({ id: users.id });
        const login = await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/admin/auth/login",
          payload: { email, password: PW },
        });
        expect(login.statusCode).toBe(200);
        return {
          id: u!.id,
          email,
          adminCookie: extractCookieByName(login.headers["set-cookie"], "sh_admin_session"),
          body: login.json(),
        };
      };

      userA = await makeVerifiedUser("p5usera", "9876600001");
      userB = await makeVerifiedUser("p5userb", "9876600002");
      targetUser = await makeVerifiedUser("p5target", "9876600003");
      supportUser = await makeStaff("p5support", "support");
      modUser = await makeStaff("p5mod", "moderator");
      adminUser = await makeStaff("p5admin", "admin");
      admin2User = await makeStaff("p5admin2", "admin");
      const sa = await makeStaff("p5super", "super_admin");
      superAdmin = {
        id: sa.id,
        email: sa.email,
        adminCookie: sa.adminCookie,
        totpSecret: "",
        recoveryCodes: [],
      };
      expect(sa.body.mfaSetupRequired).toBe(true);
    }, 90_000);

    afterAll(async () => {
      await ctx.built.app.close();
      await ctx.dbContext.close();
    });

    it("enforces isolated admin auth, super_admin mandatory MFA, recovery single-use, and lockout", async () => {
      // 1. Regular user cookie MUST fail on /admin/*
      const userOnAdmin = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/dashboard",
        headers: { cookie: userA.cookie },
      });
      expect(userOnAdmin.statusCode).toBe(401);

      // 2. Regular user trying /admin/auth/login gets generic 401
      const nonStaffLogin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { email: userA.email, password: PW },
      });
      expect(nonStaffLogin.statusCode).toBe(401);
      expect(nonStaffLogin.json().error.message).toBe("Invalid credentials.");

      // 3. super_admin blocked from /admin/dashboard until MFA setup + confirmed
      const blockedBeforeMfa = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/dashboard",
        headers: { cookie: superAdmin.adminCookie },
      });
      expect(blockedBeforeMfa.statusCode).toBe(403);

      // 4. MFA setup + confirm rotates cookie and issues 10 recovery codes
      const setupRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/mfa/setup",
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
      });
      expect(setupRes.statusCode).toBe(200);
      superAdmin.totpSecret = setupRes.json().secret as string;
      expect(setupRes.json().otpAuthUri).toContain("otpauth://totp/");

      const totpNow = computeTotpAt(superAdmin.totpSecret, Math.floor(Date.now() / 30_000));
      const confirmRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/mfa/confirm",
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
        payload: { code: totpNow },
      });
      expect(confirmRes.statusCode).toBe(200);
      expect(confirmRes.json().recoveryCodes).toHaveLength(10);
      superAdmin.recoveryCodes = confirmRes.json().recoveryCodes as string[];

      const rotatedCookie = extractCookieByName(confirmRes.headers["set-cookie"], "sh_admin_session");
      expect(rotatedCookie).not.toBe(superAdmin.adminCookie);
      superAdmin.adminCookie = rotatedCookie;

      // 5. Logout & re-login requires MFA verify; recovery code is single-use
      const logoutRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/logout",
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
      });
      expect(logoutRes.statusCode).toBe(204);

      const relogin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { email: superAdmin.email, password: PW },
      });
      expect(relogin.statusCode).toBe(200);
      expect(relogin.json().mfaRequired).toBe(true);
      const pendingCookie = extractCookieByName(relogin.headers["set-cookie"], "sh_admin_session");

      const stillBlocked = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/dashboard",
        headers: { cookie: pendingCookie },
      });
      expect(stillBlocked.statusCode).toBe(403);

      const recoveryCode = superAdmin.recoveryCodes[0]!;
      const verifyRecovery = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/mfa/verify",
        headers: { cookie: pendingCookie, origin: ORIGIN },
        payload: { code: recoveryCode },
      });
      expect(verifyRecovery.statusCode).toBe(200);
      superAdmin.adminCookie = extractCookieByName(
        verifyRecovery.headers["set-cookie"],
        "sh_admin_session",
      );

      // Reusing same recovery code must fail
      const relogin2 = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { email: superAdmin.email, password: PW },
      });
      const pendingCookie2 = extractCookieByName(relogin2.headers["set-cookie"], "sh_admin_session");
      const reuseRecovery = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/mfa/verify",
        headers: { cookie: pendingCookie2, origin: ORIGIN },
        payload: { code: recoveryCode },
      });
      expect(reuseRecovery.statusCode).toBe(401);

      // 6. 5 consecutive failed logins lock out staff account for 30 min
      const lockEmail = `lockstaff-${tag}@example.com`;
      await ctx.dbContext.db.insert(users).values({
        email: lockEmail,
        passwordHash: await hashPassword(PW),
        displayName: "lockstaff",
        role: "support",
        status: "active",
        emailVerifiedAt: new Date(),
      });
      for (let i = 0; i < 5; i++) {
        const fail = await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/admin/auth/login",
          payload: { email: lockEmail, password: "WrongPassword!999" },
        });
        expect(fail.statusCode).toBe(401);
      }
      const lockedRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { email: lockEmail, password: PW },
      });
      expect(lockedRes.statusCode).toBe(429);

      // 7. Admin password reset revokes all sessions
      const resetTargetEmail = `resetstaff-${tag}@example.com`;
      await ctx.dbContext.db.insert(users).values({
        email: resetTargetEmail,
        passwordHash: await hashPassword(PW),
        displayName: "resetstaff",
        role: "moderator",
        status: "active",
        emailVerifiedAt: new Date(),
      });
      const staffLogin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { email: resetTargetEmail, password: PW },
      });
      const oldAdminCookie = extractCookieByName(
        staffLogin.headers["set-cookie"],
        "sh_admin_session",
      );
      const sentBefore = ctx.email.sent.length;
      const forgotRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/forgot-password",
        payload: { email: resetTargetEmail },
      });
      expect(forgotRes.statusCode).toBe(202);
      await ctx.built.outboxWorker.triggerPoll();
      const resetOtp = extractOtp(
        ctx.email.sent.slice(sentBefore).find((m) => m.to === resetTargetEmail)!.text,
      );
      const resetRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/reset-password",
        payload: { email: resetTargetEmail, code: resetOtp, newPassword: "NewStrongPassword!456" },
      });
      expect(resetRes.statusCode).toBe(200);
      const oldMe = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/auth/me",
        headers: { cookie: oldAdminCookie },
      });
      expect(oldMe.statusCode).toBe(401);
    }, 60_000);

    it("enforces 4-tier staff RBAC matrix and step-up auth for sensitive operations", async () => {
      // support can read dashboard, cannot moderate/audit/settings/appeals/ops
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/admin/dashboard",
            headers: { cookie: supportUser.adminCookie },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/users/${targetUser.id}/moderate`,
            headers: { cookie: supportUser.adminCookie, origin: ORIGIN },
            payload: { action: "warn", reason: "Testing unauthorized warn" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/admin/audit-events",
            headers: { cookie: supportUser.adminCookie },
          })
        ).statusCode,
      ).toBe(403);

      // moderator can warn, cannot suspend/ban/appeals/audit/settings
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/users/${targetUser.id}/moderate`,
            headers: { cookie: modUser.adminCookie, origin: ORIGIN },
            payload: { action: "warn", reason: "First polite warning" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/users/${targetUser.id}/moderate`,
            headers: { cookie: modUser.adminCookie, origin: ORIGIN },
            payload: { action: "suspend", reason: "Moderator cannot suspend" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/admin/appeals",
            headers: { cookie: modUser.adminCookie },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/admin/settings",
            headers: { cookie: modUser.adminCookie },
          })
        ).statusCode,
      ).toBe(403);

      // admin can read settings/audit/ops, cannot patch settings or change roles, cannot moderate self or super_admin
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/admin/settings",
            headers: { cookie: adminUser.adminCookie },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await ctx.built.app.inject({
            method: "PATCH",
            url: "/api/v1/admin/settings/max_images_per_listing",
            headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
            payload: { value: 6, reason: "Testing block", confirmPassword: PW, totpCode: "000000" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/users/${adminUser.id}/moderate`,
            headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
            payload: { action: "suspend", reason: "Self suspend attempt" },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/users/${superAdmin.id}/moderate`,
            headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
            payload: { action: "suspend", reason: "Lower role attacking super_admin" },
          })
        ).statusCode,
      ).toBe(403);

      // super_admin PATCH /admin/settings requires valid step-up password + TOTP and writes before/after audit
      const [settingsCount] = await ctx.dbContext.db.execute<{ c: string }>(
        sql`SELECT COUNT(*) AS c FROM platform_settings`,
      ).then((r) => r.rows);
      expect(Number(settingsCount?.c ?? 0)).toBeGreaterThanOrEqual(7);

      const badStepUp = await ctx.built.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/max_images_per_listing",
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
        payload: { value: 6, reason: "Wrong TOTP test", confirmPassword: PW, totpCode: "000000" },
      });
      expect(badStepUp.statusCode).toBe(401);

      const validTotp = computeTotpAt(superAdmin.totpSecret, Math.floor(Date.now() / 30_000));
      const badTypeSetting = await ctx.built.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/max_images_per_listing",
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
        payload: { value: -5, reason: "Invalid negative test", confirmPassword: PW, totpCode: validTotp },
      });
      expect(badTypeSetting.statusCode).toBe(400);

      const okSetting = await ctx.built.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/max_images_per_listing",
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
        payload: { value: 6, reason: "Increase cap for test", confirmPassword: PW, totpCode: validTotp },
      });
      expect(okSetting.statusCode).toBe(200);
      expect(okSetting.json().setting.value).toBe(6);

      // Restore original setting to keep seed state clean
      await ctx.dbContext.db
        .update(platformSettings)
        .set({ value: 5 })
        .where(eq(platformSettings.key, "max_images_per_listing"));

      const [settingsAudit] = await ctx.dbContext.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "settings.updated"))
        .limit(1);
      expect(settingsAudit).toBeTruthy();
      expect((settingsAudit!.metadata as Record<string, unknown>).before).toBe(5);
      expect((settingsAudit!.metadata as Record<string, unknown>).after).toBe(6);

      // super_admin cannot change own role
      const selfRole = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/users/${superAdmin.id}/role`,
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
        payload: { role: "user", reason: "Self demote", confirmPassword: PW, totpCode: validTotp },
      });
      expect(selfRole.statusCode).toBe(400);

      // super_admin promotes and restores user role
      const promote = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/users/${userB.id}/role`,
        headers: { cookie: superAdmin.adminCookie, origin: ORIGIN },
        payload: { role: "support", reason: "Temporary support", confirmPassword: PW, totpCode: validTotp },
      });
      expect(promote.statusCode).toBe(200);
      expect(promote.json().user.role).toBe("support");
      await ctx.dbContext.db.update(users).set({ role: "user" }).where(eq(users.id, userB.id));
    }, 60_000);

    it("handles moderation, ban revocation, appeals overturn, reports priority, listings, dispute resolution, and ops replay", async () => {
      // 1. Create a lend listing by userA and hide/restore via moderator
      const listingRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/listings",
        headers: { cookie: userA.cookie, origin: ORIGIN },
        payload: {
          kind: "lend",
          communityId,
          categoryId: toolsCatId,
          title: "Phase 5 Torque Wrench",
          description: "Calibrated torque wrench for campus workshop testing.",
          details: { condition: "good", rentPerDayPaise: 5000, depositPaise: 20000 },
        },
      });
      expect(listingRes.statusCode).toBe(201);
      const listingId = listingRes.json().listing.id as string;
      const listingShortId = listingRes.json().listing.shortId as string;

      const sentBeforeHide = ctx.email.sent.length;
      const hideRes = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/listings/${listingId}/moderate`,
        headers: { cookie: modUser.adminCookie, origin: ORIGIN },
        payload: { action: "hide", reason: "Reviewing listing photo clarity" },
      });
      expect(hideRes.statusCode).toBe(200);
      expect(hideRes.json().listing.status).toBe("hidden");
      await ctx.built.outboxWorker.triggerPoll();
      expect(
        ctx.email.sent.slice(sentBeforeHide).some((m) => m.to === userA.email && m.subject.includes("listing moderation")),
      ).toBe(true);

      const restoreRes = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/listings/${listingId}/moderate`,
        headers: { cookie: modUser.adminCookie, origin: ORIGIN },
        payload: { action: "restore", reason: "Verified listing details" },
      });
      expect(restoreRes.statusCode).toBe(200);
      expect(restoreRes.json().listing.status).toBe("active");

      // 2. Borrow dispute resolution unfreezes GiST slot so a new overlapping booking approves!
      const sDate = isoDate(10);
      const eDate = isoDate(13);
      const br1 = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/listings/${listingShortId}/borrow-requests`,
        headers: { cookie: userB.cookie, origin: ORIGIN },
        payload: { startDate: sDate, endDate: eDate },
      });
      expect(br1.statusCode).toBe(201);
      const br1Id = br1.json().request.id as string;
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/borrow-requests/${br1Id}/approve`,
            headers: { cookie: userA.cookie, origin: ORIGIN },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/borrow-requests/${br1Id}/confirm-handover`,
            headers: { cookie: userA.cookie, origin: ORIGIN },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/borrow-requests/${br1Id}/dispute`,
            headers: { cookie: userB.cookie, origin: ORIGIN },
            payload: { reason: "dispute", details: "Testing dispute resolution workflow" },
          })
        ).statusCode,
      ).toBe(201);

      // While disputed, overlapping booking is blocked by availability pre-check
      const br2Blocked = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/listings/${listingShortId}/borrow-requests`,
        headers: { cookie: targetUser.cookie, origin: ORIGIN },
        payload: { startDate: sDate, endDate: eDate },
      });
      expect(br2Blocked.statusCode).toBe(409);

      // Support role resolves dispute -> unfreezes slot & notifies both parties
      const sentBeforeResolve = ctx.email.sent.length;
      const resolveDispute = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/borrow-requests/${br1Id}/resolve-dispute`,
        headers: { cookie: supportUser.adminCookie, origin: ORIGIN },
        payload: { outcome: "cancelled", resolutionNote: "Parties cancelled amicably" },
      });
      expect(resolveDispute.statusCode).toBe(200);
      expect(resolveDispute.json().request.status).toBe("cancelled");
      await ctx.built.outboxWorker.triggerPoll();
      expect(
        ctx.email.sent.slice(sentBeforeResolve).some((m) => m.to === userA.email && m.subject.includes("dispute resolved")),
      ).toBe(true);
      expect(
        ctx.email.sent.slice(sentBeforeResolve).some((m) => m.to === userB.email && m.subject.includes("dispute resolved")),
      ).toBe(true);

      // Admin listings excludes searchVector & sets Cache-Control
      const adminListings = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/listings?limit=5",
        headers: { cookie: supportUser.adminCookie },
      });
      expect(adminListings.statusCode).toBe(200);
      expect(adminListings.headers["cache-control"]).toBe("private, no-store");
      expect(adminListings.json().data[0]).not.toHaveProperty("searchVector");

      // Admin borrows/reports/appeals expose nextCursor
      const adminBorrows = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/borrow-requests?limit=5",
        headers: { cookie: supportUser.adminCookie },
      });
      expect(adminBorrows.statusCode).toBe(200);
      expect(adminBorrows.json()).toHaveProperty("nextCursor");

      const adminCats = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/categories",
        headers: { cookie: adminUser.adminCookie },
      });
      expect(adminCats.statusCode).toBe(200);
      expect(adminCats.json().data.length).toBeGreaterThanOrEqual(1);

      // Now overlapping booking can be created and approved cleanly!
      const br2 = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/listings/${listingShortId}/borrow-requests`,
        headers: { cookie: targetUser.cookie, origin: ORIGIN },
        payload: { startDate: sDate, endDate: eDate },
      });
      expect(br2.statusCode).toBe(201);
      const br2Id = br2.json().request.id as string;

      const approveBr2 = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/borrow-requests/${br2Id}/approve`,
        headers: { cookie: userA.cookie, origin: ORIGIN },
      });
      expect(approveBr2.statusCode).toBe(200);

      // 3. Reports priority queue ordering + assign + resolve
      const repMed = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/reports",
        headers: { cookie: userB.cookie, origin: ORIGIN, "idempotency-key": `rep-med-${tag}` },
        payload: { targetType: "listing", targetId: listingId, reason: "spam", details: "Medium test" },
      });
      expect(repMed.statusCode).toBe(201);
      // Duplicate open report by same user on same target is blocked (409)
      const repDup = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/reports",
        headers: { cookie: userB.cookie, origin: ORIGIN, "idempotency-key": `rep-dup-${tag}` },
        payload: { targetType: "listing", targetId: listingId, reason: "scam", details: "Dup test" },
      });
      expect(repDup.statusCode).toBe(409);

      const repHigh = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/reports",
        headers: { cookie: targetUser.cookie, origin: ORIGIN, "idempotency-key": `rep-hi-${tag}` },
        payload: { targetType: "listing", targetId: listingId, reason: "scam", details: "High test" },
      });
      expect(repHigh.statusCode).toBe(201);
      const repMedId = repMed.json().report.id as string;
      const repHighId = repHigh.json().report.id as string;

      // Assigning report to non-staff user must fail (400)
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/reports/${repMedId}/assign`,
            headers: { cookie: modUser.adminCookie, origin: ORIGIN },
            payload: { moderatorId: userB.id, priority: "critical" },
          })
        ).statusCode,
      ).toBe(400);

      // Escalate repMedId to critical via moderator
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/reports/${repMedId}/assign`,
            headers: { cookie: modUser.adminCookie, origin: ORIGIN },
            payload: { priority: "critical" },
          })
        ).statusCode,
      ).toBe(200);

      const queueRes = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/reports",
        headers: { cookie: supportUser.adminCookie },
      });
      expect(queueRes.statusCode).toBe(200);
      const qIds = (queueRes.json().data as Array<{ id: string }>).map((r) => r.id);
      expect(qIds.indexOf(repMedId)).toBeLessThan(qIds.indexOf(repHighId));

      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/reports/${repMedId}/resolve`,
            headers: { cookie: modUser.adminCookie, origin: ORIGIN },
            payload: { status: "dismissed", resolutionNote: "Verified false alarm" },
          })
        ).statusCode,
      ).toBe(200);

      // 4. Suspend user (requires step-up password!) -> session revoked -> user appeals -> original admin blocked -> admin2 overturns -> reinstated!
      const suspendNoStepUp = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/users/${targetUser.id}/moderate`,
        headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
        payload: { action: "suspend", reason: "Missing step-up password" },
      });
      expect(suspendNoStepUp.statusCode).toBe(400);

      const suspendRes = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/users/${targetUser.id}/moderate`,
        headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
        payload: { action: "suspend", reason: "Temporary suspension for appeal test", confirmPassword: PW },
      });
      expect(suspendRes.statusCode).toBe(200);

      // Existing cookie is immediately revoked!
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/me",
            headers: { cookie: targetUser.cookie },
          })
        ).statusCode,
      ).toBe(401);

      // Re-login suspended user: allowed to submit appeal ONLY, still 403 on regular endpoints
      const suspLogin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: targetUser.email, password: PW },
      });
      expect(suspLogin.statusCode).toBe(200);
      const suspCookie = extractCookieByName(suspLogin.headers["set-cookie"], "sh_session");
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/me",
            headers: { cookie: suspCookie },
          })
        ).statusCode,
      ).toBe(403);

      const [modAct] = await ctx.dbContext.db
        .select()
        .from(moderationActions)
        .where(
          and(
            eq(moderationActions.targetId, targetUser.id),
            eq(moderationActions.action, "suspend_user"),
          ),
        )
        .orderBy(desc(moderationActions.createdAt))
        .limit(1);
      expect(modAct).toBeTruthy();

      const appealRes = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/appeals",
        headers: { cookie: suspCookie, origin: ORIGIN },
        payload: { moderationActionId: modAct!.id, reason: "Please review this suspension again." },
      });
      expect(appealRes.statusCode).toBe(201);
      const appealId = appealRes.json().appeal.id as string;

      // Same admin who suspended cannot decide appeal
      expect(
        (
          await ctx.built.app.inject({
            method: "POST",
            url: `/api/v1/admin/appeals/${appealId}/decide`,
            headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
            payload: { status: "overturned", decisionNote: "Trying to decide own action" },
          })
        ).statusCode,
      ).toBe(403);

      // Second admin overturns -> targetUser reinstated!
      const sentBeforeAppeal = ctx.email.sent.length;
      const overturnRes = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/appeals/${appealId}/decide`,
        headers: { cookie: admin2User.adminCookie, origin: ORIGIN },
        payload: { status: "overturned", decisionNote: "Reviewed and cleared." },
      });
      expect(overturnRes.statusCode).toBe(200);
      await ctx.built.outboxWorker.triggerPoll();
      expect(
        ctx.email.sent.slice(sentBeforeAppeal).some((m) => m.to === targetUser.email && m.subject.includes("appeal decision")),
      ).toBe(true);

      const [reinstated] = await ctx.dbContext.db
        .select({ status: users.status })
        .from(users)
        .where(eq(users.id, targetUser.id));
      expect(reinstated!.status).toBe("active");

      // 5. Ban with step-up revokes active bilateral contact grants created by br2 approval immediately
      const [grant] = await ctx.dbContext.db
        .select({ id: contactAccessGrants.id, status: contactAccessGrants.status })
        .from(contactAccessGrants)
        .where(
          and(
            eq(contactAccessGrants.contextType, "borrow_request"),
            eq(contactAccessGrants.contextId, br2Id),
            eq(contactAccessGrants.grantorId, targetUser.id),
            eq(contactAccessGrants.granteeId, userA.id),
          ),
        )
        .limit(1);
      expect(grant?.status).toBe("active");

      const banRes = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/users/${targetUser.id}/moderate`,
        headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
        payload: { action: "ban", reason: "Permanent ban test", confirmPassword: PW },
      });
      expect(banRes.statusCode).toBe(200);

      // Banned user cannot log back in
      const bannedLogin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: targetUser.email, password: PW },
      });
      expect(bannedLogin.statusCode).toBe(403);

      const [grantAfterBan] = await ctx.dbContext.db
        .select({ status: contactAccessGrants.status })
        .from(contactAccessGrants)
        .where(eq(contactAccessGrants.id, grant!.id));
      expect(grantAfterBan!.status).toBe("revoked");

      // 6. Ops status + dead-letter outbox replay
      const [deadJob] = await ctx.dbContext.db
        .insert(notificationJobs)
        .values({
          recipientEmail: userA.email,
          template: "generic_notice",
          payload: { subject: "Replay test", message: "Recovered dead letter" },
          status: "dead",
          attempts: 5,
          lastError: "Simulated permanent failure",
        })
        .returning({ id: notificationJobs.id });

      const opsRes = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/ops/status",
        headers: { cookie: adminUser.adminCookie },
      });
      expect(opsRes.statusCode).toBe(200);
      expect(opsRes.json().ops.outbox.dead).toBeGreaterThanOrEqual(1);
      expect(opsRes.json().ops.outbox).toHaveProperty("oldestPendingAgeSeconds");
      expect(opsRes.json().ops.dbPool).toHaveProperty("totalCount");

      const replayRes = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/admin/ops/outbox/${deadJob!.id}/replay`,
        headers: { cookie: adminUser.adminCookie, origin: ORIGIN },
      });
      expect(replayRes.statusCode).toBe(200);
      expect(replayRes.json().job.status).toBe("pending");
      await ctx.built.outboxWorker.triggerPoll();
      expect(ctx.email.sent.some((m) => m.subject === "Replay test")).toBe(true);
    }, 90_000);

    it("runs retention cleanup sweeping expired ephemeral rows while preserving active data", async () => {
      const past = new Date(Date.now() - 40 * 86_400_000);
      await ctx.dbContext.db.insert(emailOtps).values({
        userId: userA.id,
        purpose: "verify_email",
        targetEmail: userA.email,
        codeHash: sha256Hex("expired-otp"),
        expiresAt: past,
      });
      await ctx.dbContext.db.insert(sessions).values({
        tokenHash: sha256Hex(`expired-session-${tag}`),
        userId: userA.id,
        scope: "user",
        expiresAt: past,
        absoluteExpiresAt: past,
      });
      await ctx.dbContext.db.insert(idempotencyKeys).values({
        userId: userA.id,
        key: `old-idem-${tag}`,
        method: "POST",
        path: "/test",
        requestHash: sha256Hex("req"),
        responseStatus: 200,
        responseBody: {},
        expiresAt: past,
      });
      await ctx.dbContext.db.insert(securityCounters).values({
        scope: "login",
        keyHash: sha256Hex(`old-cnt-${tag}`),
        windowStart: past,
        count: 1,
        expiresAt: past,
      });
      const [oldSent] = await ctx.dbContext.db
        .insert(notificationJobs)
        .values({
          recipientEmail: userA.email,
          template: "generic_notice",
          payload: { subject: "Old sent" },
          status: "sent",
          sentAt: past,
        })
        .returning({ id: notificationJobs.id });

      // Seed an expired orphan image + quarantine object to verify storage cleanup
      const [anyListing] = await ctx.dbContext.db
        .select({ id: listings.id })
        .from(listings)
        .limit(1);
      const qKey = `uploads/tmp/${userA.id}/orphan-${tag}`;
      ctx.storage.quarantine.set(qKey, { body: Buffer.from("orphan"), contentType: "image/jpeg" });
      await ctx.dbContext.db.insert(listingImages).values({
        listingId: anyListing!.id,
        uploadedBy: userA.id,
        status: "initiated",
        declaredMime: "image/jpeg",
        declaredBytes: 123,
        tempObjectKey: qKey,
        cleanupAfter: past,
      });

      const result = await runRetentionCleanup(ctx.dbContext.db, ctx.storage);
      expect(result.expiredOtps).toBeGreaterThanOrEqual(1);
      expect(result.expiredSessions).toBeGreaterThanOrEqual(1);
      expect(result.expiredIdempotency).toBeGreaterThanOrEqual(1);
      expect(result.expiredCounters).toBeGreaterThanOrEqual(1);
      expect(result.oldSentEmails).toBeGreaterThanOrEqual(1);
      expect(result.orphanImages).toBeGreaterThanOrEqual(1);
      expect(result.orphanStorageErrors).toBe(0);
      expect(ctx.storage.quarantine.has(qKey)).toBe(false);

      // Verify oldSent removed while active userA remains intact
      const [stillThere] = await ctx.dbContext.db
        .select({ id: notificationJobs.id })
        .from(notificationJobs)
        .where(eq(notificationJobs.id, oldSent!.id));
      expect(stillThere).toBeUndefined();

      const [activeUser] = await ctx.dbContext.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userA.id));
      expect(activeUser).toBeTruthy();

      // Suppress unused imports check for tables queried indirectly
      void borrowRequests;
      void listingImages;
      void listings;
      void reports;
    }, 30_000);
  },
);
