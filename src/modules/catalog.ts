import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/index.js";
import {
  auditEvents,
  borrowRequests,
  categories,
  communities,
  lendDetails,
  listingImages,
  listings,
  lostFoundDetails,
  sellDetails,
  users,
  wantedDetails,
} from "../db/schema.js";
import { createAuthGuards, resolveAuthUser, ROLE_RANK, type UserRole } from "../lib/authz.js";
import { AppError } from "../lib/errors.js";
import { runIdempotent } from "../lib/idempotency.js";
import { consumeSecurityCounter } from "../lib/rateLimit.js";
import { generateShortId, hashIp } from "../lib/security.js";
import {
  ALLOWED_IMAGE_MIMES,
  MAX_UPLOAD_BYTES,
  PRESIGN_TTL_SECONDS,
  sanitizeAndReencodeImage,
  type StorageAdapter,
} from "../lib/storage.js";
import {
  isoDateSchema,
  moneyPaiseSchema,
  paginationQuerySchema,
  shortIdSchema,
  slugify,
  uuidSchema,
} from "../lib/validation.js";

const MAX_IMAGES_PER_LISTING = 5;
const NINETY_DAYS_MS = 90 * 86_400_000;
const DAY_MS = 86_400_000;

const listingKindSchema = z.enum(["lend", "sell", "lost", "found", "wanted"]);
const itemConditionSchema = z.enum(["new", "like_new", "good", "fair", "poor"]);
const editableStatusSchema = z.enum(["draft", "active", "paused", "completed"]);

const lendDetailsBase = z
  .object({
    condition: itemConditionSchema,
    rentPerDayPaise: moneyPaiseSchema,
    depositPaise: moneyPaiseSchema.default(0n),
    minBorrowDays: z.number().int().min(1).max(90).default(1),
    maxBorrowDays: z.number().int().min(1).max(365).default(30),
    availabilityNotes: z.string().trim().max(300).optional(),
  })
  .strict();

const lendDetailsInput = lendDetailsBase.refine(
  (d) => d.maxBorrowDays >= d.minBorrowDays,
  {
    message: "maxBorrowDays must be greater than or equal to minBorrowDays.",
    path: ["maxBorrowDays"],
  },
);

const sellDetailsInput = z
  .object({
    condition: itemConditionSchema,
    pricePaise: moneyPaiseSchema,
    isNegotiable: z.boolean().default(false),
  })
  .strict();

const lostFoundDetailsInput = z
  .object({
    eventDate: isoDateSchema,
    claimPrompt: z.string().trim().max(240).optional(),
  })
  .strict();

const wantedDetailsInput = z
  .object({
    maxBudgetPaise: moneyPaiseSchema.nullable().optional(),
    neededByDate: isoDateSchema.nullable().optional(),
    isNegotiable: z.boolean().default(false),
  })
  .strict();

const createListingSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("lend"),
      communityId: uuidSchema,
      categoryId: uuidSchema,
      title: z.string().trim().min(3).max(120),
      description: z.string().trim().min(10).max(4000),
      approxArea: z.string().trim().max(80).optional(),
      details: lendDetailsInput,
    })
    .strict(),
  z
    .object({
      kind: z.literal("sell"),
      communityId: uuidSchema,
      categoryId: uuidSchema,
      title: z.string().trim().min(3).max(120),
      description: z.string().trim().min(10).max(4000),
      approxArea: z.string().trim().max(80).optional(),
      details: sellDetailsInput,
    })
    .strict(),
  z
    .object({
      kind: z.literal("lost"),
      communityId: uuidSchema,
      categoryId: uuidSchema,
      title: z.string().trim().min(3).max(120),
      description: z.string().trim().min(10).max(4000),
      approxArea: z.string().trim().max(80).optional(),
      details: lostFoundDetailsInput,
    })
    .strict(),
  z
    .object({
      kind: z.literal("found"),
      communityId: uuidSchema,
      categoryId: uuidSchema,
      title: z.string().trim().min(3).max(120),
      description: z.string().trim().min(10).max(4000),
      approxArea: z.string().trim().max(80).optional(),
      details: lostFoundDetailsInput,
    })
    .strict(),
  z
    .object({
      kind: z.literal("wanted"),
      communityId: uuidSchema,
      categoryId: uuidSchema,
      title: z.string().trim().min(3).max(120),
      description: z.string().trim().min(10).max(4000),
      approxArea: z.string().trim().max(80).optional(),
      details: wantedDetailsInput,
    })
    .strict(),
]);

const patchListingSchema = z
  .object({
    communityId: uuidSchema.optional(),
    categoryId: uuidSchema.optional(),
    title: z.string().trim().min(3).max(120).optional(),
    description: z.string().trim().min(10).max(4000).optional(),
    approxArea: z.string().trim().max(80).nullable().optional(),
    status: editableStatusSchema.optional(),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const listQuerySchema = paginationQuerySchema.extend({
  kind: listingKindSchema.optional(),
  community: z.string().trim().max(80).optional(),
  category: z.string().trim().max(60).optional(),
  q: z.string().trim().max(100).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  condition: itemConditionSchema.optional(),
  freeOnly: z.enum(["true", "false"]).optional(),
  sort: z.enum(["newest", "price_asc", "price_desc"]).default("newest"),
});

const presignBodySchema = z
  .object({
    mimeType: z.enum(ALLOWED_IMAGE_MIMES),
    byteSize: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
  })
  .strict();

const sitemapQuerySchema = z.object({
  type: z.enum(["listings", "communities", "categories", "combos"]),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

interface CursorPayload {
  id: string;
  ts?: string;
  price?: number | null;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: string | undefined): CursorPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as CursorPayload;
    if (!parsed || typeof parsed.id !== "string" || !uuidSchema.safeParse(parsed.id).success) {
      throw new Error("bad id");
    }
    return parsed;
  } catch {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid pagination cursor.");
  }
}

export function buildCanonicalPath(kind: string, communitySlug: string, slug: string, shortId: string): string {
  const prefix =
    kind === "lend"
      ? "borrow"
      : kind === "sell"
        ? "buy-sell"
        : kind === "lost" || kind === "found"
          ? "lost-found"
          : "wanted";
  return `/${prefix}/${communitySlug}/${slug}-${shortId}`;
}

function toBigIntNumber(val: bigint | string | number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  return Number(val);
}

export interface CatalogModuleDeps {
  db: Database;
  config: AppConfig;
  storage: StorageAdapter;
}

export function registerCatalogRoutes(app: FastifyInstance, deps: CatalogModuleDeps): void {
  const { db, config, storage } = deps;
  const { requireAuth } = createAuthGuards(db, config);

  async function fetchPublicListingByIdOrShortId(
    whereClause: ReturnType<typeof sql>,
    viewer?: { id: string; role: string },
  ) {
    const rows = await db.execute<{
      id: string;
      short_id: string;
      slug: string;
      owner_id: string;
      community_id: string;
      community_slug: string;
      community_name: string;
      community_city: string;
      category_id: string;
      category_slug: string;
      category_name: string;
      kind: string;
      status: string;
      title: string;
      description: string;
      approx_area: string | null;
      published_at: Date | null;
      expires_at: Date | null;
      created_at: Date;
      updated_at: Date;
      deleted_at: Date | null;
      owner_display_name: string;
      owner_member_since: Date;
      owner_completed_borrows: number;
      lend_condition: string | null;
      rent_per_day_paise: string | null;
      deposit_paise: string | null;
      min_borrow_days: number | null;
      max_borrow_days: number | null;
      availability_notes: string | null;
      sell_condition: string | null;
      price_paise: string | null;
      sell_negotiable: boolean | null;
      event_date: string | null;
      claim_prompt: string | null;
      max_budget_paise: string | null;
      needed_by_date: string | null;
      wanted_negotiable: boolean | null;
    }>(sql`
      SELECT
        l.id, l.short_id, l.slug, l.owner_id,
        c.id AS community_id, c.slug AS community_slug, c.name AS community_name, c.city AS community_city,
        cat.id AS category_id, cat.slug AS category_slug, cat.name AS category_name,
        l.kind, l.status, l.title, l.description, l.approx_area,
        l.published_at, l.expires_at, l.created_at, l.updated_at, l.deleted_at,
        u.display_name AS owner_display_name,
        u.created_at AS owner_member_since,
        u.completed_borrows_count AS owner_completed_borrows,
        ld.condition AS lend_condition, ld.rent_per_day_paise, ld.deposit_paise,
        ld.min_borrow_days, ld.max_borrow_days, ld.availability_notes,
        sd.condition AS sell_condition, sd.price_paise, sd.is_negotiable AS sell_negotiable,
        lf.event_date, lf.claim_prompt,
        wd.max_budget_paise, wd.needed_by_date, wd.is_negotiable AS wanted_negotiable
      FROM listings l
      JOIN communities c ON c.id = l.community_id
      JOIN categories cat ON cat.id = l.category_id
      JOIN users u ON u.id = l.owner_id
      LEFT JOIN lend_details ld ON ld.listing_id = l.id
      LEFT JOIN sell_details sd ON sd.listing_id = l.id
      LEFT JOIN lost_found_details lf ON lf.listing_id = l.id
      LEFT JOIN wanted_details wd ON wd.listing_id = l.id
      WHERE ${whereClause}
      LIMIT 1
    `);

    const row = rows.rows[0];
    if (!row) return null;

    const isOwner = viewer?.id === row.owner_id;
    const isMod = viewer ? (ROLE_RANK[viewer.role as UserRole] ?? 0) >= ROLE_RANK.moderator : false;
    const isExpired = row.expires_at !== null && new Date(row.expires_at) <= new Date();
    const isPubliclyVisible = row.status === "active" && row.deleted_at === null && !isExpired;

    if (!isPubliclyVisible && !isOwner && !isMod) {
      return null;
    }

    const imgRows = await db
      .select({
        id: listingImages.id,
        approvedObjectKey: listingImages.approvedObjectKey,
        width: listingImages.width,
        height: listingImages.height,
        sortOrder: listingImages.sortOrder,
      })
      .from(listingImages)
      .where(and(eq(listingImages.listingId, row.id), eq(listingImages.status, "ready")))
      .orderBy(asc(listingImages.sortOrder), asc(listingImages.createdAt));

    const images = imgRows
      .filter((img) => Boolean(img.approvedObjectKey))
      .map((img) => ({
        id: img.id,
        url: storage.getPublicUrl(img.approvedObjectKey!),
        width: img.width,
        height: img.height,
        sortOrder: img.sortOrder,
      }));

    let details: Record<string, unknown> = {};
    if (row.kind === "lend") {
      details = {
        condition: row.lend_condition,
        rentPerDayPaise: toBigIntNumber(row.rent_per_day_paise),
        depositPaise: toBigIntNumber(row.deposit_paise),
        minBorrowDays: row.min_borrow_days,
        maxBorrowDays: row.max_borrow_days,
        availabilityNotes: row.availability_notes,
      };
    } else if (row.kind === "sell") {
      details = {
        condition: row.sell_condition,
        pricePaise: toBigIntNumber(row.price_paise),
        isNegotiable: row.sell_negotiable,
      };
    } else if (row.kind === "lost" || row.kind === "found") {
      details = {
        eventDate: row.event_date,
        claimPrompt: row.claim_prompt,
      };
    } else if (row.kind === "wanted") {
      details = {
        maxBudgetPaise: toBigIntNumber(row.max_budget_paise),
        neededByDate: row.needed_by_date,
        isNegotiable: row.wanted_negotiable,
      };
    }

    const canonicalPath = buildCanonicalPath(row.kind, row.community_slug, row.slug, row.short_id);
    const metaDesc = row.description.replace(/\s+/g, " ").slice(0, 155);
    const ogImageUrl = images[0]?.url ?? null;

    // Strictly allow-listed public DTO (zero email, phone, address, or private proofs).
    const listing = {
      id: row.id,
      shortId: row.short_id,
      slug: row.slug,
      kind: row.kind,
      status: row.status,
      title: row.title,
      description: row.description,
      approxArea: row.approx_area,
      community: {
        id: row.community_id,
        slug: row.community_slug,
        name: row.community_name,
        city: row.community_city,
      },
      category: {
        id: row.category_id,
        slug: row.category_slug,
        name: row.category_name,
      },
      owner: {
        id: row.owner_id,
        displayName: row.owner_display_name,
        memberSince: row.owner_member_since,
        completedBorrowsCount: row.owner_completed_borrows,
      },
      details,
      images,
      publishedAt: row.published_at,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

    const seo = {
      canonicalPath,
      title: `${row.title} | ${row.community_name} | ShareHub`,
      description: metaDesc,
      ogImageUrl,
      indexable: isPubliclyVisible,
      robots: isPubliclyVisible ? "index, follow" : "noindex, nofollow",
      schemaOrg:
        row.kind === "lend" || row.kind === "sell"
          ? {
              "@context": "https://schema.org",
              "@type": "Product",
              name: row.title,
              description: metaDesc,
              ...(ogImageUrl ? { image: ogImageUrl } : {}),
              offers: {
                "@type": "Offer",
                priceCurrency: "INR",
                price:
                  row.kind === "lend"
                    ? ((toBigIntNumber(row.rent_per_day_paise) ?? 0) / 100).toFixed(2)
                    : ((toBigIntNumber(row.price_paise) ?? 0) / 100).toFixed(2),
                availability: isPubliclyVisible
                  ? "https://schema.org/InStock"
                  : "https://schema.org/OutOfStock",
              },
            }
          : null,
    };

    return { listing, seo };
  }

  // GET /api/v1/communities
  app.get("/api/v1/communities", async (request, reply) => {
    const q = z
      .object({
        city: z.string().trim().max(60).optional(),
        q: z.string().trim().max(60).optional(),
      })
      .parse(request.query);

    const conditions = [sql`c.is_active = true`];
    if (q.city) conditions.push(sql`lower(c.city) = ${q.city.toLowerCase()}`);
    if (q.q) conditions.push(sql`c.name ILIKE ${`%${q.q}%`}`);

    const rows = await db.execute<{
      id: string;
      slug: string;
      name: string;
      city: string;
      state: string;
      active_listing_count: string;
    }>(sql`
      SELECT
        c.id, c.slug, c.name, c.city, c.state,
        COUNT(l.id) FILTER (WHERE l.status = 'active' AND l.deleted_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now())) AS active_listing_count
      FROM communities c
      LEFT JOIN listings l ON l.community_id = c.id
      WHERE ${sql.join(conditions, sql` AND `)}
      GROUP BY c.id
      ORDER BY c.city ASC, c.name ASC
    `);

    reply.header("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    return {
      data: rows.rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        city: r.city,
        state: r.state,
        activeListingCount: Number(r.active_listing_count),
      })),
    };
  });

  // GET /api/v1/categories
  app.get("/api/v1/categories", async (request, reply) => {
    const q = z.object({ kind: listingKindSchema.optional() }).parse(request.query);
    const whereSql = q.kind
      ? sql`is_active = true AND ${q.kind}::listing_kind = ANY(allowed_kinds)`
      : sql`is_active = true`;

    const rows = await db.execute<{
      id: string;
      slug: string;
      name: string;
      allowed_kinds: string[];
      sort_order: number;
    }>(sql`
      SELECT id, slug, name, allowed_kinds, sort_order
      FROM categories
      WHERE ${whereSql}
      ORDER BY sort_order ASC, name ASC
    `);

    reply.header("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    return {
      data: rows.rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        allowedKinds: r.allowed_kinds,
        sortOrder: r.sort_order,
      })),
    };
  });

  // GET /api/v1/listings
  app.get("/api/v1/listings", async (request, reply) => {
    const q = listQuerySchema.parse(request.query);

    if (q.q && q.q.length > 0) {
      await consumeSecurityCounter(db, {
        scope: "search",
        rawKey: `search:${request.ip}`,
        salt: config.IP_HASH_SALT,
        windowSeconds: 60,
        maxCount: 30,
      });
    }

    const cursor = decodeCursor(q.cursor);
    const whereParts = [
      sql`l.status = 'active'`,
      sql`l.deleted_at IS NULL`,
      sql`(l.expires_at IS NULL OR l.expires_at > now())`,
    ];

    if (q.kind) whereParts.push(sql`l.kind = ${q.kind}::listing_kind`);
    if (q.community) whereParts.push(sql`c.slug = ${q.community}`);
    if (q.category) whereParts.push(sql`cat.slug = ${q.category}`);
    if (q.q && q.q.length > 0) {
      whereParts.push(sql`l.search_vector @@ websearch_to_tsquery('english', ${q.q})`);
    }
    if (q.condition) {
      whereParts.push(
        sql`COALESCE(ld.condition, sd.condition) = ${q.condition}::item_condition`,
      );
    }
    if (q.freeOnly === "true") {
      whereParts.push(
        sql`(ld.rent_per_day_paise = 0 OR sd.price_paise = 0)`,
      );
    }
    if (q.minPrice !== undefined) {
      whereParts.push(
        sql`COALESCE(ld.rent_per_day_paise, sd.price_paise, wd.max_budget_paise) >= ${q.minPrice}`,
      );
    }
    if (q.maxPrice !== undefined) {
      whereParts.push(
        sql`COALESCE(ld.rent_per_day_paise, sd.price_paise, wd.max_budget_paise) <= ${q.maxPrice}`,
      );
    }

    const effectivePriceExpr = sql`COALESCE(ld.rent_per_day_paise, sd.price_paise, wd.max_budget_paise)`;
    let orderBySql = sql`l.created_at DESC, l.id DESC`;

    if (q.sort === "price_asc") {
      orderBySql = sql`${effectivePriceExpr} ASC NULLS LAST, l.id ASC`;
      if (cursor) {
        if (cursor.price !== undefined && cursor.price !== null) {
          whereParts.push(
            sql`(${effectivePriceExpr} > ${cursor.price} OR (${effectivePriceExpr} = ${cursor.price} AND l.id > ${cursor.id}::uuid) OR ${effectivePriceExpr} IS NULL)`,
          );
        } else {
          whereParts.push(sql`(${effectivePriceExpr} IS NULL AND l.id > ${cursor.id}::uuid)`);
        }
      }
    } else if (q.sort === "price_desc") {
      orderBySql = sql`${effectivePriceExpr} DESC NULLS LAST, l.id DESC`;
      if (cursor) {
        if (cursor.price !== undefined && cursor.price !== null) {
          whereParts.push(
            sql`(${effectivePriceExpr} < ${cursor.price} OR (${effectivePriceExpr} = ${cursor.price} AND l.id < ${cursor.id}::uuid) OR ${effectivePriceExpr} IS NULL)`,
          );
        } else {
          whereParts.push(sql`(${effectivePriceExpr} IS NULL AND l.id < ${cursor.id}::uuid)`);
        }
      }
    } else if (cursor?.ts) {
      whereParts.push(
        sql`(l.created_at < ${cursor.ts}::timestamptz OR (l.created_at = ${cursor.ts}::timestamptz AND l.id < ${cursor.id}::uuid))`,
      );
    }

    const fetchLimit = q.limit + 1;
    const rows = await db.execute<{
      id: string;
      short_id: string;
      slug: string;
      kind: string;
      title: string;
      approx_area: string | null;
      community_slug: string;
      community_name: string;
      category_slug: string;
      category_name: string;
      effective_price: string | null;
      condition: string | null;
      thumbnail_key: string | null;
      created_at: Date;
    }>(sql`
      SELECT
        l.id, l.short_id, l.slug, l.kind, l.title, l.approx_area,
        c.slug AS community_slug, c.name AS community_name,
        cat.slug AS category_slug, cat.name AS category_name,
        ${effectivePriceExpr} AS effective_price,
        COALESCE(ld.condition, sd.condition) AS condition,
        (
          SELECT li.approved_object_key
          FROM listing_images li
          WHERE li.listing_id = l.id AND li.status = 'ready'
          ORDER BY li.sort_order ASC, li.created_at ASC
          LIMIT 1
        ) AS thumbnail_key,
        l.created_at
      FROM listings l
      JOIN communities c ON c.id = l.community_id
      JOIN categories cat ON cat.id = l.category_id
      LEFT JOIN lend_details ld ON ld.listing_id = l.id
      LEFT JOIN sell_details sd ON sd.listing_id = l.id
      LEFT JOIN wanted_details wd ON wd.listing_id = l.id
      WHERE ${sql.join(whereParts, sql` AND `)}
      ORDER BY ${orderBySql}
      LIMIT ${fetchLimit}
    `);

    const hasMore = rows.rows.length > q.limit;
    const pageRows = hasMore ? rows.rows.slice(0, q.limit) : rows.rows;
    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor({
            id: last.id,
            ts: new Date(last.created_at).toISOString(),
            price: toBigIntNumber(last.effective_price),
          })
        : null;

    reply.header("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    return {
      data: pageRows.map((r) => ({
        id: r.id,
        shortId: r.short_id,
        slug: r.slug,
        canonicalPath: buildCanonicalPath(r.kind, r.community_slug, r.slug, r.short_id),
        kind: r.kind,
        title: r.title,
        approxArea: r.approx_area,
        community: { slug: r.community_slug, name: r.community_name },
        category: { slug: r.category_slug, name: r.category_name },
        pricePaise: toBigIntNumber(r.effective_price),
        condition: r.condition,
        thumbnailUrl: r.thumbnail_key ? storage.getPublicUrl(r.thumbnail_key) : null,
        createdAt: r.created_at,
      })),
      nextCursor,
    };
  });

  // GET /api/v1/listings/:shortId
  app.get("/api/v1/listings/:shortId", async (request, reply) => {
    const params = z.object({ shortId: shortIdSchema }).parse(request.params);
    const query = z.object({ slug: z.string().max(120).optional() }).parse(request.query);
    const viewer = await resolveAuthUser(request, db, config.SESSION_COOKIE_NAME);

    const result = await fetchPublicListingByIdOrShortId(
      sql`l.short_id = ${params.shortId}`,
      viewer ? { id: viewer.id, role: viewer.role } : undefined,
    );
    if (!result) {
      throw new AppError(404, "NOT_FOUND", "Listing not found.");
    }

    if (!viewer && result.seo.indexable) {
      reply.header("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    } else {
      reply.header("Cache-Control", "private, no-store");
    }

    const canonicalMismatch =
      Boolean(query.slug) && query.slug !== result.listing.slug;

    return {
      ...result,
      canonicalMismatch,
    };
  });

  // GET /api/v1/my/listings
  app.get("/api/v1/my/listings", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const q = paginationQuerySchema
      .extend({
        kind: listingKindSchema.optional(),
        status: z
          .enum(["draft", "active", "paused", "completed", "expired", "hidden"])
          .optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const parts = [
      sql`l.owner_id = ${authUser.id}::uuid`,
      sql`l.deleted_at IS NULL`,
      sql`l.status <> 'removed'`,
    ];
    if (q.kind) parts.push(sql`l.kind = ${q.kind}::listing_kind`);
    if (q.status) parts.push(sql`l.status = ${q.status}::listing_status`);
    if (cursor?.ts) {
      parts.push(
        sql`(l.created_at < ${cursor.ts}::timestamptz OR (l.created_at = ${cursor.ts}::timestamptz AND l.id < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db.execute<{
      id: string;
      short_id: string;
      slug: string;
      kind: string;
      status: string;
      title: string;
      created_at: Date;
    }>(sql`
      SELECT l.id, l.short_id, l.slug, l.kind, l.status, l.title, l.created_at
      FROM listings l
      WHERE ${sql.join(parts, sql` AND `)}
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${q.limit + 1}
    `);

    const hasMore = rows.rows.length > q.limit;
    const pageRows = hasMore ? rows.rows.slice(0, q.limit) : rows.rows;
    const last = pageRows[pageRows.length - 1];

    reply.header("Cache-Control", "private, no-store");
    return {
      data: pageRows.map((r) => ({
        id: r.id,
        shortId: r.short_id,
        slug: r.slug,
        kind: r.kind,
        status: r.status,
        title: r.title,
        createdAt: r.created_at,
      })),
      nextCursor:
        hasMore && last
          ? encodeCursor({ id: last.id, ts: new Date(last.created_at).toISOString() })
          : null,
    };
  });

  // POST /api/v1/listings
  app.post("/api/v1/listings", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const body = createListingSchema.parse(request.body);
    const ipHash = hashIp(config.IP_HASH_SALT, request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: "/api/v1/listings",
        requestBody: request.body,
      },
      async () => {
        await consumeSecurityCounter(db, {
          scope: "listing_create",
          rawKey: `user:${authUser.id}`,
          salt: config.IP_HASH_SALT,
          windowSeconds: 86_400,
          maxCount: 10,
        });

        const [comm] = await db
          .select({ id: communities.id })
          .from(communities)
          .where(and(eq(communities.id, body.communityId), eq(communities.isActive, true)))
          .limit(1);
        if (!comm) {
          throw new AppError(400, "VALIDATION_ERROR", "Selected community is invalid.");
        }

        const [cat] = await db
          .select({ id: categories.id, allowedKinds: categories.allowedKinds })
          .from(categories)
          .where(and(eq(categories.id, body.categoryId), eq(categories.isActive, true)))
          .limit(1);
        if (!cat || !cat.allowedKinds.includes(body.kind)) {
          throw new AppError(
            400,
            "VALIDATION_ERROR",
            "Selected category is invalid or does not support this listing kind.",
          );
        }

        const now = new Date();
        const expiresAt =
          body.kind === "lost" || body.kind === "found" || body.kind === "wanted"
            ? new Date(now.getTime() + NINETY_DAYS_MS)
            : null;
        const slug = slugify(body.title);
        const shortId = generateShortId(8);

        const createdId = await db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(listings)
            .values({
              shortId,
              slug,
              ownerId: authUser.id,
              communityId: body.communityId,
              categoryId: body.categoryId,
              kind: body.kind,
              status: "active",
              title: body.title,
              description: body.description,
              approxArea: body.approxArea ?? null,
              publishedAt: now,
              expiresAt,
            })
            .returning({ id: listings.id });

          const listingId = inserted!.id;

          if (body.kind === "lend") {
            await tx.insert(lendDetails).values({
              listingId,
              kind: "lend",
              condition: body.details.condition,
              rentPerDayPaise: body.details.rentPerDayPaise,
              depositPaise: body.details.depositPaise,
              minBorrowDays: body.details.minBorrowDays,
              maxBorrowDays: body.details.maxBorrowDays,
              availabilityNotes: body.details.availabilityNotes ?? null,
            });
          } else if (body.kind === "sell") {
            await tx.insert(sellDetails).values({
              listingId,
              kind: "sell",
              condition: body.details.condition,
              pricePaise: body.details.pricePaise,
              isNegotiable: body.details.isNegotiable,
            });
          } else if (body.kind === "lost" || body.kind === "found") {
            await tx.insert(lostFoundDetails).values({
              listingId,
              kind: body.kind,
              eventDate: body.details.eventDate,
              claimPrompt: body.details.claimPrompt ?? null,
            });
          } else {
            await tx.insert(wantedDetails).values({
              listingId,
              kind: "wanted",
              maxBudgetPaise: body.details.maxBudgetPaise ?? null,
              neededByDate: body.details.neededByDate ?? null,
              isNegotiable: body.details.isNegotiable,
            });
          }

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "listing.created",
            entityType: "listing",
            entityId: listingId,
            metadata: { kind: body.kind },
            ipHash,
            requestId: request.id,
          });

          return listingId;
        });

        const full = await fetchPublicListingByIdOrShortId(sql`l.id = ${createdId}::uuid`, {
          id: authUser.id,
          role: authUser.role,
        });
        return { statusCode: 201, body: { listing: full!.listing, seo: full!.seo } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // PATCH /api/v1/listings/:id
  app.patch("/api/v1/listings/:id", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = patchListingSchema.parse(request.body);

    const [existing] = await db
      .select()
      .from(listings)
      .where(and(eq(listings.id, params.id), eq(listings.ownerId, authUser.id), isNull(listings.deletedAt)))
      .limit(1);

    if (!existing || existing.status === "removed") {
      throw new AppError(404, "NOT_FOUND", "Listing not found.");
    }
    if (existing.status === "hidden") {
      throw new AppError(403, "FORBIDDEN", "Moderated listings cannot be edited by owners.");
    }

    await db.transaction(async (tx) => {
      const baseUpdates: Partial<typeof listings.$inferInsert> = {};
      if (body.communityId !== undefined) {
        const [comm] = await tx
          .select({ id: communities.id })
          .from(communities)
          .where(and(eq(communities.id, body.communityId), eq(communities.isActive, true)))
          .limit(1);
        if (!comm) {
          throw new AppError(400, "VALIDATION_ERROR", "Selected community is invalid.");
        }
        baseUpdates.communityId = body.communityId;
      }
      if (body.categoryId !== undefined) {
        const [cat] = await tx
          .select({ allowedKinds: categories.allowedKinds })
          .from(categories)
          .where(and(eq(categories.id, body.categoryId), eq(categories.isActive, true)))
          .limit(1);
        if (!cat || !cat.allowedKinds.includes(existing.kind)) {
          throw new AppError(400, "VALIDATION_ERROR", "Category does not support this listing kind.");
        }
        baseUpdates.categoryId = body.categoryId;
      }
      if (body.title !== undefined) {
        baseUpdates.title = body.title;
        baseUpdates.slug = slugify(body.title); // short_id stays immutable!
      }
      if (body.description !== undefined) baseUpdates.description = body.description;
      if (body.approxArea !== undefined) baseUpdates.approxArea = body.approxArea;
      if (body.status !== undefined) baseUpdates.status = body.status;

      if (Object.keys(baseUpdates).length > 0) {
        await tx.update(listings).set(baseUpdates).where(eq(listings.id, existing.id));
      }

      if (body.details) {
        if (existing.kind === "lend") {
          const d = lendDetailsBase.partial().parse(body.details);
          if (
            d.minBorrowDays !== undefined &&
            d.maxBorrowDays !== undefined &&
            d.maxBorrowDays < d.minBorrowDays
          ) {
            throw new AppError(400, "VALIDATION_ERROR", "maxBorrowDays must be >= minBorrowDays.");
          }
          if (Object.keys(d).length > 0) {
            await tx.update(lendDetails).set(d).where(eq(lendDetails.listingId, existing.id));
          }
        } else if (existing.kind === "sell") {
          const d = sellDetailsInput.partial().parse(body.details);
          if (Object.keys(d).length > 0) {
            await tx.update(sellDetails).set(d).where(eq(sellDetails.listingId, existing.id));
          }
        } else if (existing.kind === "lost" || existing.kind === "found") {
          const d = lostFoundDetailsInput.partial().parse(body.details);
          if (Object.keys(d).length > 0) {
            await tx
              .update(lostFoundDetails)
              .set(d)
              .where(eq(lostFoundDetails.listingId, existing.id));
          }
        } else {
          const d = wantedDetailsInput.partial().parse(body.details);
          if (Object.keys(d).length > 0) {
            await tx.update(wantedDetails).set(d).where(eq(wantedDetails.listingId, existing.id));
          }
        }
      }
    });

    const full = await fetchPublicListingByIdOrShortId(sql`l.id = ${existing.id}::uuid`, {
      id: authUser.id,
      role: authUser.role,
    });
    return reply.code(200).send(full);
  });

  // DELETE /api/v1/listings/:id (soft delete)
  app.delete("/api/v1/listings/:id", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const ipHash = hashIp(config.IP_HASH_SALT, request.ip);

    const [existing] = await db
      .select()
      .from(listings)
      .where(and(eq(listings.id, params.id), isNull(listings.deletedAt)))
      .limit(1);

    if (!existing || (existing.ownerId !== authUser.id && ROLE_RANK[authUser.role] < ROLE_RANK.admin)) {
      throw new AppError(404, "NOT_FOUND", "Listing not found.");
    }

    const activeBorrow = await db
      .select({ id: borrowRequests.id })
      .from(borrowRequests)
      .where(
        and(
          eq(borrowRequests.listingId, existing.id),
          inArray(borrowRequests.status, [
            "approved",
            "handover_pending",
            "active",
            "return_pending",
            "disputed",
          ]),
        ),
      )
      .limit(1);

    if (activeBorrow.length > 0) {
      throw new AppError(
        409,
        "INVALID_STATE_TRANSITION",
        "Cannot delete a listing with an active or disputed borrow.",
      );
    }

    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(listings)
        .set({ status: "removed", deletedAt: now })
        .where(eq(listings.id, existing.id));

      await tx
        .update(listingImages)
        .set({ status: "deleted", cleanupAfter: now })
        .where(eq(listingImages.listingId, existing.id));

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "listing.deleted",
        entityType: "listing",
        entityId: existing.id,
        ipHash,
        requestId: request.id,
      });
    });

    return reply.code(204).send();
  });

  // POST /api/v1/listings/:id/images/presign (12-step pipeline: Steps 1–4)
  app.post("/api/v1/listings/:id/images/presign", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = presignBodySchema.parse(request.body);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/listings/${params.id}/images/presign`,
        requestBody: request.body,
      },
      async () => {
        const record = await db.transaction(async (tx) => {
          const locked = await tx
            .select({ id: listings.id, ownerId: listings.ownerId, deletedAt: listings.deletedAt })
            .from(listings)
            .where(eq(listings.id, params.id))
            .limit(1)
            .for("update");

          const listing = locked[0];
          if (!listing || listing.ownerId !== authUser.id || listing.deletedAt !== null) {
            throw new AppError(404, "NOT_FOUND", "Listing not found.");
          }

          const countRes = await tx.execute<{ cnt: string }>(sql`
            SELECT COUNT(*) AS cnt
            FROM listing_images
            WHERE listing_id = ${listing.id}::uuid
              AND status IN ('initiated', 'uploaded', 'processing', 'ready')
          `);
          const count = Number(countRes.rows[0]?.cnt ?? 0);
          if (count >= MAX_IMAGES_PER_LISTING) {
            throw new AppError(
              400,
              "VALIDATION_ERROR",
              `Maximum of ${MAX_IMAGES_PER_LISTING} images allowed per listing.`,
            );
          }

          const imageId = randomUUID();
          const tempObjectKey = `uploads/tmp/${authUser.id}/${imageId}`;
          const cleanupAfter = new Date(Date.now() + DAY_MS);

          await tx.insert(listingImages).values({
            id: imageId,
            listingId: listing.id,
            uploadedBy: authUser.id,
            status: "initiated",
            declaredMime: body.mimeType,
            declaredBytes: body.byteSize,
            tempObjectKey,
            sortOrder: count,
            cleanupAfter,
          });

          return { imageId, tempObjectKey };
        });

        let uploadUrl: string;
        try {
          uploadUrl = await storage.presignQuarantinePut({
            key: record.tempObjectKey,
            contentType: body.mimeType,
            contentLength: body.byteSize,
            expiresInSeconds: PRESIGN_TTL_SECONDS,
          });
        } catch (err) {
          await db
            .update(listingImages)
            .set({ status: "rejected", rejectionReason: "presign_failed", cleanupAfter: new Date() })
            .where(eq(listingImages.id, record.imageId));
          throw err;
        }

        return {
          statusCode: 201,
          body: { imageId: record.imageId, uploadUrl, expiresIn: PRESIGN_TTL_SECONDS },
        };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // POST /api/v1/listings/:id/images/:imageId/confirm (12-step pipeline: Steps 6–11)
  app.post("/api/v1/listings/:id/images/:imageId/confirm", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema, imageId: uuidSchema }).parse(request.params);

    const [img] = await db
      .select()
      .from(listingImages)
      .where(
        and(
          eq(listingImages.id, params.imageId),
          eq(listingImages.listingId, params.id),
          eq(listingImages.uploadedBy, authUser.id),
        ),
      )
      .limit(1);

    if (!img) {
      throw new AppError(404, "NOT_FOUND", "Upload record not found.");
    }
    if (img.status === "ready" && img.approvedObjectKey) {
      return reply.code(200).send({
        image: {
          id: img.id,
          url: storage.getPublicUrl(img.approvedObjectKey),
          width: img.width,
          height: img.height,
          sortOrder: img.sortOrder,
        },
      });
    }
    if (img.status !== "initiated" && img.status !== "uploaded") {
      throw new AppError(409, "INVALID_STATE_TRANSITION", "Upload can no longer be confirmed.");
    }

    const rejectUpload = async (reason: string): Promise<never> => {
      await storage.deleteQuarantine(img.tempObjectKey);
      await db
        .update(listingImages)
        .set({
          status: "rejected",
          rejectionReason: reason.slice(0, 120),
          cleanupAfter: new Date(),
        })
        .where(eq(listingImages.id, img.id));
      throw new AppError(400, "UPLOAD_INVALID", reason);
    };

    // Atomic claim prevents concurrent confirm calls from double-processing the image.
    const claimedRows = await db
      .update(listingImages)
      .set({ status: "processing" })
      .where(
        and(
          eq(listingImages.id, img.id),
          inArray(listingImages.status, ["initiated", "uploaded"]),
        ),
      )
      .returning();

    if (claimedRows.length === 0) {
      const [latest] = await db
        .select()
        .from(listingImages)
        .where(eq(listingImages.id, img.id))
        .limit(1);
      if (latest?.status === "ready" && latest.approvedObjectKey) {
        return reply.code(200).send({
          image: {
            id: latest.id,
            url: storage.getPublicUrl(latest.approvedObjectKey),
            width: latest.width,
            height: latest.height,
            sortOrder: latest.sortOrder,
          },
        });
      }
      throw new AppError(409, "REQUEST_IN_PROGRESS", "Upload confirmation is already in progress.");
    }

    const head = await storage.headQuarantine(img.tempObjectKey);
    if (!head.exists) {
      await db
        .update(listingImages)
        .set({ status: "initiated" })
        .where(eq(listingImages.id, img.id));
      throw new AppError(400, "UPLOAD_INVALID", "Uploaded file not found in quarantine storage.");
    }
    if (head.contentLength <= 0 || head.contentLength > MAX_UPLOAD_BYTES) {
      await rejectUpload("Uploaded file size is invalid or exceeds 5 MB.");
    }

    const rawBytes = await storage.getQuarantineBytes(img.tempObjectKey);

    let sanitized;
    try {
      sanitized = await sanitizeAndReencodeImage(rawBytes);
    } catch (err) {
      const msg = err instanceof AppError ? err.message : "Invalid image file.";
      return rejectUpload(msg);
    }

    const approvedObjectKey = `listings/${img.listingId}/${img.id}.webp`;
    await storage.putPublicObject({
      key: approvedObjectKey,
      body: sanitized.body,
      contentType: sanitized.outputMime,
    });

    await storage.deleteQuarantine(img.tempObjectKey);

    const [updated] = await db
      .update(listingImages)
      .set({
        status: "ready",
        approvedObjectKey,
        detectedMime: sanitized.detectedMime,
        actualBytes: sanitized.actualBytes,
        sha256Checksum: sanitized.sha256Checksum,
        width: sanitized.width,
        height: sanitized.height,
        exifStripped: true,
        verifiedAt: new Date(),
        cleanupAfter: null,
      })
      .where(eq(listingImages.id, img.id))
      .returning();

    return reply.code(200).send({
      image: {
        id: updated!.id,
        url: storage.getPublicUrl(approvedObjectKey),
        width: updated!.width,
        height: updated!.height,
        sortOrder: updated!.sortOrder,
      },
    });
  });

  // DELETE /api/v1/listings/:id/images/:imageId
  app.delete("/api/v1/listings/:id/images/:imageId", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema, imageId: uuidSchema }).parse(request.params);

    const [img] = await db
      .select()
      .from(listingImages)
      .where(
        and(
          eq(listingImages.id, params.imageId),
          eq(listingImages.listingId, params.id),
          eq(listingImages.uploadedBy, authUser.id),
          ne(listingImages.status, "deleted"),
        ),
      )
      .limit(1);

    if (!img) {
      throw new AppError(404, "NOT_FOUND", "Image not found.");
    }

    await db
      .update(listingImages)
      .set({ status: "deleted", cleanupAfter: new Date() })
      .where(eq(listingImages.id, img.id));

    await storage.deleteQuarantine(img.tempObjectKey);
    if (img.approvedObjectKey) {
      await storage.deletePublic(img.approvedObjectKey);
    }

    return reply.code(204).send();
  });

  // GET /api/v1/seo/sitemap-data
  app.get("/api/v1/seo/sitemap-data", async (request, reply) => {
    const q = sitemapQuerySchema.parse(request.query);
    const cursor = decodeCursor(q.cursor);
    reply.header("Cache-Control", "public, max-age=300, stale-while-revalidate=600");

    if (q.type === "listings") {
      const cursorSql = cursor?.ts
        ? sql`AND (l.updated_at > ${cursor.ts}::timestamptz OR (l.updated_at = ${cursor.ts}::timestamptz AND l.id > ${cursor.id}::uuid))`
        : sql``;
      const rows = await db.execute<{
        id: string;
        kind: string;
        community_slug: string;
        slug: string;
        short_id: string;
        updated_at: Date;
      }>(sql`
        SELECT l.id, l.kind, c.slug AS community_slug, l.slug, l.short_id, l.updated_at
        FROM listings l
        JOIN communities c ON c.id = l.community_id
        WHERE l.status = 'active'
          AND l.deleted_at IS NULL
          AND (l.expires_at IS NULL OR l.expires_at > now())
          ${cursorSql}
        ORDER BY l.updated_at ASC, l.id ASC
        LIMIT ${q.limit + 1}
      `);
      const hasMore = rows.rows.length > q.limit;
      const page = hasMore ? rows.rows.slice(0, q.limit) : rows.rows;
      const last = page[page.length - 1];
      return {
        urls: page.map((r) => ({
          path: buildCanonicalPath(r.kind, r.community_slug, r.slug, r.short_id),
          lastModified: new Date(r.updated_at).toISOString(),
        })),
        nextCursor:
          hasMore && last
            ? encodeCursor({ id: last.id, ts: new Date(last.updated_at).toISOString() })
            : null,
      };
    }

    if (q.type === "communities") {
      const rows = await db.execute<{ slug: string; last_mod: Date }>(sql`
        SELECT c.slug, MAX(l.updated_at) AS last_mod
        FROM communities c
        JOIN listings l ON l.community_id = c.id
        WHERE c.is_active = true AND l.status = 'active' AND l.deleted_at IS NULL
          AND (l.expires_at IS NULL OR l.expires_at > now())
        GROUP BY c.slug
        HAVING COUNT(l.id) >= 1
        ORDER BY c.slug ASC
      `);
      return {
        urls: rows.rows.map((r) => ({
          path: `/c/${r.slug}`,
          lastModified: new Date(r.last_mod).toISOString(),
        })),
        nextCursor: null,
      };
    }

    if (q.type === "categories") {
      const rows = await db.execute<{ slug: string; last_mod: Date }>(sql`
        SELECT cat.slug, MAX(l.updated_at) AS last_mod
        FROM categories cat
        JOIN listings l ON l.category_id = cat.id
        WHERE cat.is_active = true AND l.status = 'active' AND l.deleted_at IS NULL
          AND (l.expires_at IS NULL OR l.expires_at > now())
        GROUP BY cat.slug
        HAVING COUNT(l.id) >= 1
        ORDER BY cat.slug ASC
      `);
      return {
        urls: rows.rows.map((r) => ({
          path: `/category/${r.slug}`,
          lastModified: new Date(r.last_mod).toISOString(),
        })),
        nextCursor: null,
      };
    }

    // combos: only >= 3 active listings (no thin/artificial SEO pages)
    const rows = await db.execute<{ community_slug: string; category_slug: string; last_mod: Date }>(sql`
      SELECT c.slug AS community_slug, cat.slug AS category_slug, MAX(l.updated_at) AS last_mod
      FROM listings l
      JOIN communities c ON c.id = l.community_id
      JOIN categories cat ON cat.id = l.category_id
      WHERE c.is_active = true AND cat.is_active = true
        AND l.status = 'active' AND l.deleted_at IS NULL
        AND (l.expires_at IS NULL OR l.expires_at > now())
      GROUP BY c.slug, cat.slug
      HAVING COUNT(l.id) >= 3
      ORDER BY c.slug ASC, cat.slug ASC
    `);
    return {
      urls: rows.rows.map((r) => ({
        path: `/c/${r.community_slug}/${r.category_slug}`,
        lastModified: new Date(r.last_mod).toISOString(),
      })),
      nextCursor: null,
    };
  });
}
