import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { categories, communities, users } from "../src/db/schema.js";
import { hashPassword } from "../src/lib/security.js";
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
  if (!match) throw new Error(`Missing cookie ${name}`);
  return match.split(";")[0]!;
}

function extractOtp(text: string): string {
  const m = text.match(/\b(\d{6})\b/);
  if (!m) throw new Error(`No OTP found in: ${text}`);
  return m[1]!;
}

describe.skipIf(!HAS_TEST_DB)(
  "Phase 5 Security: Cross-Module IDOR, Mass Assignment, CSRF, CORS & Headers",
  () => {
    let ctx: Awaited<ReturnType<typeof createRealTestApp>>;
    let ownerCookie = "";
    let attackerCookie = "";
    let adminCookie = "";
    let communityId = "";
    let booksCatId = "";
    let idsCatId = "";
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    beforeAll(async () => {
      ctx = await createRealTestApp();
      await ctx.dbContext.pool.query("DELETE FROM security_counters");

      const [comm] = await ctx.dbContext.db
        .select({ id: communities.id })
        .from(communities)
        .where(eq(communities.slug, "main-campus"));
      const [books] = await ctx.dbContext.db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.slug, "books-study"));
      const [ids] = await ctx.dbContext.db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.slug, "ids-keys-docs"));
      communityId = comm!.id;
      booksCatId = books!.id;
      idsCatId = ids!.id;

      const makeUser = async (prefix: string, phone: string) => {
        const email = `${prefix}-${tag}@example.com`;
        const idx = ctx.email.sent.length;
        await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/auth/register",
          payload: { email, password: PW, displayName: prefix, phone },
        });
        await ctx.built.outboxWorker.triggerPoll();
        const otp = extractOtp(ctx.email.sent.slice(idx).find((m) => m.to === email)!.text);
        await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/auth/verify-email",
          payload: { email, code: otp },
        });
        const login = await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: { email, password: PW },
        });
        return extractCookieByName(login.headers["set-cookie"], "sh_session");
      };

      ownerCookie = await makeUser("secowner", "9876700001");
      attackerCookie = await makeUser("secatk", "9876700002");

      const adminEmail = `secadmin-${tag}@example.com`;
      await ctx.dbContext.db.insert(users).values({
        email: adminEmail,
        passwordHash: await hashPassword(PW),
        displayName: "secadmin",
        role: "admin",
        status: "active",
        emailVerifiedAt: new Date(),
      });
      const adminLogin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { email: adminEmail, password: PW },
      });
      adminCookie = extractCookieByName(adminLogin.headers["set-cookie"], "sh_admin_session");
    }, 60_000);

    afterAll(async () => {
      await ctx.built.app.close();
      await ctx.dbContext.close();
    });

    it("rejects mass-assignment attempts across auth, catalog, and reports", async () => {
      // Register with role/status/phoneVerified
      const regMass = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: {
          email: `mass-${tag}@example.com`,
          password: PW,
          displayName: "MassUser",
          role: "super_admin",
        },
      });
      expect(regMass.statusCode).toBe(400);

      // PATCH /me with phoneVerified
      const meMass = await ctx.built.app.inject({
        method: "PATCH",
        url: "/api/v1/me",
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: { phoneVerified: true },
      });
      expect(meMass.statusCode).toBe(400);

      // POST /listings with ownerId or status
      const listingMass = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/listings",
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: {
          kind: "sell",
          communityId,
          categoryId: booksCatId,
          title: "Mass Assignment Book",
          description: "Attempting to inject status field on create.",
          status: "hidden",
          details: { condition: "good", pricePaise: 10000, isNegotiable: false },
        },
      });
      expect(listingMass.statusCode).toBe(400);

      // POST /reports with priority
      const repMass = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/reports",
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: {
          targetType: "user",
          targetId: "00000000-0000-4000-8000-000000000001",
          reason: "spam",
          priority: "critical",
        },
      });
      expect(repMass.statusCode).toBe(400);
    });

    it("blocks CSRF on BOTH sh_session and sh_admin_session cookies", async () => {
      // Missing Origin on user cookie mutation -> 403
      const userNoOrigin = await ctx.built.app.inject({
        method: "PATCH",
        url: "/api/v1/me",
        headers: { cookie: ownerCookie },
        payload: { displayName: "ShouldFail" },
      });
      expect(userNoOrigin.statusCode).toBe(403);

      // Bad Origin on user cookie mutation -> 403
      const userBadOrigin = await ctx.built.app.inject({
        method: "PATCH",
        url: "/api/v1/me",
        headers: { cookie: ownerCookie, origin: "https://evil.example.com" },
        payload: { displayName: "ShouldFail" },
      });
      expect(userBadOrigin.statusCode).toBe(403);

      // Missing Origin on admin cookie mutation -> 403
      const adminNoOrigin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/logout",
        headers: { cookie: adminCookie },
      });
      expect(adminNoOrigin.statusCode).toBe(403);

      // Bad Origin on admin cookie mutation -> 403
      const adminBadOrigin = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/logout",
        headers: { cookie: adminCookie, origin: "https://evil.example.com" },
      });
      expect(adminBadOrigin.statusCode).toBe(403);
    });

    it("enforces security headers, CORS restrictions, and safe error responses", async () => {
      const evilCors = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/health",
        headers: { origin: "https://evil.example.com" },
      });
      expect(evilCors.statusCode).toBe(403);
      expect(evilCors.headers["access-control-allow-origin"]).toBeUndefined();

      const res = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/health",
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");

      const adminDash = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/dashboard",
        headers: { cookie: adminCookie },
      });
      expect(adminDash.statusCode).toBe(200);
      expect(adminDash.headers["cache-control"]).toBe("private, no-store");

      // Malformed UUID & SQLi-like query string produce safe errors with no SQL leak
      const sqli = await ctx.built.app.inject({
        method: "GET",
        url: "/api/v1/admin/users/not-a-uuid",
        headers: { cookie: adminCookie },
      });
      expect(sqli.statusCode).toBe(400);
      expect(JSON.stringify(sqli.json())).not.toMatch(/select |from |syntax error|stack/i);
    });

    it("prevents cross-module IDOR across listings, claims, and admin endpoints", async () => {
      // Owner creates a lost listing
      const createLost = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/listings",
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: {
          kind: "lost",
          communityId,
          categoryId: idsCatId,
          title: "IDOR Test Lost Keychain",
          description: "Keychain lost near main library entrance steps.",
          approxArea: "Library",
          details: { eventDate: "2026-01-15" },
        },
      });
      expect(createLost.statusCode).toBe(201);
      const listingId = createLost.json().listing.id as string;

      // Attacker cannot edit or delete owner's listing
      expect(
        (
          await ctx.built.app.inject({
            method: "PATCH",
            url: `/api/v1/listings/${listingId}`,
            headers: { cookie: attackerCookie, origin: ORIGIN },
            payload: { title: "Hijacked" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await ctx.built.app.inject({
            method: "DELETE",
            url: `/api/v1/listings/${listingId}`,
            headers: { cookie: attackerCookie, origin: ORIGIN },
          })
        ).statusCode,
      ).toBe(404);

      // Attacker cannot access admin endpoints using regular user cookie
      expect(
        (
          await ctx.built.app.inject({
            method: "GET",
            url: "/api/v1/admin/users",
            headers: { cookie: attackerCookie },
          })
        ).statusCode,
      ).toBe(401);
    });
  },
);
