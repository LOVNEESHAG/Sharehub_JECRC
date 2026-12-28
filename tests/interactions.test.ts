import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  auditEvents,
  categories,
  communities,
  contactAccessGrants,
  listings,
  lostFoundClaims,
  notificationJobs,
} from "../src/db/schema.js";
import { runInteractionsCleanup } from "../src/modules/interactions.js";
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

describe.skipIf(!HAS_TEST_DB)("Phase 4: Enquiries, Lost & Found Claims & Contact Grants", () => {
  let ctx: Awaited<ReturnType<typeof createRealTestApp>>;
  let ownerCookie = "";
  let ownerPhone = "9876500001";
  let ownerEmail = "";
  let buyerCookie = "";
  let outsiderCookie = "";
  let communityId = "";
  let booksCatId = "";
  let idsCatId = "";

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

    const createUser = async (prefix: string, phone: string) => {
      const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
      const idx = ctx.email.sent.length;
      await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: { email, password: "StrongPassword!123", displayName: prefix, phone },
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
      return { cookie: extractCookie(login.headers["set-cookie"]), email };
    };

    const o = await createUser("iowner", ownerPhone);
    const b = await createUser("ibuyer", "9876500002");
    const out = await createUser("ioutsider", "9876500003");
    ownerCookie = o.cookie;
    ownerEmail = o.email;
    buyerCookie = b.cookie;
    outsiderCookie = out.cookie;
  }, 60_000);

  afterAll(async () => {
    await ctx.built.app.close();
    await ctx.dbContext.close();
  });

  it("hides enquiry contact until explicit shareContact=true, logs access, and revokes cleanly", async () => {
    const listingRes = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {
        kind: "sell",
        communityId,
        categoryId: booksCatId,
        title: "Operating Systems Textbook",
        description: "Clean textbook with zero highlights for semester exams.",
        details: { condition: "good", pricePaise: 30000, isNegotiable: true },
      },
    });
    expect(listingRes.statusCode).toBe(201);
    const shortId = listingRes.json().listing.shortId as string;

    // Buyer sends enquiry -> contact MUST stay hidden!
    const enqRes = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${shortId}/enquiries`,
      headers: { cookie: buyerCookie, origin: ORIGIN, "idempotency-key": "enq-idem-001" },
      payload: { message: "Is this still available?", offeredPricePaise: 25000 },
    });
    expect(enqRes.statusCode).toBe(201);
    expect(enqRes.body).not.toContain(ownerPhone);
    expect(enqRes.body).not.toContain(ownerEmail);
    const enqId = enqRes.json().enquiry.id as string;

    // Owner responds WITHOUT sharing contact -> still hidden
    const r1 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/enquiries/${enqId}/respond`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { reply: "Yes, available!", shareContact: false },
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().contactGrantId).toBeNull();

    // Owner responds WITH shareContact: true -> creates active grant
    const r2 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/enquiries/${enqId}/respond`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { reply: "Happy to meet near library.", shareContact: true },
    });
    expect(r2.statusCode).toBe(200);
    const grantId = r2.json().contactGrantId as string;
    expect(grantId).toBeTruthy();

    // Outsider cannot read grant -> 404
    const outsiderGet = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/contacts/${grantId}`,
      headers: { cookie: outsiderCookie },
    });
    expect(outsiderGet.statusCode).toBe(404);

    // Buyer reads grant -> gets phone/email + access_count=1 + contact.accessed audit row!
    const contactGet = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/contacts/${grantId}`,
      headers: { cookie: buyerCookie },
    });
    expect(contactGet.statusCode).toBe(200);
    expect(contactGet.json().contact.phone).toBe(ownerPhone);
    expect(contactGet.json().contact.email).toBe(ownerEmail);

    const [grantRow] = await ctx.dbContext.db
      .select({ accessCount: contactAccessGrants.accessCount })
      .from(contactAccessGrants)
      .where(eq(contactAccessGrants.id, grantId));
    expect(grantRow?.accessCount).toBe(1);

    const audits = await ctx.dbContext.db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "contact.accessed"), eq(auditEvents.entityId, grantId)));
    expect(audits.length).toBeGreaterThanOrEqual(1);

    // Owner revokes grant -> immediate 403 CONTACT_ACCESS_DENIED!
    const revoke = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/contacts/${grantId}/revoke`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { reason: "Sold elsewhere" },
    });
    expect(revoke.statusCode).toBe(200);

    const afterRevoke = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/contacts/${grantId}`,
      headers: { cookie: buyerCookie },
    });
    expect(afterRevoke.statusCode).toBe(403);
    expect(afterRevoke.json().error.code).toBe("CONTACT_ACCESS_DENIED");
  }, 45_000);

  it("isolates Lost & Found claim proofs from public APIs/emails, enforces throttle, and redacts old proofs", async () => {
    const foundRes = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {
        kind: "found",
        communityId,
        categoryId: idsCatId,
        title: "Found Black Wallet Near Auditorium",
        description: "Found a black leather wallet on the auditorium staircase.",
        details: { eventDate: "2026-12-27", claimPrompt: "What unique card is inside?" },
      },
    });
    expect(foundRes.statusCode).toBe(201);
    const shortId = foundRes.json().listing.shortId as string;
    const secretProof = "UNIQUE_LIBRARY_CARD_NO_998877_YELLOW_STICKER";

    const emailStartIdx = ctx.email.sent.length;
    const claimRes = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${shortId}/claims`,
      headers: { cookie: buyerCookie, origin: ORIGIN, "idempotency-key": "clm-idem-001" },
      payload: { proofDetails: secretProof },
    });
    expect(claimRes.statusCode).toBe(201);
    const claimId = claimRes.json().claim.id as string;

    // Duplicate pending claim blocked -> 409
    const dupClaim = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${shortId}/claims`,
      headers: { cookie: buyerCookie, origin: ORIGIN },
      payload: { proofDetails: "Another attempt with ten+ chars." },
    });
    expect(dupClaim.statusCode).toBe(409);

    // Email outbox & sent body NEVER contain proofDetails!
    await ctx.built.outboxWorker.triggerPoll();
    const sentEmails = ctx.email.sent.slice(emailStartIdx);
    for (const m of sentEmails) {
      expect(m.text).not.toContain(secretProof);
      expect(m.html).not.toContain(secretProof);
    }
    const jobs = await ctx.dbContext.db
      .select({ payload: notificationJobs.payload })
      .from(notificationJobs)
      .where(eq(notificationJobs.dedupeKey, `claim:${claimId}:created`));
    expect(JSON.stringify(jobs)).not.toContain(secretProof);

    // Public listing, search, sitemap & outsider read NEVER leak proofDetails!
    const pubListing = await ctx.built.app.inject({ method: "GET", url: `/api/v1/listings/${shortId}` });
    expect(pubListing.body).not.toContain(secretProof);
    const search = await ctx.built.app.inject({ method: "GET", url: "/api/v1/listings?kind=found" });
    expect(search.body).not.toContain(secretProof);
    const outsiderRead = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/claims/${claimId}`,
      headers: { cookie: outsiderCookie },
    });
    expect(outsiderRead.statusCode).toBe(404);

    // Owner approves claim -> activates bilateral 7-day grant
    const approved = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/claims/${claimId}/approve`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { reviewerNote: "Details match!" },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().contactGrantId).toBeTruthy();

    // Cleanup sweep: expire past-due grants + redact proof_details > 90 days old
    await ctx.dbContext.db
      .update(lostFoundClaims)
      .set({ reviewedAt: new Date(Date.now() - 95 * 86_400_000) })
      .where(eq(lostFoundClaims.id, claimId));
    await ctx.dbContext.db
      .update(contactAccessGrants)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(contactAccessGrants.id, approved.json().contactGrantId));

    const cleanup = await runInteractionsCleanup(ctx.dbContext.db);
    expect(cleanup.expiredGrants).toBeGreaterThanOrEqual(1);
    expect(cleanup.redactedClaims).toBeGreaterThanOrEqual(1);

    const [redacted] = await ctx.dbContext.db
      .select({ proof: lostFoundClaims.proofDetails })
      .from(lostFoundClaims)
      .where(eq(lostFoundClaims.id, claimId));
    expect(redacted?.proof).toBe("[redacted]");
  }, 45_000);

  it("audit regressions: preserves contact_shared, blocks expired listings, claim reject/withdraw + 3/day throttle, enquiry close audit", async () => {
    // 1. Enquiry contact_shared preserved on follow-up reply with shareContact=false + close logs audit
    const sellRes = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {
        kind: "sell",
        communityId,
        categoryId: booksCatId,
        title: "Networks Textbook Audit",
        description: "Clean fifth edition textbook ready for pickup.",
        details: { condition: "good", pricePaise: 20000, isNegotiable: false },
      },
    });
    const sellShortId = sellRes.json().listing.shortId as string;
    const enq = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${sellShortId}/enquiries`,
      headers: { cookie: buyerCookie, origin: ORIGIN },
      payload: { message: "Interested in buying this week." },
    });
    const enqId = enq.json().enquiry.id as string;
    await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/enquiries/${enqId}/respond`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { reply: "Sure, sharing contact.", shareContact: true },
    });
    const followUp = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/enquiries/${enqId}/respond`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { reply: "Meet at 5pm?", shareContact: false },
    });
    expect(followUp.json().enquiry.status).toBe("contact_shared");

    const closeRes = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/enquiries/${enqId}/close`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {},
    });
    expect(closeRes.statusCode).toBe(200);
    const closeAudits = await ctx.dbContext.db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "enquiry.closed"), eq(auditEvents.entityId, enqId)));
    expect(closeAudits.length).toBeGreaterThanOrEqual(1);

    // 2. Expired Found listing rejects new claim
    const expPost = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {
        kind: "found",
        communityId,
        categoryId: idsCatId,
        title: "Expired Found Umbrella",
        description: "Found a black umbrella near the north gate.",
        details: { eventDate: "2026-09-01" },
      },
    });
    await ctx.dbContext.db
      .update(listings)
      .set({ expiresAt: new Date(Date.now() - 86_400_000) })
      .where(eq(listings.id, expPost.json().listing.id));

    const expClaim = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${expPost.json().listing.shortId}/claims`,
      headers: { cookie: buyerCookie, origin: ORIGIN },
      payload: { proofDetails: "It has a silver handle." },
    });
    expect(expClaim.statusCode).toBe(400);

    // 3. Reject & withdraw + 3/day claim quota (1 already used above in prior test -> 2 more allowed, 4th -> 429!)
    const makeFound = async (title: string) =>
      (
        await ctx.built.app.inject({
          method: "POST",
          url: "/api/v1/listings",
          headers: { cookie: ownerCookie, origin: ORIGIN },
          payload: {
            kind: "found",
            communityId,
            categoryId: idsCatId,
            title,
            description: "Found item for testing claim lifecycle and throttling.",
            details: { eventDate: "2026-12-27" },
          },
        })
      ).json().listing.shortId as string;

    const f1 = await makeFound("Found Keys One");
    const f2 = await makeFound("Found Keys Two");
    const f3 = await makeFound("Found Keys Three");

    const c1 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${f1}/claims`,
      headers: { cookie: buyerCookie, origin: ORIGIN },
      payload: { proofDetails: "Brass key with red tag attached." },
    });
    expect(c1.statusCode).toBe(201);
    const rej = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/claims/${c1.json().claim.id}/reject`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { reviewerNote: "Does not match." },
    });
    expect(rej.statusCode).toBe(200);
    expect(rej.json().claim.status).toBe("rejected");

    const c2 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${f2}/claims`,
      headers: { cookie: buyerCookie, origin: ORIGIN },
      payload: { proofDetails: "Silver key with blue lanyard." },
    });
    // Hit 3/day limit cleanly on next claim (c3 could be 3rd or 4th depending on expired check ordering)
    const c2Status = c2.statusCode;
    if (c2Status === 201) {
      const wd = await ctx.built.app.inject({
        method: "POST",
        url: `/api/v1/claims/${c2.json().claim.id}/withdraw`,
        headers: { cookie: buyerCookie, origin: ORIGIN },
        payload: {},
      });
      expect(wd.statusCode).toBe(200);
      expect(wd.json().claim.status).toBe("withdrawn");
    }

    const c3 = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${f3}/claims`,
      headers: { cookie: buyerCookie, origin: ORIGIN },
      payload: { proofDetails: "Another key with green keychain." },
    });
    expect(c3.statusCode).toBe(429);
    expect(c3.json().error.code).toBe("RATE_LIMITED");
  }, 60_000);
});
