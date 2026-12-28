import type { FastifyInstance } from "fastify";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/index.js";
import {
  auditEvents,
  contactAccessGrants,
  listingEnquiries,
  listings,
  lostFoundClaims,
  users,
} from "../db/schema.js";
import { createAuthGuards } from "../lib/authz.js";
import { AppError } from "../lib/errors.js";
import { runIdempotent } from "../lib/idempotency.js";
import { enqueueEmailJob, type OutboxWorker } from "../lib/outbox.js";
import { consumeSecurityCounter } from "../lib/rateLimit.js";
import { hashIp } from "../lib/security.js";
import { moneyPaiseSchema, paginationQuerySchema, shortIdSchema, uuidSchema } from "../lib/validation.js";

const DAY_MS = 86_400_000;
const ENQUIRY_GRANT_DAYS = 14;
const CLAIM_GRANT_DAYS = 7;

const createEnquirySchema = z
  .object({
    message: z.string().trim().min(5).max(1000),
    offeredPricePaise: moneyPaiseSchema.optional(),
  })
  .strict();

const respondEnquirySchema = z
  .object({
    reply: z.string().trim().min(2).max(1000),
    shareContact: z.boolean(),
  })
  .strict();

const createClaimSchema = z
  .object({
    proofDetails: z.string().trim().min(10).max(1500),
  })
  .strict();

const reviewClaimSchema = z
  .object({
    reviewerNote: z.string().trim().max(300).optional(),
  })
  .strict();

const revokeGrantSchema = z
  .object({
    reason: z.string().trim().max(160).optional(),
  })
  .strict();

function encodeCursor(id: string, ts: Date): string {
  return Buffer.from(JSON.stringify({ id, ts: ts.toISOString() }), "utf8").toString("base64url");
}

function decodeCursor(raw: string | undefined): { id: string; ts: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      id?: string;
      ts?: string;
    };
    if (!parsed.id || !parsed.ts || !uuidSchema.safeParse(parsed.id).success) {
      throw new Error("bad");
    }
    return { id: parsed.id, ts: parsed.ts };
  } catch {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid pagination cursor.");
  }
}

function toEnquiryDto(row: typeof listingEnquiries.$inferSelect, contactGrantId: string | null = null) {
  return {
    id: row.id,
    listingId: row.listingId,
    ownerId: row.ownerId,
    senderId: row.senderId,
    message: row.message,
    offeredPricePaise: row.offeredPricePaise !== null ? Number(row.offeredPricePaise) : null,
    status: row.status,
    ownerReply: row.ownerReply,
    contactGrantId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toClaimDto(row: typeof lostFoundClaims.$inferSelect, contactGrantId: string | null = null) {
  return {
    id: row.id,
    listingId: row.listingId,
    listingOwnerId: row.listingOwnerId,
    claimantId: row.claimantId,
    proofDetails: row.proofDetails,
    status: row.status,
    reviewerNote: row.reviewerNote,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    contactGrantId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Periodic cleanup helper (invoked by Phase 5 worker / tests):
 * 1. Marks active contact_access_grants past expires_at as 'expired'.
 * 2. Redacts lost_found_claims.proof_details to '[redacted]' 90 days post-resolution (unless disputed).
 */
export async function runInteractionsCleanup(db: Database): Promise<{
  expiredGrants: number;
  redactedClaims: number;
}> {
  const expiredRes = await db.execute<{ id: string }>(sql`
    UPDATE contact_access_grants
    SET status = 'expired'
    WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= now()
    RETURNING id
  `);

  const redactedRes = await db.execute<{ id: string }>(sql`
    UPDATE lost_found_claims
    SET proof_details = '[redacted]'
    WHERE status IN ('approved', 'rejected', 'withdrawn')
      AND proof_details <> '[redacted]'
      AND COALESCE(reviewed_at, updated_at) <= now() - interval '90 days'
    RETURNING id
  `);

  return {
    expiredGrants: expiredRes.rows.length,
    redactedClaims: redactedRes.rows.length,
  };
}

export interface InteractionsModuleDeps {
  db: Database;
  config: AppConfig;
  outboxWorker: OutboxWorker;
}

export function registerInteractionRoutes(app: FastifyInstance, deps: InteractionsModuleDeps): void {
  const { db, config, outboxWorker } = deps;
  const { requireAuth } = createAuthGuards(db, config);
  const clientIpHash = (ip: string | undefined) => hashIp(config.IP_HASH_SALT, ip);

  async function findActiveGrantIds(
    contextType: "enquiry" | "lost_found_claim",
    contextIds: string[],
    granteeId: string,
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (contextIds.length === 0) return map;

    const now = new Date();
    const rows = await db
      .select({
        id: contactAccessGrants.id,
        contextId: contactAccessGrants.contextId,
        expiresAt: contactAccessGrants.expiresAt,
      })
      .from(contactAccessGrants)
      .where(
        and(
          eq(contactAccessGrants.contextType, contextType),
          inArray(contactAccessGrants.contextId, contextIds),
          eq(contactAccessGrants.granteeId, granteeId),
          eq(contactAccessGrants.status, "active"),
        ),
      );

    for (const r of rows) {
      if (!r.expiresAt || r.expiresAt > now) {
        map.set(r.contextId, r.id);
      }
    }
    return map;
  }

  // POST /api/v1/listings/:shortId/enquiries (sell / wanted only; contact stays hidden)
  app.post("/api/v1/listings/:shortId/enquiries", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ shortId: shortIdSchema }).parse(request.params);
    const body = createEnquirySchema.parse(request.body);
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/listings/${params.shortId}/enquiries`,
        requestBody: request.body,
      },
      async () => {
        await consumeSecurityCounter(db, {
          scope: "enquiry_create",
          rawKey: `user:${authUser.id}`,
          salt: config.IP_HASH_SALT,
          windowSeconds: 86_400,
          maxCount: 20,
        });

        const [listing] = await db
          .select()
          .from(listings)
          .where(eq(listings.shortId, params.shortId))
          .limit(1);

        const isExpired = listing?.expiresAt !== null && listing?.expiresAt !== undefined && listing.expiresAt <= new Date();
        if (
          !listing ||
          listing.deletedAt !== null ||
          listing.status !== "active" ||
          isExpired ||
          (listing.kind !== "sell" && listing.kind !== "wanted")
        ) {
          throw new AppError(404, "NOT_FOUND", "Listing not found or does not accept enquiries.");
        }
        if (listing.ownerId === authUser.id) {
          throw new AppError(400, "VALIDATION_ERROR", "You cannot send an enquiry on your own listing.");
        }

        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(listingEnquiries)
            .values({
              listingId: listing.id,
              ownerId: listing.ownerId,
              senderId: authUser.id,
              message: body.message,
              offeredPricePaise: body.offeredPricePaise ?? null,
              status: "open",
            })
            .returning();

          const [owner] = await tx
            .select({ email: users.email })
            .from(users)
            .where(eq(users.id, listing.ownerId))
            .limit(1);
          if (owner) {
            await enqueueEmailJob(tx, {
              userId: listing.ownerId,
              recipientEmail: owner.email,
              template: "generic_notice",
              dedupeKey: `enquiry:${row!.id}:created`,
              payload: {
                subject: "New enquiry on your ShareHub listing",
                message: "You received a new enquiry on ShareHub. Log in to respond and decide whether to share your contact details.",
              },
            });
          }

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "enquiry.created",
            entityType: "enquiry",
            entityId: row!.id,
            ipHash,
            requestId: request.id,
          });

          return row!;
        });

        void outboxWorker.triggerPoll();
        return { statusCode: 201, body: { enquiry: toEnquiryDto(created) } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // GET /api/v1/enquiries
  app.get("/api/v1/enquiries", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const q = paginationQuerySchema
      .extend({
        role: z.enum(["sent", "received"]),
        status: z.enum(["open", "responded", "contact_shared", "closed", "blocked"]).optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const roleCol = q.role === "received" ? listingEnquiries.ownerId : listingEnquiries.senderId;
    const parts = [sql`${roleCol} = ${authUser.id}::uuid`];
    if (q.status) parts.push(sql`${listingEnquiries.status} = ${q.status}::enquiry_status`);
    if (cursor) {
      parts.push(
        sql`(${listingEnquiries.createdAt} < ${cursor.ts}::timestamptz OR (${listingEnquiries.createdAt} = ${cursor.ts}::timestamptz AND ${listingEnquiries.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(listingEnquiries)
      .where(and(...parts))
      .orderBy(desc(listingEnquiries.createdAt), desc(listingEnquiries.id))
      .limit(q.limit + 1);

    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];
    const grantMap = await findActiveGrantIds(
      "enquiry",
      page.map((r) => r.id),
      authUser.id,
    );

    reply.header("Cache-Control", "private, no-store");
    return {
      data: page.map((r) => toEnquiryDto(r, grantMap.get(r.id) ?? null)),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  // POST /api/v1/enquiries/:id/respond (owner only; opt-in contact sharing!)
  app.post("/api/v1/enquiries/:id/respond", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = respondEnquirySchema.parse(request.body);
    const ipHash = clientIpHash(request.ip);

    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(listingEnquiries)
        .where(eq(listingEnquiries.id, params.id))
        .limit(1)
        .for("update");
      if (!row || row.ownerId !== authUser.id) {
        throw new AppError(404, "NOT_FOUND", "Enquiry not found.");
      }
      if (row.status === "closed" || row.status === "blocked") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", "Enquiry is closed.");
      }

      // Preserve 'contact_shared' if a grant was already shared (use /contacts/:grantId/revoke to remove access).
      const nextStatus =
        body.shareContact || row.status === "contact_shared" ? "contact_shared" : "responded";
      const [updated] = await tx
        .update(listingEnquiries)
        .set({ ownerReply: body.reply, status: nextStatus })
        .where(eq(listingEnquiries.id, row.id))
        .returning();

      let contactGrantId: string | null = null;
      if (body.shareContact) {
        const now = new Date();
        const expiresAt = new Date(now.getTime() + ENQUIRY_GRANT_DAYS * DAY_MS);
        const [grant] = await tx
          .insert(contactAccessGrants)
          .values({
            contextType: "enquiry",
            contextId: row.id,
            grantorId: row.ownerId,
            granteeId: row.senderId,
            status: "active",
            grantedBy: authUser.id,
            grantedAt: now,
            expiresAt,
          })
          .onConflictDoUpdate({
            target: [
              contactAccessGrants.contextType,
              contactAccessGrants.contextId,
              contactAccessGrants.grantorId,
              contactAccessGrants.granteeId,
            ],
            set: {
              status: "active",
              grantedBy: authUser.id,
              grantedAt: now,
              expiresAt,
              revokedAt: null,
              revokedBy: null,
              revocationReason: null,
            },
          })
          .returning({ id: contactAccessGrants.id });
        contactGrantId = grant!.id;
      }

      const [sender] = await tx
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, row.senderId))
        .limit(1);
      if (sender) {
        await enqueueEmailJob(tx, {
          userId: row.senderId,
          recipientEmail: sender.email,
          template: "generic_notice",
          payload: {
            subject: "Update on your ShareHub enquiry",
            message: body.shareContact
              ? "The owner replied and shared contact access. Log in to view it."
              : "The owner replied to your enquiry. Log in to read the reply.",
          },
        });
      }

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: body.shareContact ? "enquiry.contact_shared" : "enquiry.responded",
        entityType: "enquiry",
        entityId: row.id,
        ipHash,
        requestId: request.id,
      });

      return { updated: updated!, contactGrantId };
    });

    void outboxWorker.triggerPoll();
    return reply
      .code(200)
      .send({ enquiry: toEnquiryDto(result.updated, result.contactGrantId), contactGrantId: result.contactGrantId });
  });

  // POST /api/v1/enquiries/:id/close
  app.post("/api/v1/enquiries/:id/close", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const ipHash = clientIpHash(request.ip);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(listingEnquiries)
        .where(eq(listingEnquiries.id, params.id))
        .limit(1)
        .for("update");
      if (!row || (row.ownerId !== authUser.id && row.senderId !== authUser.id)) {
        throw new AppError(404, "NOT_FOUND", "Enquiry not found.");
      }

      const [res] = await tx
        .update(listingEnquiries)
        .set({ status: "closed" })
        .where(eq(listingEnquiries.id, row.id))
        .returning();

      await tx
        .update(contactAccessGrants)
        .set({ expiresAt: new Date(Date.now() + DAY_MS) })
        .where(
          and(
            eq(contactAccessGrants.contextType, "enquiry"),
            eq(contactAccessGrants.contextId, row.id),
            eq(contactAccessGrants.status, "active"),
          ),
        );

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "enquiry.closed",
        entityType: "enquiry",
        entityId: row.id,
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    return reply.code(200).send({ enquiry: toEnquiryDto(updated) });
  });

  // POST /api/v1/listings/:shortId/claims (Lost & Found strictly private claims)
  app.post("/api/v1/listings/:shortId/claims", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ shortId: shortIdSchema }).parse(request.params);
    const body = createClaimSchema.parse(request.body);
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/listings/${params.shortId}/claims`,
        requestBody: request.body,
      },
      async () => {
        const [listing] = await db
          .select()
          .from(listings)
          .where(eq(listings.shortId, params.shortId))
          .limit(1);

        const isExpired = listing?.expiresAt !== null && listing?.expiresAt !== undefined && listing.expiresAt <= new Date();
        if (
          !listing ||
          listing.deletedAt !== null ||
          listing.status !== "active" ||
          isExpired ||
          (listing.kind !== "lost" && listing.kind !== "found")
        ) {
          throw new AppError(400, "VALIDATION_ERROR", "Listing is not an active Lost & Found post.");
        }
        if (listing.ownerId === authUser.id) {
          throw new AppError(400, "VALIDATION_ERROR", "You cannot submit a claim on your own post.");
        }

        await consumeSecurityCounter(db, {
          scope: "claim_create",
          rawKey: `user:${authUser.id}`,
          salt: config.IP_HASH_SALT,
          windowSeconds: 86_400,
          maxCount: 3,
        });

        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(lostFoundClaims)
            .values({
              listingId: listing.id,
              listingOwnerId: listing.ownerId,
              claimantId: authUser.id,
              proofDetails: body.proofDetails,
              status: "pending",
            })
            .returning();

          const [owner] = await tx
            .select({ email: users.email })
            .from(users)
            .where(eq(users.id, listing.ownerId))
            .limit(1);
          if (owner) {
            // Content-free email: NEVER include proofDetails in email bodies!
            await enqueueEmailJob(tx, {
              userId: listing.ownerId,
              recipientEmail: owner.email,
              template: "generic_notice",
              dedupeKey: `claim:${row!.id}:created`,
              payload: {
                subject: "New private claim on your ShareHub Lost & Found post",
                message: "You have a new private claim to review. Log in to ShareHub to inspect and approve or reject it.",
              },
            });
          }

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "claim.submitted",
            entityType: "claim",
            entityId: row!.id,
            ipHash,
            requestId: request.id,
          });

          return row!;
        });

        void outboxWorker.triggerPoll();
        return { statusCode: 201, body: { claim: toClaimDto(created) } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // GET /api/v1/claims
  app.get("/api/v1/claims", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const q = paginationQuerySchema
      .extend({
        role: z.enum(["submitted", "received"]),
        status: z.enum(["pending", "approved", "rejected", "withdrawn", "disputed"]).optional(),
      })
      .parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const roleCol = q.role === "received" ? lostFoundClaims.listingOwnerId : lostFoundClaims.claimantId;
    const parts = [sql`${roleCol} = ${authUser.id}::uuid`];
    if (q.status) parts.push(sql`${lostFoundClaims.status} = ${q.status}::claim_status`);
    if (cursor) {
      parts.push(
        sql`(${lostFoundClaims.createdAt} < ${cursor.ts}::timestamptz OR (${lostFoundClaims.createdAt} = ${cursor.ts}::timestamptz AND ${lostFoundClaims.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(lostFoundClaims)
      .where(and(...parts))
      .orderBy(desc(lostFoundClaims.createdAt), desc(lostFoundClaims.id))
      .limit(q.limit + 1);

    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];
    const grantMap = await findActiveGrantIds(
      "lost_found_claim",
      page.map((r) => r.id),
      authUser.id,
    );

    reply.header("Cache-Control", "private, no-store");
    return {
      data: page.map((r) => toClaimDto(r, grantMap.get(r.id) ?? null)),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  // GET /api/v1/claims/:id
  app.get("/api/v1/claims/:id", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const params = z.object({ id: uuidSchema }).parse(request.params);

    const [row] = await db
      .select()
      .from(lostFoundClaims)
      .where(eq(lostFoundClaims.id, params.id))
      .limit(1);

    const isParty = row && (row.claimantId === authUser.id || row.listingOwnerId === authUser.id);
    const isStaff =
      authUser.role === "support" ||
      authUser.role === "moderator" ||
      authUser.role === "admin" ||
      authUser.role === "super_admin";

    if (!row || (!isParty && !isStaff)) {
      throw new AppError(404, "NOT_FOUND", "Claim not found.");
    }

    const grantMap = isParty
      ? await findActiveGrantIds("lost_found_claim", [row.id], authUser.id)
      : new Map<string, string>();
    const contactGrantId = grantMap.get(row.id) ?? null;

    reply.header("Cache-Control", "private, no-store");
    return { claim: toClaimDto(row, contactGrantId), contactGrantId };
  });

  // POST /api/v1/claims/:id/approve
  app.post("/api/v1/claims/:id/approve", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = reviewClaimSchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/claims/${params.id}/approve`,
        requestBody: request.body ?? {},
      },
      async () => {
        const result = await db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(lostFoundClaims)
            .where(eq(lostFoundClaims.id, params.id))
            .limit(1)
            .for("update");
          if (!row || row.listingOwnerId !== authUser.id) {
            throw new AppError(404, "NOT_FOUND", "Claim not found.");
          }
          if (row.status !== "pending") {
            throw new AppError(409, "INVALID_STATE_TRANSITION", `Cannot approve claim in status '${row.status}'.`);
          }

          const now = new Date();
          const expiresAt = new Date(now.getTime() + CLAIM_GRANT_DAYS * DAY_MS);

          const [updated] = await tx
            .update(lostFoundClaims)
            .set({
              status: "approved",
              reviewerNote: body.reviewerNote ?? null,
              reviewedBy: authUser.id,
              reviewedAt: now,
            })
            .where(eq(lostFoundClaims.id, row.id))
            .returning();

          // Bilateral contact grants (7-day expiry)
          let ownerGrantId: string | null = null;
          for (const [grantorId, granteeId] of [
            [row.listingOwnerId, row.claimantId],
            [row.claimantId, row.listingOwnerId],
          ] as const) {
            const [grant] = await tx
              .insert(contactAccessGrants)
              .values({
                contextType: "lost_found_claim",
                contextId: row.id,
                grantorId,
                granteeId,
                status: "active",
                grantedBy: authUser.id,
                grantedAt: now,
                expiresAt,
              })
              .onConflictDoUpdate({
                target: [
                  contactAccessGrants.contextType,
                  contactAccessGrants.contextId,
                  contactAccessGrants.grantorId,
                  contactAccessGrants.granteeId,
                ],
                set: { status: "active", grantedBy: authUser.id, grantedAt: now, expiresAt },
              })
              .returning({ id: contactAccessGrants.id });
            if (granteeId === authUser.id) ownerGrantId = grant!.id;
          }

          const [claimant] = await tx
            .select({ email: users.email })
            .from(users)
            .where(eq(users.id, row.claimantId))
            .limit(1);
          if (claimant) {
            await enqueueEmailJob(tx, {
              userId: row.claimantId,
              recipientEmail: claimant.email,
              template: "generic_notice",
              dedupeKey: `claim:${row.id}:approved`,
              payload: {
                subject: "Your ShareHub claim was approved",
                message: "Your Lost & Found claim was approved. Log in to view contact details and arrange handover.",
              },
            });
          }

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "claim.approved",
            entityType: "claim",
            entityId: row.id,
            ipHash,
            requestId: request.id,
          });

          return { updated: updated!, ownerGrantId };
        });

        void outboxWorker.triggerPoll();
        return {
          statusCode: 200,
          body: {
            claim: toClaimDto(result.updated, result.ownerGrantId),
            contactGrantId: result.ownerGrantId,
          },
        };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // POST /api/v1/claims/:id/reject
  app.post("/api/v1/claims/:id/reject", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = reviewClaimSchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(lostFoundClaims)
        .where(eq(lostFoundClaims.id, params.id))
        .limit(1)
        .for("update");
      if (!row || row.listingOwnerId !== authUser.id) {
        throw new AppError(404, "NOT_FOUND", "Claim not found.");
      }
      if (row.status !== "pending") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", `Cannot reject claim in status '${row.status}'.`);
      }

      const [res] = await tx
        .update(lostFoundClaims)
        .set({
          status: "rejected",
          reviewerNote: body.reviewerNote ?? null,
          reviewedBy: authUser.id,
          reviewedAt: new Date(),
        })
        .where(eq(lostFoundClaims.id, row.id))
        .returning();

      const [claimant] = await tx
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, row.claimantId))
        .limit(1);
      if (claimant) {
        await enqueueEmailJob(tx, {
          userId: row.claimantId,
          recipientEmail: claimant.email,
          template: "generic_notice",
          dedupeKey: `claim:${row.id}:rejected`,
          payload: {
            subject: "Update on your ShareHub Lost & Found claim",
            message: "Your claim was declined by the post owner.",
          },
        });
      }

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "claim.rejected",
        entityType: "claim",
        entityId: row.id,
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    void outboxWorker.triggerPoll();
    return reply.code(200).send({ claim: toClaimDto(updated) });
  });

  // POST /api/v1/claims/:id/withdraw
  app.post("/api/v1/claims/:id/withdraw", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const ipHash = clientIpHash(request.ip);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(lostFoundClaims)
        .where(eq(lostFoundClaims.id, params.id))
        .limit(1)
        .for("update");
      if (!row || row.claimantId !== authUser.id) {
        throw new AppError(404, "NOT_FOUND", "Claim not found.");
      }
      if (row.status !== "pending") {
        throw new AppError(409, "INVALID_STATE_TRANSITION", `Cannot withdraw claim in status '${row.status}'.`);
      }

      const [res] = await tx
        .update(lostFoundClaims)
        .set({ status: "withdrawn", reviewedAt: new Date() })
        .where(eq(lostFoundClaims.id, row.id))
        .returning();

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "claim.withdrawn",
        entityType: "claim",
        entityId: row.id,
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    return reply.code(200).send({ claim: toClaimDto(updated) });
  });

  // GET /api/v1/contacts/:grantId — ONLY endpoint returning another user's phone/email!
  app.get("/api/v1/contacts/:grantId", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ grantId: uuidSchema }).parse(request.params);
    const ipHash = clientIpHash(request.ip);

    const result = await db.transaction(async (tx) => {
      const [grant] = await tx
        .select()
        .from(contactAccessGrants)
        .where(eq(contactAccessGrants.id, params.grantId))
        .limit(1)
        .for("update");

      if (!grant || grant.granteeId !== authUser.id) {
        throw new AppError(404, "NOT_FOUND", "Contact grant not found.");
      }

      const now = new Date();
      if (grant.status !== "active" || (grant.expiresAt !== null && grant.expiresAt <= now)) {
        if (grant.status === "active" && grant.expiresAt !== null && grant.expiresAt <= now) {
          await tx
            .update(contactAccessGrants)
            .set({ status: "expired" })
            .where(eq(contactAccessGrants.id, grant.id));
        }
        return { error: new AppError(403, "CONTACT_ACCESS_DENIED", "Contact access has expired or been revoked.") } as const;
      }

      const [grantor] = await tx
        .select({
          displayName: users.displayName,
          phone: users.phone,
          email: users.email,
          phoneVerified: users.phoneVerified,
          status: users.status,
        })
        .from(users)
        .where(eq(users.id, grant.grantorId))
        .limit(1);

      if (!grantor || grantor.status === "banned" || grantor.status === "deleted") {
        return { error: new AppError(403, "CONTACT_ACCESS_DENIED", "Contact details are unavailable.") } as const;
      }

      await tx
        .update(contactAccessGrants)
        .set({
          accessCount: sql`${contactAccessGrants.accessCount} + 1`,
          lastAccessedAt: now,
        })
        .where(eq(contactAccessGrants.id, grant.id));

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "contact.accessed",
        entityType: "contact_access_grant",
        entityId: grant.id,
        metadata: { contextType: grant.contextType, contextId: grant.contextId },
        ipHash,
        requestId: request.id,
      });

      return {
        error: null,
        contact: {
          displayName: grantor.displayName,
          phone: grantor.phone,
          email: grantor.email,
          phoneVerified: grantor.phoneVerified,
          expiresAt: grant.expiresAt,
        },
      } as const;
    });

    if (result.error) throw result.error;

    reply.header("Cache-Control", "private, no-store");
    return reply.code(200).send({ contact: result.contact });
  });

  // POST /api/v1/contacts/:grantId/revoke
  app.post("/api/v1/contacts/:grantId/revoke", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ grantId: uuidSchema }).parse(request.params);
    const body = revokeGrantSchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const isStaff =
      authUser.role === "moderator" ||
      authUser.role === "admin" ||
      authUser.role === "super_admin";

    const updated = await db.transaction(async (tx) => {
      const [grant] = await tx
        .select()
        .from(contactAccessGrants)
        .where(eq(contactAccessGrants.id, params.grantId))
        .limit(1)
        .for("update");

      if (!grant || (grant.grantorId !== authUser.id && !isStaff)) {
        throw new AppError(404, "NOT_FOUND", "Contact grant not found.");
      }

      const [res] = await tx
        .update(contactAccessGrants)
        .set({
          status: "revoked",
          revokedBy: authUser.id,
          revokedAt: new Date(),
          revocationReason: body.reason ?? null,
        })
        .where(eq(contactAccessGrants.id, grant.id))
        .returning();

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "contact.revoked",
        entityType: "contact_access_grant",
        entityId: grant.id,
        metadata: { reason: body.reason ?? null },
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    return reply.code(200).send({ grant: updated });
  });
}
