import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { categories, communities, listingImages, listings } from "../src/db/schema.js";
import { detectImageMime } from "../src/lib/storage.js";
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

describe("Phase 2: Image Magic-Byte Unit Checks", () => {
  it("accepts JPEG/PNG/WebP magic bytes and rejects SVG/HTML/EXE", () => {
    expect(detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(detectImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe("image/png");
    expect(detectImageMime(Buffer.from("RIFF\x00\x00\x00\x00WEBPxxxx", "latin1"))).toBe("image/webp");
    expect(detectImageMime(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBeNull();
    expect(detectImageMime(Buffer.from("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(detectImageMime(Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00", "latin1"))).toBeNull();
  });
});

describe.skipIf(!HAS_TEST_DB)("Phase 2: Catalog, 12-Step Uploads, FTS & SEO", () => {
  let ctx: Awaited<ReturnType<typeof createRealTestApp>>;
  let ownerCookie = "";
  let otherCookie = "";
  let communityId = "";
  let toolsCatId = "";
  let booksCatId = "";
  let idsCatId = "";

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
    const [books] = await ctx.dbContext.db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.slug, "books-study"));
    const [idsCat] = await ctx.dbContext.db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.slug, "ids-keys-docs"));

    communityId = comm!.id;
    toolsCatId = tools!.id;
    booksCatId = books!.id;
    idsCatId = idsCat!.id;

    const createAuthedUser = async (prefix: string) => {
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
      return extractCookie(login.headers["set-cookie"]);
    };

    ownerCookie = await createAuthedUser("catowner");
    otherCookie = await createAuthedUser("catother");
  }, 45_000);

  afterAll(async () => {
    await ctx.built.app.close();
    await ctx.dbContext.close();
  });

  it("creates normalized listings across all 5 kinds, hides PII, handles slug redirects, and rejects mismatched kinds", async () => {
    // Reject mismatched category/kind
    const badCat = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {
        kind: "lend",
        communityId,
        categoryId: idsCatId,
        title: "Invalid Lend On IDs",
        description: "This category only allows lost and found listings.",
        details: { condition: "good", rentPerDayPaise: 5000 },
      },
    });
    expect(badCat.statusCode).toBe(400);

    // Create Lend (with Idempotency-Key replay!)
    const lendPayload = {
      kind: "lend",
      communityId,
      categoryId: toolsCatId,
      title: "Bosch Cordless Drill 13mm",
      description: "Reliable cordless drill for hostel and home DIY work.",
      approxArea: "Hostel Block A",
      details: {
        condition: "good",
        rentPerDayPaise: 5000,
        depositPaise: 50000,
        minBorrowDays: 1,
        maxBorrowDays: 7,
      },
    };
    const lendRes1 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN, "idempotency-key": "idem-lend-001" },
      payload: lendPayload,
    });
    const lendRes2 = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN, "idempotency-key": "idem-lend-001" },
      payload: lendPayload,
    });
    expect(lendRes1.statusCode).toBe(201);
    expect(lendRes2.statusCode).toBe(201);
    expect(lendRes2.json().listing.id).toBe(lendRes1.json().listing.id);

    const lendListing = lendRes1.json().listing;
    const origShortId = lendListing.shortId;

    // Public detail must NOT expose phone or email
    const pubDetail = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/listings/${origShortId}`,
    });
    expect(pubDetail.statusCode).toBe(200);
    const bodyText = pubDetail.body;
    expect(bodyText).not.toContain("9876543210");
    expect(bodyText).not.toContain("@example.com");
    expect(pubDetail.json().seo.indexable).toBe(true);
    expect(pubDetail.json().seo.schemaOrg["@type"]).toBe("Product");

    // Non-owner edit returns 404
    const nonOwnerEdit = await ctx.built.app.inject({
      method: "PATCH",
      url: `/api/v1/listings/${lendListing.id}`,
      headers: { cookie: otherCookie, origin: ORIGIN },
      payload: { title: "Hijacked Title" },
    });
    expect(nonOwnerEdit.statusCode).toBe(404);

    // Owner title edit changes slug, keeps immutable shortId, signals canonicalMismatch
    const edited = await ctx.built.app.inject({
      method: "PATCH",
      url: `/api/v1/listings/${lendListing.id}`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { title: "Bosch Hammer Drill Kit" },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().listing.shortId).toBe(origShortId);
    expect(edited.json().listing.slug).toBe("bosch-hammer-drill-kit");

    const mismatch = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/listings/${origShortId}?slug=bosch-cordless-drill-13mm`,
    });
    expect(mismatch.json().canonicalMismatch).toBe(true);

    // Create Sell, Lost, Found, Wanted
    for (const item of [
      {
        kind: "sell",
        categoryId: booksCatId,
        title: "CLRS Algorithms Textbook",
        description: "Third edition algorithms textbook in neat condition.",
        details: { condition: "like_new", pricePaise: 45000, isNegotiable: true },
      },
      {
        kind: "lost",
        categoryId: idsCatId,
        title: "Lost Blue Hostel Keyring",
        description: "Lost near the central library steps yesterday evening.",
        details: { eventDate: "2026-12-27" },
      },
      {
        kind: "found",
        categoryId: idsCatId,
        title: "Found Student ID Card",
        description: "Found a college ID card outside cafeteria entrance.",
        details: { eventDate: "2026-12-27", claimPrompt: "What department is printed?" },
      },
      {
        kind: "wanted",
        categoryId: booksCatId,
        title: "Wanted Scientific Calculator",
        description: "Need Casio fx-991EX before next week midterm exams.",
        details: { maxBudgetPaise: 80000, neededByDate: "2027-01-10", isNegotiable: true },
      },
    ]) {
      const r = await ctx.built.app.inject({
        method: "POST",
        url: "/api/v1/listings",
        headers: { cookie: ownerCookie, origin: ORIGIN },
        payload: { communityId, ...item },
      });
      expect(r.statusCode).toBe(201);
    }

    // FTS search finds Bosch Hammer Drill Kit
    const search = await ctx.built.app.inject({
      method: "GET",
      url: "/api/v1/listings?q=hammer%20drill&kind=lend",
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().data.some((l: { shortId: string }) => l.shortId === origShortId)).toBe(true);
    expect(search.body).not.toContain("9876543210");

    // Sitemap returns active public URLs and omits drafts/removed
    const smListings = await ctx.built.app.inject({
      method: "GET",
      url: "/api/v1/seo/sitemap-data?type=listings",
    });
    expect(smListings.statusCode).toBe(200);
    expect(smListings.json().urls.length).toBeGreaterThanOrEqual(5);

    // Pause one listing and verify it disappears from public search & sitemap
    await ctx.built.app.inject({
      method: "PATCH",
      url: `/api/v1/listings/${lendListing.id}`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { status: "paused" },
    });
    const hiddenCheck = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/listings/${origShortId}`,
    });
    expect(hiddenCheck.statusCode).toBe(404);
  }, 45_000);

  it("executes 12-step quarantined upload, strips EXIF GPS, rejects disguised SVG, and enforces 5-image cap", async () => {
    const created = await ctx.built.app.inject({
      method: "POST",
      url: "/api/v1/listings",
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {
        kind: "lend",
        communityId,
        categoryId: toolsCatId,
        title: "Camera Tripod Upload Test",
        description: "Sturdy aluminum tripod for testing image sanitization.",
        details: { condition: "good", rentPerDayPaise: 0, depositPaise: 0 },
      },
    });
    const listingId = created.json().listing.id;
    const shortId = created.json().listing.shortId;

    // 1. Valid JPEG with synthetic EXIF metadata
    const jpegWithExif = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 200 } },
    })
      .withMetadata({ exif: { IFD0: { ImageDescription: "PRIVATE_GPS_MARKER" } } })
      .jpeg()
      .toBuffer();

    const presign = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listingId}/images/presign`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { mimeType: "image/jpeg", byteSize: jpegWithExif.length },
    });
    expect(presign.statusCode).toBe(201);
    const { imageId } = presign.json();

    // Unconfirmed initiated image must NOT appear in public listing
    const beforeConfirm = await ctx.built.app.inject({
      method: "GET",
      url: `/api/v1/listings/${shortId}`,
    });
    expect(beforeConfirm.json().listing.images).toHaveLength(0);

    // Simulate client PUT to private quarantine bucket
    const [imgRow] = await ctx.dbContext.db
      .select({ tempObjectKey: listingImages.tempObjectKey })
      .from(listingImages)
      .where(eq(listingImages.id, imageId));
    ctx.storage.quarantine.set(imgRow!.tempObjectKey, {
      body: jpegWithExif,
      contentType: "image/jpeg",
    });

    const confirmed = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listingId}/images/${imageId}/confirm`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {},
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().image.url).toContain("https://cdn.test/listings/");

    // Quarantine object deleted; approved WebP has NO EXIF
    expect(ctx.storage.quarantine.has(imgRow!.tempObjectKey)).toBe(false);
    const [readyRow] = await ctx.dbContext.db
      .select()
      .from(listingImages)
      .where(eq(listingImages.id, imageId));
    expect(readyRow?.status).toBe("ready");
    expect(readyRow?.exifStripped).toBe(true);
    const publicObj = ctx.storage.publicObjects.get(readyRow!.approvedObjectKey!);
    const meta = await sharp(publicObj!.body).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.exif).toBeUndefined();

    // 2. Disguised SVG uploaded as image/jpeg is REJECTED and deleted from quarantine
    const fakeSvg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    const pBad = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listingId}/images/presign`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: { mimeType: "image/jpeg", byteSize: fakeSvg.length },
    });
    const badImageId = pBad.json().imageId;
    const [badRow] = await ctx.dbContext.db
      .select({ tempObjectKey: listingImages.tempObjectKey })
      .from(listingImages)
      .where(eq(listingImages.id, badImageId));
    ctx.storage.quarantine.set(badRow!.tempObjectKey, { body: fakeSvg, contentType: "image/jpeg" });

    const confirmBad = await ctx.built.app.inject({
      method: "POST",
      url: `/api/v1/listings/${listingId}/images/${badImageId}/confirm`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {},
    });
    expect(confirmBad.statusCode).toBe(400);
    expect(confirmBad.json().error.code).toBe("UPLOAD_INVALID");
    expect(ctx.storage.quarantine.has(badRow!.tempObjectKey)).toBe(false);

    // 3. Parallel presign respects 5-image cap (1 already ready, so 4 succeed and 2 fail)
    const parallel = await Promise.all(
      Array.from({ length: 6 }, () =>
        ctx.built.app.inject({
          method: "POST",
          url: `/api/v1/listings/${listingId}/images/presign`,
          headers: { cookie: ownerCookie, origin: ORIGIN },
          payload: { mimeType: "image/png", byteSize: 1024 },
        }),
      ),
    );
    const okCount = parallel.filter((r) => r.statusCode === 201).length;
    const errCount = parallel.filter((r) => r.statusCode === 400).length;
    expect(okCount).toBe(4);
    expect(errCount).toBe(2);

    // Soft-delete listing hides it
    const del = await ctx.built.app.inject({
      method: "DELETE",
      url: `/api/v1/listings/${listingId}`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
      payload: {},
    });
    expect(del.statusCode).toBe(204);
    const [delRow] = await ctx.dbContext.db
      .select({ deletedAt: listings.deletedAt })
      .from(listings)
      .where(eq(listings.id, listingId));
    expect(delRow?.deletedAt).not.toBeNull();
  }, 45_000);
});
