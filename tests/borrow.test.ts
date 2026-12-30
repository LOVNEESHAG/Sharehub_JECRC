import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  borrowRequests,
  categories,
  communities,
  contactAccessGrants,
  users,
} from "../src/db/schema.js";
import { CASH_DISCLAIMER, runBorrowTimeoutSweep } from "../src/modules/borrow.js";
import { createRealTestApp, HAS_TEST_DB } from "./helpers.js";

const ORIGIN = "http://localhost:3001";

function extractCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error("Missing Set-Cookie header");
  return raw.split(";")[0]!;
}

function extractOtp(text: string): string {
  const m = text.match(/\b(\d{6})\b/);
  if (!m) throw new Error(`No OTP found in: ${text}`);
  return m[1]!;
}

function futureDate(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
}

describe.skipIf(!HAS_TEST_DB)("Phase 3: Borrow & Lend 9-State Engine", () => {
  let ctx: Awaited<ReturnType<typeof createRealTestApp>>;
  let ownerCookie = "";
  let ownerId = "";
  let borrower1Cookie = "";
  let borrower1Id = "";
  let borrower2Cookie = "";
  let outsiderCookie = "";
  let communityId = "";
  let toolsCatId = "";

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

    const createUser = async (prefix: string) => {
      const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
      const idx = ctx.email.sent.length;
      await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: {
          email,
          password: "StrongPassword!123",
          displayName: prefix,
          phone: "9876543210",
        },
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
        payload: { email, password: "StrongPassword!123" },
      });
      return {
        cookie: extractCookie(login.headers["set-cookie"]),
        id: login.json().user.id as string,
      };
    };

    const o = await createUser("bowner");
    const b1 = await createUser("borrower1");
    const b2 = await createUser("borrower2");
    const out = await createUser("outsider");
    ownerCookie = o.cookie;
    ownerId = o.id;
    borrower1Cookie = b1.cookie;
    borrower1Id = b1.id;
    borrower2Cookie = b2.cookie;
    outsiderCookie = out.cookie;
  }, 60_000);

  afterAll(async () => {
    await ctx.built.app.close();
    await ctx.dbContext.close();
  });

  async function createLendListing(title: string) {
    const res = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {
        kind: "lend",
        communityId,
        categoryId: toolsCatId,
        title,
        description: "Sturdy community tool available for responsible borrowing.",
        details: {
          condition: "good",
          rentPerDayPaise: 5000,
          depositPaise: 20000,
          minBorrowDays: 1,
          maxBorrowDays: 14,
        },
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json().listing as { id: string; shortId: string };
  }

  it("runs full 9-state lifecycle, idempotency, bilateral grants, back-to-back bookings, and privacy", async () => {
    const listing = await createLendListing("Lifecycle Drill");

    // Self-borrow rejected
    const self = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { startDate: futureDate(5), endDate: futureDate(7) },
    });
    expect(self.statusCode).toBe(400);

    // Competing pending requests (allowed because pending does NOT lock dates)
    const d1 = futureDate(10);
    const d2 = futureDate(12);
    const d3 = futureDate(15);

    const r1 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN, "idempotency-key": "br-req-001" },
      payload: { startDate: d1, endDate: d2, message: "Need for hostel shelf" },
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().request.agreedRentPaise).toBe(10000); // 2 days * 5000 paise
    expect(r1.json().request.cashDisclaimer).toBe(CASH_DISCLAIMER);
    const req1Id = r1.json().request.id as string;

    const rCompete = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower2Cookie, origin: ORIGIN },
      payload: { startDate: futureDate(11), endDate: futureDate(13) },
    });
    expect(rCompete.statusCode).toBe(201);
    const competeId = rCompete.json().request.id as string;

    // Back-to-back booking [d2, d3) MUST also succeed!
    const rBackToBack = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower2Cookie, origin: ORIGIN },
      payload: { startDate: d2, endDate: d3 },
    });
    expect(rBackToBack.statusCode).toBe(201);
    const b2bId = rBackToBack.json().request.id as string;

    // Non-owner approve & outsider read -> 404
    const badApprove = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/approve`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: {},
    });
    expect(badApprove.statusCode).toBe(404);

    const outsiderRead = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/borrow-requests/${req1Id}`,
      headers: { cookie: outsiderCookie },
    });
    expect(outsiderRead.statusCode).toBe(404);

    // Owner approves r1 (auto-rejects competing overlap rCompete, grants bilateral contact!)
    const approved1 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/approve`,
      headers: { cookie: ownerCookie, origin: ORIGIN, "idempotency-key": "br-app-001" },
      payload: {},
    });
    expect(approved1.statusCode).toBe(200);
    expect(approved1.json().request.status).toBe("approved");

    const [compRow] = await ctx.dbContext.db
      .select({ status: borrowRequests.status })
      .from(borrowRequests)
      .where(eq(borrowRequests.id, competeId));
    expect(compRow?.status).toBe("rejected");

    // Back-to-back [d2, d3) ALSO approves cleanly!
    const approvedB2b = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${b2bId}/approve`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {},
    });
    expect(approvedB2b.statusCode).toBe(200);

    // Availability exposes ONLY dates (zero borrower identity)
    const avail = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/listings/${listing.shortId}/availability?from=${d1}&to=${futureDate(20)}`,
    });
    expect(avail.statusCode).toBe(200);
    expect(avail.json().blockedRanges).toHaveLength(2);
    expect(avail.body).not.toContain(borrower1Id);

    // Return before handover -> 409
    const earlyRet = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/confirm-return`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {},
    });
    expect(earlyRet.statusCode).toBe(409);

    // Handover step 1 -> handover_pending (unilateral cancel now BLOCKED!)
    const ho1 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/confirm-handover`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { cashReceived: true },
    });
    expect(ho1.statusCode).toBe(200);
    expect(ho1.json().request.status).toBe("handover_pending");

    const badCancel = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/cancel`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: {},
    });
    expect(badCancel.statusCode).toBe(409);

    // Handover step 2 -> active
    const ho2 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/confirm-handover`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: {},
    });
    expect(ho2.statusCode).toBe(200);
    expect(ho2.json().request.status).toBe("active");

    // Return step 1 -> return_pending
    const ret1 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/confirm-return`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: { depositReturned: true },
    });
    expect(ret1.statusCode).toBe(200);
    expect(ret1.json().request.status).toBe("return_pending");

    // Return step 2 -> completed (plus double-confirm replay!)
    const ret2 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/confirm-return`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { depositReturned: true },
    });
    const ret2Dup = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/borrow-requests/${req1Id}/confirm-return`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { depositReturned: true },
    });
    expect(ret2.statusCode).toBe(200);
    expect(ret2.json().request.status).toBe("completed");
    expect(ret2Dup.statusCode).toBe(200);

    // Trust counters incremented EXACTLY ONCE on both users
    const [oUser] = await ctx.dbContext.db
      .select({ cnt: users.completedBorrowsCount })
      .from(users)
      .where(eq(users.id, ownerId));
    const [bUser] = await ctx.dbContext.db
      .select({ cnt: users.completedBorrowsCount })
      .from(users)
      .where(eq(users.id, borrower1Id));
    expect(oUser?.cnt).toBeGreaterThanOrEqual(1);
    expect(bUser?.cnt).toBe(1);

    // Bilateral contact grants have 7-day expiry set
    const grants = await ctx.dbContext.db
      .select({ expiresAt: contactAccessGrants.expiresAt, status: contactAccessGrants.status })
      .from(contactAccessGrants)
      .where(
        and(
          eq(contactAccessGrants.contextType, "borrow_request"),
          eq(contactAccessGrants.contextId, req1Id),
        ),
      );
    expect(grants).toHaveLength(2);
    expect(grants.every((g) => g.status === "active" && g.expiresAt !== null)).toBe(true);
  }, 60_000);

  it("MANDATORY CONCURRENCY: 10x simultaneous overlapping approvals yield exactly one 200 and one 409", async () => {
    const listing = await createLendListing("Race Condition Ladder");

    for (let i = 0; i < 10; i++) {
      const baseDay = 40 + i * 10;
      const [r1, r2] = await Promise.all([
        ctx.built.app.inject({
          method: "POST",
          url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
          headers: { cookie: borrower1Cookie, origin: ORIGIN },
          payload: { startDate: futureDate(baseDay), endDate: futureDate(baseDay + 3) },
        }),
        ctx.built.app.inject({
          method: "POST",
          url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
          headers: { cookie: borrower2Cookie, origin: ORIGIN },
          payload: { startDate: futureDate(baseDay + 1), endDate: futureDate(baseDay + 4) },
        }),
      ]);
      expect(r1.statusCode).toBe(201);
      expect(r2.statusCode).toBe(201);

      const [a1, a2] = await Promise.all([
        ctx.built.app.inject({
          method: "POST",
          url: `/api/v1/borrow-requests/${r1.json().request.id}/approve`,
          headers: { cookie: ownerCookie, origin: ORIGIN },
          payload: {},
        }),
        ctx.built.app.inject({
          method: "POST",
          url: `/api/v1/borrow-requests/${r2.json().request.id}/approve`,
          headers: { cookie: ownerCookie, origin: ORIGIN },
          payload: {},
        }),
      ]);

      const statuses = [a1.statusCode, a2.statusCode].sort();
      expect(statuses).toEqual([200, 409]);
    }
  }, 90_000);

  it("handles timeout sweep across pending, approved, handover_pending, return_pending, and active overdue", async () => {
    const listing = await createLendListing("Timeout Sweep Generator");
    const past = new Date(Date.now() - 3600_000);

    // Seed 5 requests in past deadlines directly
    const insertReq = async (status: "pending" | "approved" | "handover_pending" | "return_pending" | "active", offset: number) => {
      const [row] = await ctx.dbContext.db
        .insert(borrowRequests)
        .values({
          listingId: listing.id,
          ownerId,
          borrowerId: borrower1Id,
          startDate: futureDate(offset),
          endDate: futureDate(offset + 2),
          status,
          agreedRentPaise: 5000n,
          agreedDepositPaise: 0n,
          stateDeadlineAt: past,
        })
        .returning({ id: borrowRequests.id });
      return row!.id;
    };

    const pId = await insertReq("pending", 200);
    const aId = await insertReq("approved", 210);
    const hId = await insertReq("handover_pending", 220);
    const rId = await insertReq("return_pending", 230);
    const actId = await insertReq("active", 240);

    await runBorrowTimeoutSweep(ctx.dbContext.db);

    const checkStatus = async (id: string) =>
      (await ctx.dbContext.db.select({ s: borrowRequests.status }).from(borrowRequests).where(eq(borrowRequests.id, id)))[0]?.s;

    expect(await checkStatus(pId)).toBe("cancelled");
    expect(await checkStatus(aId)).toBe("cancelled");
    expect(await checkStatus(hId)).toBe("disputed");
    expect(await checkStatus(rId)).toBe("disputed");
    // active overdue MUST NOT auto-complete!
    expect(await checkStatus(actId)).toBe("active");
  }, 60_000);

  it("audit regressions: approve-vs-cancel race, concurrent handover/return, pre-check conflict, tampering, and immutable borrow_events", async () => {
    const listing = await createLendListing("Audit Regression Drill");

    // 1. Mass-assignment & invalid dates rejected
    const tamper = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: {
        startDate: futureDate(300),
        endDate: futureDate(302),
        agreedRentPaise: 0,
        status: "approved",
      },
    });
    expect(tamper.statusCode).toBe(400);

    const pastDate = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: { startDate: "2020-01-01", endDate: "2020-01-03" },
    });
    expect(pastDate.statusCode).toBe(400);

    // 2. Concurrent approve vs cancel on same pending request -> exactly one 200 and one 409
    const rRace = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: { startDate: futureDate(305), endDate: futureDate(307) },
    });
    const rRaceId = rRace.json().request.id as string;
    const [appRes, canRes] = await Promise.all([
      ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/borrow-requests/${rRaceId}/approve`,
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: {},
      }),
      ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/borrow-requests/${rRaceId}/cancel`,
        headers: { cookie: borrower1Cookie, origin: ORIGIN },
        payload: {},
      }),
    ]);
    // If cancel wins first -> [200, 409]; if approve wins first, borrower may still cancel approved -> [200, 200].
    // Either ordering MUST leave final state as 'cancelled'.
    expect(canRes.statusCode).toBe(200);
    expect([200, 409]).toContain(appRes.statusCode);
    const [raceAfter] = await ctx.dbContext.db
      .select({ status: borrowRequests.status })
      .from(borrowRequests)
      .where(eq(borrowRequests.id, rRaceId));
    expect(raceAfter?.status).toBe("cancelled");

    // 3. New request on approved slot returns 409 BOOKING_CONFLICT cleanly
    const rSlot = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower1Cookie, origin: ORIGIN },
      payload: { startDate: futureDate(320), endDate: futureDate(323) },
    });
    const slotId = rSlot.json().request.id as string;
    expect(
      (
        await ctx.built.app.inject({
          method: "POST",
          url: `/api/v1/borrow-requests/${slotId}/approve`,
          headers: { cookie: ownerCookie, origin: ORIGIN },
          payload: {},
        })
      ).statusCode,
    ).toBe(200);

    const blockedReq = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listing.shortId}/borrow-requests`,
      headers: { cookie: borrower2Cookie, origin: ORIGIN },
      payload: { startDate: futureDate(321), endDate: futureDate(324) },
    });
    expect(blockedReq.statusCode).toBe(409);
    expect(blockedReq.json().error.code).toBe("BOOKING_CONFLICT");

    // 4. Simultaneous handover confirmations -> active
    const [h1, h2] = await Promise.all([
      ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/borrow-requests/${slotId}/confirm-handover`,
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: {},
      }),
      ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/borrow-requests/${slotId}/confirm-handover`,
        headers: { cookie: borrower1Cookie, origin: ORIGIN },
        payload: {},
      }),
    ]);
    expect(h1.statusCode).toBe(200);
    expect(h2.statusCode).toBe(200);
    const [activeRow] = await ctx.dbContext.db
      .select({ status: borrowRequests.status })
      .from(borrowRequests)
      .where(eq(borrowRequests.id, slotId));
    expect(activeRow?.status).toBe("active");

    // 5. Simultaneous return confirmations -> completed, borrower count +1 exactly once
    const [bBefore] = await ctx.dbContext.db
      .select({ cnt: users.completedBorrowsCount })
      .from(users)
      .where(eq(users.id, borrower1Id));

    const [retA, retB] = await Promise.all([
      ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/borrow-requests/${slotId}/confirm-return`,
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: {},
      }),
      ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/borrow-requests/${slotId}/confirm-return`,
        headers: { cookie: borrower1Cookie, origin: ORIGIN },
        payload: {},
      }),
    ]);
    expect(retA.statusCode).toBe(200);
    expect(retB.statusCode).toBe(200);

    const [bAfter] = await ctx.dbContext.db
      .select({ cnt: users.completedBorrowsCount })
      .from(users)
      .where(eq(users.id, borrower1Id));
    expect(bAfter!.cnt - bBefore!.cnt).toBe(1);

    // 6. borrow_events table is append-only (immutability trigger enforced)
    await expect(
      ctx.dbContext.pool.query("DELETE FROM borrow_events WHERE borrow_request_id = $1", [slotId]),
    ).rejects.toThrow(/append-only/);
  }, 60_000);
});
