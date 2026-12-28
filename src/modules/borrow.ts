import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/index.js";
import {
  auditEvents,
  borrowEvents,
  borrowRequests,
  contactAccessGrants,
  lendDetails,
  listings,
  reports,
  users,
} from "../db/schema.js";
import { createAuthGuards } from "../lib/authz.js";
import { AppError } from "../lib/errors.js";
import { runIdempotent } from "../lib/idempotency.js";
import { enqueueEmailJob, type OutboxWorker } from "../lib/outbox.js";
import { hashIp } from "../lib/security.js";
import { isoDateSchema, paginationQuerySchema, shortIdSchema, uuidSchema } from "../lib/validation.js";

export const CASH_DISCLAIMER =
  "Agreed rental/deposit amounts are recorded for mutual reference only. ShareHub does not collect, hold, or guarantee cash payments.";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const createBorrowBodySchema = z
  .object({
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    message: z.string().trim().max(500).optional(),
  })
  .strict();

const decisionBodySchema = z
  .object({
    decisionNote: z.string().trim().max(300).optional(),
  })
  .strict();

const confirmHandoverBodySchema = z
  .object({
    cashReceived: z.boolean().optional(),
  })
  .strict();

const confirmReturnBodySchema = z
  .object({
    depositReturned: z.boolean().optional(),
  })
  .strict();

const disputeBodySchema = z
  .object({
    reason: z
      .enum(["scam", "spam", "prohibited_item", "harassment", "fake_listing", "privacy_leak", "dispute", "other"])
      .default("dispute"),
    details: z.string().trim().min(10).max(1500),
  })
  .strict();

const availabilityQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});

const listBorrowQuerySchema = paginationQuerySchema.extend({
  role: z.enum(["borrower", "owner"]),
  status: z
    .enum([
      "pending",
      "approved",
      "rejected",
      "cancelled",
      "handover_pending",
      "active",
      "return_pending",
      "completed",
      "disputed",
    ])
    .optional(),
});

function diffDays(startIso: string, endIso: string): number {
  const s = Date.parse(`${startIso}T00:00:00Z`);
  const e = Date.parse(`${endIso}T00:00:00Z`);
  return Math.round((e - s) / DAY_MS);
}

function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function endOfUtcDayPlus(isoDate: string, daysToAdd: number): Date {
  return new Date(Date.parse(`${isoDate}T23:59:59Z`) + daysToAdd * DAY_MS);
}

function toBorrowDto(row: typeof borrowRequests.$inferSelect) {
  return {
    id: row.id,
    listingId: row.listingId,
    ownerId: row.ownerId,
    borrowerId: row.borrowerId,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status,
    message: row.message,
    agreedRentPaise: Number(row.agreedRentPaise),
    agreedDepositPaise: Number(row.agreedDepositPaise),
    decisionNote: row.decisionNote,
    decidedAt: row.decidedAt,
    handoverOwnerConfirmedAt: row.handoverOwnerConfirmedAt,
    handoverBorrowerConfirmedAt: row.handoverBorrowerConfirmedAt,
    cashReceivedOwnerConfirmedAt: row.cashReceivedOwnerConfirmedAt,
    returnOwnerConfirmedAt: row.returnOwnerConfirmedAt,
    returnBorrowerConfirmedAt: row.returnBorrowerConfirmedAt,
    depositReturnedOwnerConfirmedAt: row.depositReturnedOwnerConfirmedAt,
    depositReturnedBorrowerConfirmedAt: row.depositReturnedBorrowerConfirmedAt,
    stateDeadlineAt: row.stateDeadlineAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    cashDisclaimer: CASH_DISCLAIMER,
  };
}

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

async function activateBilateralContactGrantsTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  params: { borrowRequestId: string; ownerId: string; borrowerId: string; grantedBy: string },
): Promise<void> {
  const now = new Date();
  const pairs: Array<[string, string]> = [
    [params.ownerId, params.borrowerId],
    [params.borrowerId, params.ownerId],
  ];
  for (const [grantorId, granteeId] of pairs) {
    await tx
      .insert(contactAccessGrants)
      .values({
        contextType: "borrow_request",
        contextId: params.borrowRequestId,
        grantorId,
        granteeId,
        status: "active",
        grantedBy: params.grantedBy,
        grantedAt: now,
        expiresAt: null, // expires 7 d post-completion or 24 h post-cancel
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
          grantedBy: params.grantedBy,
          grantedAt: now,
          expiresAt: null,
          revokedAt: null,
          revokedBy: null,
          revocationReason: null,
        },
      });
  }
}

async function setContactGrantExpiryTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  borrowRequestId: string,
  expiresAt: Date,
): Promise<void> {
  await tx
    .update(contactAccessGrants)
    .set({ expiresAt })
    .where(
      and(
        eq(contactAccessGrants.contextType, "borrow_request"),
        eq(contactAccessGrants.contextId, borrowRequestId),
        eq(contactAccessGrants.status, "active"),
      ),
    );
}

/**
 * Automated Borrow timeout & escalation sweep (invoked by worker / tests):
 * - pending past deadline or start_date -> auto-cancelled
 * - approved with no handover past start_date + 1d -> auto-cancelled (frees slot)
 * - handover_pending 1-sided past 48 h -> auto-disputed (creates report)
 * - return_pending 1-sided past 5 d -> auto-disputed (creates report)
 * - active overdue past end_date + 1d -> reminder email only (NEVER auto-completes!)
 */
export async function runBorrowTimeoutSweep(db: Database): Promise<{
  cancelledPending: number;
  cancelledApproved: number;
  disputedHandover: number;
  disputedReturn: number;
  remindedOverdue: number;
}> {
  const counts = {
    cancelledPending: 0,
    cancelledApproved: 0,
    disputedHandover: 0,
    disputedReturn: 0,
    remindedOverdue: 0,
  };

  await db.transaction(async (tx) => {
    const due = await tx.execute<{
      id: string;
      owner_id: string;
      borrower_id: string;
      status: string;
      start_date: string;
    }>(sql`
      SELECT id, owner_id, borrower_id, status, start_date
      FROM borrow_requests
      WHERE (
        (status = 'pending' AND (state_deadline_at <= now() OR start_date < CURRENT_DATE))
        OR (status IN ('approved', 'handover_pending', 'return_pending', 'active') AND state_deadline_at <= now())
      )
      ORDER BY state_deadline_at ASC NULLS LAST
      LIMIT 50
      FOR UPDATE SKIP LOCKED
    `);

    for (const row of due.rows) {
      const parties = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(inArray(users.id, [row.owner_id, row.borrower_id]));
      const ownerEmail = parties.find((p) => p.id === row.owner_id)?.email;
      const borrowerEmail = parties.find((p) => p.id === row.borrower_id)?.email;

      if (row.status === "pending") {
        await tx
          .update(borrowRequests)
          .set({
            status: "cancelled",
            decisionNote: "Request expired before owner response.",
            stateDeadlineAt: null,
          })
          .where(eq(borrowRequests.id, row.id));
        await tx.insert(borrowEvents).values({
          borrowRequestId: row.id,
          fromStatus: "pending",
          toStatus: "cancelled",
          eventType: "timeout_cancelled",
          note: "Request expired automatically.",
        });
        if (borrowerEmail) {
          await enqueueEmailJob(tx, {
            userId: row.borrower_id,
            recipientEmail: borrowerEmail,
            template: "generic_notice",
            dedupeKey: `borrow:${row.id}:pending_expired`,
            payload: {
              subject: "ShareHub borrow request expired",
              message: "Your borrow request expired before the owner responded.",
            },
          });
        }
        counts.cancelledPending++;
      } else if (row.status === "approved") {
        await tx
          .update(borrowRequests)
          .set({
            status: "cancelled",
            decisionNote: "Cancelled automatically because handover was not started in time.",
            stateDeadlineAt: null,
          })
          .where(eq(borrowRequests.id, row.id));
        await setContactGrantExpiryTx(tx, row.id, new Date(Date.now() + DAY_MS));
        await tx.insert(borrowEvents).values({
          borrowRequestId: row.id,
          fromStatus: "approved",
          toStatus: "cancelled",
          eventType: "timeout_cancelled",
          note: "No handover started by deadline.",
        });
        for (const [uid, email] of [
          [row.owner_id, ownerEmail],
          [row.borrower_id, borrowerEmail],
        ] as const) {
          if (email) {
            await enqueueEmailJob(tx, {
              userId: uid,
              recipientEmail: email,
              template: "generic_notice",
              dedupeKey: `borrow:${row.id}:approved_expired:${uid}`,
              payload: {
                subject: "ShareHub booking cancelled (no handover)",
                message: "Your approved booking was cancelled because handover did not start in time.",
              },
            });
          }
        }
        counts.cancelledApproved++;
      } else if (row.status === "handover_pending" || row.status === "return_pending") {
        const fromStatus = row.status as "handover_pending" | "return_pending";
        await tx
          .update(borrowRequests)
          .set({ status: "disputed", stateDeadlineAt: null })
          .where(eq(borrowRequests.id, row.id));
        await tx
          .insert(reports)
          .values({
            reporterId: row.owner_id,
            targetType: "borrow_request",
            targetId: row.id,
            reason: "dispute",
            details: `Automatic escalation: ${fromStatus} remained one-sided past deadline.`,
          })
          .onConflictDoNothing();
        await tx.insert(borrowEvents).values({
          borrowRequestId: row.id,
          fromStatus,
          toStatus: "disputed",
          eventType: "disputed",
          note: `Escalated automatically from ${fromStatus} timeout.`,
        });
        for (const [uid, email] of [
          [row.owner_id, ownerEmail],
          [row.borrower_id, borrowerEmail],
        ] as const) {
          if (email) {
            await enqueueEmailJob(tx, {
              userId: uid,
              recipientEmail: email,
              template: "generic_notice",
              dedupeKey: `borrow:${row.id}:${fromStatus}_escalated:${uid}`,
              payload: {
                subject: "ShareHub booking escalated for review",
                message: "A one-sided handover/return confirmation timed out and was escalated to moderators.",
              },
            });
          }
        }
        if (fromStatus === "handover_pending") counts.disputedHandover++;
        else counts.disputedReturn++;
      } else if (row.status === "active") {
        // Active overdue NEVER auto-completes; send reminder & snooze 24 h.
        await tx
          .update(borrowRequests)
          .set({ stateDeadlineAt: new Date(Date.now() + DAY_MS) })
          .where(eq(borrowRequests.id, row.id));
        for (const [uid, email] of [
          [row.owner_id, ownerEmail],
          [row.borrower_id, borrowerEmail],
        ] as const) {
          if (email) {
            await enqueueEmailJob(tx, {
              userId: uid,
              recipientEmail: email,
              template: "generic_notice",
              payload: {
                subject: "Reminder: ShareHub item return overdue",
                message: "An active borrow has passed its scheduled return date. Please coordinate return and confirm in ShareHub.",
              },
            });
          }
        }
        counts.remindedOverdue++;
      }
    }
  });

  return counts;
}

export interface BorrowModuleDeps {
  db: Database;
  config: AppConfig;
  outboxWorker: OutboxWorker;
}

export function registerBorrowRoutes(app: FastifyInstance, deps: BorrowModuleDeps): void {
  const { db, config, outboxWorker } = deps;
  const { requireAuth } = createAuthGuards(db, config);

  const clientIpHash = (ip: string | undefined) => hashIp(config.IP_HASH_SALT, ip);

  // GET /api/v1/listings/:shortId/availability (dates ONLY — zero borrower PII)
  app.get("/api/v1/listings/:shortId/availability", async (request, reply) => {
    const params = z.object({ shortId: shortIdSchema }).parse(request.params);
    const query = availabilityQuerySchema.parse(request.query);

    const [listing] = await db
      .select({ id: listings.id, kind: listings.kind, status: listings.status, deletedAt: listings.deletedAt })
      .from(listings)
      .where(eq(listings.shortId, params.shortId))
      .limit(1);

    if (!listing || listing.kind !== "lend" || listing.status !== "active" || listing.deletedAt !== null) {
      throw new AppError(404, "NOT_FOUND", "Borrowable listing not found.");
    }

    const fromDate = query.from ?? todayIsoUtc();
    const toDate = query.to ?? new Date(Date.now() + 180 * DAY_MS).toISOString().slice(0, 10);
    if (toDate <= fromDate) {
      throw new AppError(400, "VALIDATION_ERROR", "to date must be after from date.");
    }

    const rows = await db.execute<{ start_date: string; end_date: string }>(sql`
      SELECT start_date, end_date
      FROM borrow_requests
      WHERE listing_id = ${listing.id}::uuid
        AND status IN ('approved', 'handover_pending', 'active', 'return_pending', 'disputed')
        AND booking_range && daterange(${fromDate}::date, ${toDate}::date, '[)')
      ORDER BY start_date ASC
    `);

    reply.header("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    return {
      blockedRanges: rows.rows.map((r) => ({
        startDate: r.start_date,
        endDate: r.end_date,
      })),
    };
  });

  // POST /api/v1/listings/:shortId/borrow-requests
  app.post("/api/v1/listings/:shortId/borrow-requests", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ shortId: shortIdSchema }).parse(request.params);
    const body = createBorrowBodySchema.parse(request.body);
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/listings/${params.shortId}/borrow-requests`,
        requestBody: request.body,
      },
      async () => {
        if (body.endDate <= body.startDate) {
          throw new AppError(400, "VALIDATION_ERROR", "endDate must be after startDate.");
        }
        if (body.startDate < todayIsoUtc()) {
          throw new AppError(400, "VALIDATION_ERROR", "startDate must be today or later.");
        }

        const rows = await db
          .select({
            id: listings.id,
            ownerId: listings.ownerId,
            kind: listings.kind,
            status: listings.status,
            deletedAt: listings.deletedAt,
            rentPerDayPaise: lendDetails.rentPerDayPaise,
            depositPaise: lendDetails.depositPaise,
            minBorrowDays: lendDetails.minBorrowDays,
            maxBorrowDays: lendDetails.maxBorrowDays,
          })
          .from(listings)
          .innerJoin(lendDetails, eq(lendDetails.listingId, listings.id))
          .where(eq(listings.shortId, params.shortId))
          .limit(1);

        const listing = rows[0];
        if (!listing || listing.kind !== "lend" || listing.status !== "active" || listing.deletedAt !== null) {
          throw new AppError(404, "NOT_FOUND", "Borrowable listing not found.");
        }
        if (listing.ownerId === authUser.id) {
          throw new AppError(400, "VALIDATION_ERROR", "You cannot borrow your own item.");
        }

        const days = diffDays(body.startDate, body.endDate);
        if (days < listing.minBorrowDays || days > listing.maxBorrowDays) {
          throw new AppError(
            400,
            "VALIDATION_ERROR",
            `Borrow duration must be between ${listing.minBorrowDays} and ${listing.maxBorrowDays} days.`,
          );
        }

        // Fast availability pre-check against already-booked ranges (EXCLUDE USING gist remains the final DB guard).
        const conflict = await db.execute<{ id: string }>(sql`
          SELECT id
          FROM borrow_requests
          WHERE listing_id = ${listing.id}::uuid
            AND status IN ('approved', 'handover_pending', 'active', 'return_pending', 'disputed')
            AND booking_range && daterange(${body.startDate}::date, ${body.endDate}::date, '[)')
          LIMIT 1
        `);
        if (conflict.rows.length > 0) {
          throw new AppError(
            409,
            "BOOKING_CONFLICT",
            "Selected dates overlap with an existing booking.",
          );
        }

        const agreedRentPaise = listing.rentPerDayPaise * BigInt(days);
        const agreedDepositPaise = listing.depositPaise;
        const fortyEightHours = new Date(Date.now() + 48 * HOUR_MS);
        const startLimit = endOfUtcDayPlus(body.startDate, 0);
        const stateDeadlineAt = fortyEightHours < startLimit ? fortyEightHours : startLimit;

        const created = await db.transaction(async (tx) => {
          const [req] = await tx
            .insert(borrowRequests)
            .values({
              listingId: listing.id,
              ownerId: listing.ownerId,
              borrowerId: authUser.id,
              startDate: body.startDate,
              endDate: body.endDate,
              status: "pending",
              message: body.message ?? null,
              agreedRentPaise,
              agreedDepositPaise,
              stateDeadlineAt,
            })
            .returning();

          await tx.insert(borrowEvents).values({
            borrowRequestId: req!.id,
            actorId: authUser.id,
            actorRole: authUser.role,
            fromStatus: null,
            toStatus: "pending",
            eventType: "created",
            note: body.message ?? null,
          });

          const [ownerUser] = await tx
            .select({ email: users.email })
            .from(users)
            .where(eq(users.id, listing.ownerId))
            .limit(1);

          if (ownerUser) {
            await enqueueEmailJob(tx, {
              userId: listing.ownerId,
              recipientEmail: ownerUser.email,
              template: "generic_notice",
              dedupeKey: `borrow:${req!.id}:created`,
              payload: {
                subject: "New ShareHub borrow request",
                message: `Someone requested to borrow your item (${body.startDate} to ${body.endDate}). Log in to approve or reject.`,
              },
            });
          }

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "borrow.requested",
            entityType: "borrow_request",
            entityId: req!.id,
            ipHash,
            requestId: request.id,
          });

          return req!;
        });

        void outboxWorker.triggerPoll();
        return { statusCode: 201, body: { request: toBorrowDto(created) } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // GET /api/v1/borrow-requests
  app.get("/api/v1/borrow-requests", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const q = listBorrowQuerySchema.parse(request.query);
    const cursor = decodeCursor(q.cursor);

    const roleCol = q.role === "owner" ? borrowRequests.ownerId : borrowRequests.borrowerId;
    const parts = [sql`${roleCol} = ${authUser.id}::uuid`];
    if (q.status) parts.push(sql`${borrowRequests.status} = ${q.status}::borrow_status`);
    if (cursor) {
      parts.push(
        sql`(${borrowRequests.createdAt} < ${cursor.ts}::timestamptz OR (${borrowRequests.createdAt} = ${cursor.ts}::timestamptz AND ${borrowRequests.id} < ${cursor.id}::uuid))`,
      );
    }

    const rows = await db
      .select()
      .from(borrowRequests)
      .where(and(...parts))
      .orderBy(desc(borrowRequests.createdAt), desc(borrowRequests.id))
      .limit(q.limit + 1);

    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];

    reply.header("Cache-Control", "private, no-store");
    return {
      data: page.map(toBorrowDto),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
    };
  });

  // GET /api/v1/borrow-requests/:id
  app.get("/api/v1/borrow-requests/:id", async (request, reply) => {
    const authUser = await requireAuth(request, reply, {
      allowRestricted: true,
      requireVerified: true,
    });
    const params = z.object({ id: uuidSchema }).parse(request.params);

    const [row] = await db
      .select()
      .from(borrowRequests)
      .where(eq(borrowRequests.id, params.id))
      .limit(1);

    const isParty = row && (row.ownerId === authUser.id || row.borrowerId === authUser.id);
    const isMod = authUser.role === "moderator" || authUser.role === "admin";
    if (!row || (!isParty && !isMod)) {
      throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
    }

    const events = await db
      .select({
        id: borrowEvents.id,
        actorId: borrowEvents.actorId,
        fromStatus: borrowEvents.fromStatus,
        toStatus: borrowEvents.toStatus,
        eventType: borrowEvents.eventType,
        note: borrowEvents.note,
        createdAt: borrowEvents.createdAt,
      })
      .from(borrowEvents)
      .where(eq(borrowEvents.borrowRequestId, row.id))
      .orderBy(asc(borrowEvents.createdAt));

    let contactGrantId: string | null = null;
    if (isParty) {
      const grants = await db
        .select({ id: contactAccessGrants.id, expiresAt: contactAccessGrants.expiresAt })
        .from(contactAccessGrants)
        .where(
          and(
            eq(contactAccessGrants.contextType, "borrow_request"),
            eq(contactAccessGrants.contextId, row.id),
            eq(contactAccessGrants.granteeId, authUser.id),
            eq(contactAccessGrants.status, "active"),
          ),
        )
        .limit(1);
      const g = grants[0];
      if (g && (!g.expiresAt || g.expiresAt > new Date())) {
        contactGrantId = g.id;
      }
    }

    reply.header("Cache-Control", "private, no-store");
    return { request: toBorrowDto(row), events, contactGrantId };
  });

  // POST /api/v1/borrow-requests/:id/approve
  app.post("/api/v1/borrow-requests/:id/approve", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = decisionBodySchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/borrow-requests/${params.id}/approve`,
        requestBody: request.body ?? {},
      },
      async () => {
        const updated = await db.transaction(async (tx) => {
          // Lock the request's listing first so concurrent approvals on the same item
          // serialize deterministically (prevents row-lock vs GiST deadlocks: 40P01).
          const [meta] = await tx
            .select({ listingId: borrowRequests.listingId, ownerId: borrowRequests.ownerId })
            .from(borrowRequests)
            .where(eq(borrowRequests.id, params.id))
            .limit(1);
          if (!meta || meta.ownerId !== authUser.id) {
            throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
          }

          const [listing] = await tx
            .select({ status: listings.status, deletedAt: listings.deletedAt })
            .from(listings)
            .where(eq(listings.id, meta.listingId))
            .limit(1)
            .for("update");
          if (!listing || listing.status !== "active" || listing.deletedAt !== null) {
            throw new AppError(409, "INVALID_STATE_TRANSITION", "Listing is no longer active.");
          }

          const locked = await tx
            .select()
            .from(borrowRequests)
            .where(eq(borrowRequests.id, params.id))
            .limit(1)
            .for("update");
          const row = locked[0];
          if (!row || row.ownerId !== authUser.id) {
            throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
          }
          if (row.status !== "pending") {
            throw new AppError(
              409,
              "INVALID_STATE_TRANSITION",
              `Cannot approve request in status '${row.status}'.`,
            );
          }

          // PostgreSQL EXCLUDE USING gist (borrow_no_overlap) raises 23P01 on concurrent overlap!
          const [approved] = await tx
            .update(borrowRequests)
            .set({
              status: "approved",
              decisionNote: body.decisionNote ?? null,
              decidedAt: new Date(),
              stateDeadlineAt: endOfUtcDayPlus(row.startDate, 1),
            })
            .where(eq(borrowRequests.id, row.id))
            .returning();

          // Auto-reject competing overlapping pending requests per provisional policy.
          const competing = await tx.execute<{ id: string; borrower_id: string }>(sql`
            UPDATE borrow_requests
            SET
              status = 'rejected',
              decision_note = 'Selected dates were approved for another borrower.',
              decided_at = now(),
              state_deadline_at = NULL
            WHERE listing_id = ${row.listingId}::uuid
              AND id <> ${row.id}::uuid
              AND status = 'pending'
              AND booking_range && daterange(${row.startDate}::date, ${row.endDate}::date, '[)')
            RETURNING id, borrower_id
          `);

          if (competing.rows.length > 0) {
            const competingBorrowerIds = Array.from(
              new Set(competing.rows.map((c) => c.borrower_id)),
            );
            const competingUsers = await tx
              .select({ id: users.id, email: users.email })
              .from(users)
              .where(inArray(users.id, competingBorrowerIds));
            const emailById = new Map(competingUsers.map((u) => [u.id, u.email]));

            for (const comp of competing.rows) {
              await tx.insert(borrowEvents).values({
                borrowRequestId: comp.id,
                actorId: authUser.id,
                actorRole: authUser.role,
                fromStatus: "pending",
                toStatus: "rejected",
                eventType: "auto_rejected_overlap",
                note: "Selected dates were approved for another borrower.",
              });
              const bEmail = emailById.get(comp.borrower_id);
              if (bEmail) {
                await enqueueEmailJob(tx, {
                  userId: comp.borrower_id,
                  recipientEmail: bEmail,
                  template: "generic_notice",
                  dedupeKey: `borrow:${comp.id}:auto_rejected`,
                  payload: {
                    subject: "ShareHub borrow request update",
                    message: "The dates you requested were approved for another borrower.",
                  },
                });
              }
            }
          }

          await activateBilateralContactGrantsTx(tx, {
            borrowRequestId: row.id,
            ownerId: row.ownerId,
            borrowerId: row.borrowerId,
            grantedBy: authUser.id,
          });

          await tx.insert(borrowEvents).values({
            borrowRequestId: row.id,
            actorId: authUser.id,
            actorRole: authUser.role,
            fromStatus: "pending",
            toStatus: "approved",
            eventType: "approved",
            note: body.decisionNote ?? null,
          });

          const [borrowerUser] = await tx
            .select({ email: users.email })
            .from(users)
            .where(eq(users.id, row.borrowerId))
            .limit(1);
          if (borrowerUser) {
            await enqueueEmailJob(tx, {
              userId: row.borrowerId,
              recipientEmail: borrowerUser.email,
              template: "generic_notice",
              dedupeKey: `borrow:${row.id}:approved`,
              payload: {
                subject: "ShareHub borrow request approved!",
                message: `Your borrow request (${row.startDate} to ${row.endDate}) was approved. Log in to view contact details and arrange handover.`,
              },
            });
          }

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "borrow.approved",
            entityType: "borrow_request",
            entityId: row.id,
            ipHash,
            requestId: request.id,
          });

          return approved!;
        });

        void outboxWorker.triggerPoll();
        return { statusCode: 200, body: { request: toBorrowDto(updated) } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // POST /api/v1/borrow-requests/:id/reject
  app.post("/api/v1/borrow-requests/:id/reject", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = decisionBodySchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(borrowRequests)
        .where(eq(borrowRequests.id, params.id))
        .limit(1)
        .for("update");
      if (!row || row.ownerId !== authUser.id) {
        throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
      }
      if (row.status !== "pending") {
        throw new AppError(
          409,
          "INVALID_STATE_TRANSITION",
          `Cannot reject request in status '${row.status}'.`,
        );
      }

      const [res] = await tx
        .update(borrowRequests)
        .set({
          status: "rejected",
          decisionNote: body.decisionNote ?? null,
          decidedAt: new Date(),
          stateDeadlineAt: null,
        })
        .where(eq(borrowRequests.id, row.id))
        .returning();

      await tx.insert(borrowEvents).values({
        borrowRequestId: row.id,
        actorId: authUser.id,
        actorRole: authUser.role,
        fromStatus: "pending",
        toStatus: "rejected",
        eventType: "rejected",
        note: body.decisionNote ?? null,
      });

      const [borrowerUser] = await tx
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, row.borrowerId))
        .limit(1);
      if (borrowerUser) {
        await enqueueEmailJob(tx, {
          userId: row.borrowerId,
          recipientEmail: borrowerUser.email,
          template: "generic_notice",
          dedupeKey: `borrow:${row.id}:rejected`,
          payload: {
            subject: "ShareHub borrow request declined",
            message: "Your borrow request was declined by the owner.",
          },
        });
      }

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "borrow.rejected",
        entityType: "borrow_request",
        entityId: row.id,
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    void outboxWorker.triggerPoll();
    return reply.code(200).send({ request: toBorrowDto(updated) });
  });

  // POST /api/v1/borrow-requests/:id/cancel
  app.post("/api/v1/borrow-requests/:id/cancel", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = decisionBodySchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(borrowRequests)
        .where(eq(borrowRequests.id, params.id))
        .limit(1)
        .for("update");
      if (!row || (row.ownerId !== authUser.id && row.borrowerId !== authUser.id)) {
        throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
      }

      const isBorrower = row.borrowerId === authUser.id;
      const allowed =
        (row.status === "pending" && isBorrower) || row.status === "approved";
      if (!allowed) {
        throw new AppError(
          409,
          "INVALID_STATE_TRANSITION",
          `Cannot cancel request in status '${row.status}'. Escalate to dispute if needed.`,
        );
      }

      const [res] = await tx
        .update(borrowRequests)
        .set({
          status: "cancelled",
          decisionNote: body.decisionNote ?? null,
          stateDeadlineAt: null,
        })
        .where(eq(borrowRequests.id, row.id))
        .returning();

      if (row.status === "approved") {
        await setContactGrantExpiryTx(tx, row.id, new Date(Date.now() + DAY_MS));
      }

      await tx.insert(borrowEvents).values({
        borrowRequestId: row.id,
        actorId: authUser.id,
        actorRole: authUser.role,
        fromStatus: row.status,
        toStatus: "cancelled",
        eventType: "cancelled",
        note: body.decisionNote ?? null,
      });

      const otherUserId = isBorrower ? row.ownerId : row.borrowerId;
      const [otherUser] = await tx
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, otherUserId))
        .limit(1);
      if (otherUser) {
        await enqueueEmailJob(tx, {
          userId: otherUserId,
          recipientEmail: otherUser.email,
          template: "generic_notice",
          dedupeKey: `borrow:${row.id}:cancelled`,
          payload: {
            subject: "ShareHub borrow request cancelled",
            message: "A borrow request or booking was cancelled by the other party.",
          },
        });
      }

      await tx.insert(auditEvents).values({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: "borrow.cancelled",
        entityType: "borrow_request",
        entityId: row.id,
        ipHash,
        requestId: request.id,
      });

      return res!;
    });

    void outboxWorker.triggerPoll();
    return reply.code(200).send({ request: toBorrowDto(updated) });
  });

  // POST /api/v1/borrow-requests/:id/confirm-handover
  app.post("/api/v1/borrow-requests/:id/confirm-handover", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = confirmHandoverBodySchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/borrow-requests/${params.id}/confirm-handover`,
        requestBody: request.body ?? {},
      },
      async () => {
        const updated = await db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(borrowRequests)
            .where(eq(borrowRequests.id, params.id))
            .limit(1)
            .for("update");
          if (!row || (row.ownerId !== authUser.id && row.borrowerId !== authUser.id)) {
            throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
          }

          if (row.status === "active") {
            return row; // idempotent replay after both already confirmed
          }
          if (row.status !== "approved" && row.status !== "handover_pending") {
            throw new AppError(
              409,
              "INVALID_STATE_TRANSITION",
              `Cannot confirm handover in status '${row.status}'.`,
            );
          }

          const now = new Date();
          const isOwner = row.ownerId === authUser.id;
          const nextOwnerConfirmed = isOwner
            ? (row.handoverOwnerConfirmedAt ?? now)
            : row.handoverOwnerConfirmedAt;
          const nextBorrowerConfirmed = !isOwner
            ? (row.handoverBorrowerConfirmedAt ?? now)
            : row.handoverBorrowerConfirmedAt;
          const nextCashConfirmed =
            isOwner && body.cashReceived
              ? (row.cashReceivedOwnerConfirmedAt ?? now)
              : row.cashReceivedOwnerConfirmedAt;

          const bothConfirmed =
            nextOwnerConfirmed !== null && nextBorrowerConfirmed !== null;
          const nextStatus = bothConfirmed ? "active" : "handover_pending";
          const nextDeadline = bothConfirmed
            ? endOfUtcDayPlus(row.endDate, 1)
            : (row.stateDeadlineAt && row.status === "handover_pending"
                ? row.stateDeadlineAt
                : new Date(now.getTime() + 48 * HOUR_MS));

          const [res] = await tx
            .update(borrowRequests)
            .set({
              handoverOwnerConfirmedAt: nextOwnerConfirmed,
              handoverBorrowerConfirmedAt: nextBorrowerConfirmed,
              cashReceivedOwnerConfirmedAt: nextCashConfirmed,
              status: nextStatus,
              stateDeadlineAt: nextDeadline,
            })
            .where(eq(borrowRequests.id, row.id))
            .returning();

          if (nextStatus !== row.status || (isOwner && !row.handoverOwnerConfirmedAt) || (!isOwner && !row.handoverBorrowerConfirmedAt)) {
            await tx.insert(borrowEvents).values({
              borrowRequestId: row.id,
              actorId: authUser.id,
              actorRole: authUser.role,
              fromStatus: row.status,
              toStatus: nextStatus,
              eventType: "handover_confirmed",
              metadata: { cashReceived: Boolean(isOwner && body.cashReceived) },
            });
            await tx.insert(auditEvents).values({
              actorId: authUser.id,
              actorRole: authUser.role,
              action: bothConfirmed ? "borrow.activated" : "borrow.handover_confirmed",
              entityType: "borrow_request",
              entityId: row.id,
              ipHash,
              requestId: request.id,
            });
          }

          return res!;
        });

        return { statusCode: 200, body: { request: toBorrowDto(updated) } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // POST /api/v1/borrow-requests/:id/confirm-return
  app.post("/api/v1/borrow-requests/:id/confirm-return", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = confirmReturnBodySchema.parse(request.body ?? {});
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/borrow-requests/${params.id}/confirm-return`,
        requestBody: request.body ?? {},
      },
      async () => {
        const updated = await db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(borrowRequests)
            .where(eq(borrowRequests.id, params.id))
            .limit(1)
            .for("update");
          if (!row || (row.ownerId !== authUser.id && row.borrowerId !== authUser.id)) {
            throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
          }

          if (row.status === "completed") {
            return row; // idempotent replay — never double-increments trust counters!
          }
          if (row.status !== "active" && row.status !== "return_pending") {
            throw new AppError(
              409,
              "INVALID_STATE_TRANSITION",
              `Cannot confirm return in status '${row.status}'.`,
            );
          }

          const now = new Date();
          const isOwner = row.ownerId === authUser.id;
          const nextOwnerRet = isOwner
            ? (row.returnOwnerConfirmedAt ?? now)
            : row.returnOwnerConfirmedAt;
          const nextBorrowerRet = !isOwner
            ? (row.returnBorrowerConfirmedAt ?? now)
            : row.returnBorrowerConfirmedAt;
          const nextDepOwner =
            isOwner && body.depositReturned
              ? (row.depositReturnedOwnerConfirmedAt ?? now)
              : row.depositReturnedOwnerConfirmedAt;
          const nextDepBorrower =
            !isOwner && body.depositReturned
              ? (row.depositReturnedBorrowerConfirmedAt ?? now)
              : row.depositReturnedBorrowerConfirmedAt;

          const bothConfirmed = nextOwnerRet !== null && nextBorrowerRet !== null;
          const nextStatus = bothConfirmed ? "completed" : "return_pending";
          const nextDeadline = bothConfirmed
            ? null
            : (row.stateDeadlineAt && row.status === "return_pending"
                ? row.stateDeadlineAt
                : new Date(now.getTime() + 5 * DAY_MS));

          const [res] = await tx
            .update(borrowRequests)
            .set({
              returnOwnerConfirmedAt: nextOwnerRet,
              returnBorrowerConfirmedAt: nextBorrowerRet,
              depositReturnedOwnerConfirmedAt: nextDepOwner,
              depositReturnedBorrowerConfirmedAt: nextDepBorrower,
              status: nextStatus,
              stateDeadlineAt: nextDeadline,
              ...(bothConfirmed ? { completedAt: now } : {}),
            })
            .where(eq(borrowRequests.id, row.id))
            .returning();

          if (bothConfirmed) {
            await tx
              .update(users)
              .set({ completedBorrowsCount: sql`${users.completedBorrowsCount} + 1` })
              .where(inArray(users.id, [row.ownerId, row.borrowerId]));
            await setContactGrantExpiryTx(tx, row.id, new Date(now.getTime() + 7 * DAY_MS));
          }

          if (nextStatus !== row.status || (isOwner && !row.returnOwnerConfirmedAt) || (!isOwner && !row.returnBorrowerConfirmedAt)) {
            await tx.insert(borrowEvents).values({
              borrowRequestId: row.id,
              actorId: authUser.id,
              actorRole: authUser.role,
              fromStatus: row.status,
              toStatus: nextStatus,
              eventType: "return_confirmed",
              metadata: { depositReturned: Boolean(body.depositReturned) },
            });
            await tx.insert(auditEvents).values({
              actorId: authUser.id,
              actorRole: authUser.role,
              action: bothConfirmed ? "borrow.completed" : "borrow.return_confirmed",
              entityType: "borrow_request",
              entityId: row.id,
              ipHash,
              requestId: request.id,
            });
          }

          return res!;
        });

        return { statusCode: 200, body: { request: toBorrowDto(updated) } };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });

  // POST /api/v1/borrow-requests/:id/dispute
  app.post("/api/v1/borrow-requests/:id/dispute", async (request, reply) => {
    const authUser = await requireAuth(request, reply, { requireVerified: true });
    const params = z.object({ id: uuidSchema }).parse(request.params);
    const body = disputeBodySchema.parse(request.body);
    const ipHash = clientIpHash(request.ip);

    const idemKey = request.headers["idempotency-key"];
    const idem = await runIdempotent(
      db,
      {
        userId: authUser.id,
        rawKey: typeof idemKey === "string" ? idemKey : undefined,
        method: "POST",
        path: `/api/v1/borrow-requests/${params.id}/dispute`,
        requestBody: request.body,
      },
      async () => {
        const result = await db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(borrowRequests)
            .where(eq(borrowRequests.id, params.id))
            .limit(1)
            .for("update");
          if (!row || (row.ownerId !== authUser.id && row.borrowerId !== authUser.id)) {
            throw new AppError(404, "NOT_FOUND", "Borrow request not found.");
          }

          const disputable: string[] = [
            "approved",
            "handover_pending",
            "active",
            "return_pending",
          ];
          if (!disputable.includes(row.status)) {
            throw new AppError(
              409,
              "INVALID_STATE_TRANSITION",
              `Cannot dispute request in status '${row.status}'.`,
            );
          }

          const [updated] = await tx
            .update(borrowRequests)
            .set({ status: "disputed", stateDeadlineAt: null })
            .where(eq(borrowRequests.id, row.id))
            .returning();

          const [report] = await tx
            .insert(reports)
            .values({
              reporterId: authUser.id,
              targetType: "borrow_request",
              targetId: row.id,
              reason: body.reason,
              details: body.details,
            })
            .returning();

          await tx.insert(borrowEvents).values({
            borrowRequestId: row.id,
            actorId: authUser.id,
            actorRole: authUser.role,
            fromStatus: row.status,
            toStatus: "disputed",
            eventType: "disputed",
            note: body.details.slice(0, 300),
          });

          await tx.insert(auditEvents).values({
            actorId: authUser.id,
            actorRole: authUser.role,
            action: "borrow.disputed",
            entityType: "borrow_request",
            entityId: row.id,
            metadata: { reportId: report!.id },
            ipHash,
            requestId: request.id,
          });

          return { updated: updated!, report: report! };
        });

        return {
          statusCode: 201,
          body: { request: toBorrowDto(result.updated), report: result.report },
        };
      },
    );

    return reply.code(idem.statusCode).send(idem.body);
  });
}
