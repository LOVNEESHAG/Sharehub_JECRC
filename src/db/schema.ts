import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  char,
  boolean,
  smallint,
  integer,
  bigint,
  date,
  timestamp,
  jsonb,
  primaryKey,
  customType,
} from "drizzle-orm/pg-core";

const citext = customType<{ data: string }>({
  dataType() {
    return "citext";
  },
});

const daterange = customType<{ data: string }>({
  dataType() {
    return "daterange";
  },
});

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

// Enums
export const userRoleEnum = pgEnum("user_role", [
  "user",
  "support",
  "moderator",
  "admin",
  "super_admin",
]);
export const userStatusEnum = pgEnum("user_status", [
  "active",
  "restricted",
  "suspended",
  "banned",
  "deleted",
]);
export const sessionScopeEnum = pgEnum("session_scope", ["user", "admin"]);
export const reportPriorityEnum = pgEnum("report_priority", [
  "low",
  "medium",
  "high",
  "critical",
]);
export const otpPurposeEnum = pgEnum("otp_purpose", [
  "verify_email",
  "reset_password",
  "change_email",
]);
export const listingKindEnum = pgEnum("listing_kind", [
  "lend",
  "sell",
  "lost",
  "found",
  "wanted",
]);
export const listingStatusEnum = pgEnum("listing_status", [
  "draft",
  "active",
  "paused",
  "completed",
  "expired",
  "hidden",
  "removed",
]);
export const itemConditionEnum = pgEnum("item_condition", [
  "new",
  "like_new",
  "good",
  "fair",
  "poor",
]);
export const uploadStatusEnum = pgEnum("upload_status", [
  "initiated",
  "uploaded",
  "processing",
  "ready",
  "rejected",
  "deleted",
]);
export const borrowStatusEnum = pgEnum("borrow_status", [
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "handover_pending",
  "active",
  "return_pending",
  "completed",
  "disputed",
]);
export const enquiryStatusEnum = pgEnum("enquiry_status", [
  "open",
  "responded",
  "contact_shared",
  "closed",
  "blocked",
]);
export const claimStatusEnum = pgEnum("claim_status", [
  "pending",
  "approved",
  "rejected",
  "withdrawn",
  "disputed",
]);
export const contactContextTypeEnum = pgEnum("contact_context_type", [
  "borrow_request",
  "enquiry",
  "lost_found_claim",
]);
export const contactGrantStatusEnum = pgEnum("contact_grant_status", [
  "requested",
  "active",
  "expired",
  "revoked",
]);
export const targetTypeEnum = pgEnum("target_type", [
  "listing",
  "user",
  "borrow_request",
  "enquiry",
  "claim",
]);
export const reportReasonEnum = pgEnum("report_reason", [
  "scam",
  "spam",
  "prohibited_item",
  "harassment",
  "fake_listing",
  "privacy_leak",
  "dispute",
  "other",
]);
export const reportStatusEnum = pgEnum("report_status", [
  "open",
  "assigned",
  "reviewing",
  "resolved",
  "dismissed",
]);
export const moderationActionTypeEnum = pgEnum("moderation_action_type", [
  "warn",
  "restrict_user",
  "hide_listing",
  "restore_listing",
  "remove_listing",
  "suspend_user",
  "ban_user",
  "reinstate_user",
  "resolve_dispute",
  "redact_content",
]);
export const appealStatusEnum = pgEnum("appeal_status", [
  "open",
  "under_review",
  "upheld",
  "overturned",
]);
export const jobStatusEnum = pgEnum("job_status", [
  "pending",
  "processing",
  "sent",
  "failed",
  "dead",
]);

// Identity & Catalog
export const communities = pgTable("communities", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: varchar("slug", { length: 80 }).notNull().unique(),
  name: varchar("name", { length: 80 }).notNull(),
  city: varchar("city", { length: 60 }).notNull(),
  state: varchar("state", { length: 60 }).notNull(),
  pincode: char("pincode", { length: 6 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const categories = pgTable("categories", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: varchar("slug", { length: 60 }).notNull().unique(),
  name: varchar("name", { length: 60 }).notNull(),
  allowedKinds: listingKindEnum("allowed_kinds").array().notNull(),
  sortOrder: smallint("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: citext("email").notNull().unique(),
  pendingEmail: citext("pending_email"),
  passwordHash: text("password_hash").notNull(),
  displayName: varchar("display_name", { length: 80 }).notNull(),
  phone: char("phone", { length: 10 }),
  phoneVerified: boolean("phone_verified").notNull().default(false),
  defaultCommunityId: uuid("default_community_id").references(() => communities.id, {
    onDelete: "set null",
  }),
  bio: varchar("bio", { length: 300 }),
  role: userRoleEnum("role").notNull().default("user"),
  status: userStatusEnum("status").notNull().default("active"),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  restrictedUntil: timestamp("restricted_until", { withTimezone: true }),
  suspendedUntil: timestamp("suspended_until", { withTimezone: true }),
  failedLoginCount: smallint("failed_login_count").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  completedBorrowsCount: integer("completed_borrows_count").notNull().default(0),
  mfaSecretEncrypted: text("mfa_secret_encrypted"),
  mfaEnabledAt: timestamp("mfa_enabled_at", { withTimezone: true }),
  mfaRecoveryCodesHash: text("mfa_recovery_codes_hash").array(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const sessions = pgTable("sessions", {
  tokenHash: char("token_hash", { length: 64 }).primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  scope: sessionScopeEnum("scope").notNull().default("user"),
  mfaVerifiedAt: timestamp("mfa_verified_at", { withTimezone: true }),
  userAgent: varchar("user_agent", { length: 256 }),
  ipHash: char("ip_hash", { length: 64 }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  absoluteExpiresAt: timestamp("absolute_expires_at", { withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revocationReason: varchar("revocation_reason", { length: 40 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const emailOtps = pgTable("email_otps", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  purpose: otpPurposeEnum("purpose").notNull(),
  targetEmail: citext("target_email").notNull(),
  codeHash: char("code_hash", { length: 64 }).notNull(),
  attempts: smallint("attempts").notNull().default(0),
  maxAttempts: smallint("max_attempts").notNull().default(5),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  requestedIpHash: char("requested_ip_hash", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const listings = pgTable("listings", {
  id: uuid("id").defaultRandom().primaryKey(),
  shortId: varchar("short_id", { length: 10 }).notNull().unique(),
  slug: varchar("slug", { length: 120 }).notNull(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  communityId: uuid("community_id")
    .notNull()
    .references(() => communities.id, { onDelete: "restrict" }),
  categoryId: uuid("category_id")
    .notNull()
    .references(() => categories.id, { onDelete: "restrict" }),
  kind: listingKindEnum("kind").notNull(),
  status: listingStatusEnum("status").notNull().default("active"),
  title: varchar("title", { length: 120 }).notNull(),
  description: text("description").notNull(),
  approxArea: varchar("approx_area", { length: 80 }),
  searchVector: tsvector("search_vector"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const lendDetails = pgTable("lend_details", {
  listingId: uuid("listing_id").primaryKey(),
  kind: listingKindEnum("kind").notNull().default("lend"),
  condition: itemConditionEnum("condition").notNull(),
  rentPerDayPaise: bigint("rent_per_day_paise", { mode: "bigint" }).notNull(),
  depositPaise: bigint("deposit_paise", { mode: "bigint" }).notNull().default(0n),
  minBorrowDays: smallint("min_borrow_days").notNull().default(1),
  maxBorrowDays: smallint("max_borrow_days").notNull().default(30),
  availabilityNotes: varchar("availability_notes", { length: 300 }),
});

export const sellDetails = pgTable("sell_details", {
  listingId: uuid("listing_id").primaryKey(),
  kind: listingKindEnum("kind").notNull().default("sell"),
  condition: itemConditionEnum("condition").notNull(),
  pricePaise: bigint("price_paise", { mode: "bigint" }).notNull(),
  isNegotiable: boolean("is_negotiable").notNull().default(false),
});

export const lostFoundDetails = pgTable("lost_found_details", {
  listingId: uuid("listing_id").primaryKey(),
  kind: listingKindEnum("kind").notNull(),
  eventDate: date("event_date").notNull(),
  claimPrompt: varchar("claim_prompt", { length: 240 }),
});

export const wantedDetails = pgTable("wanted_details", {
  listingId: uuid("listing_id").primaryKey(),
  kind: listingKindEnum("kind").notNull().default("wanted"),
  maxBudgetPaise: bigint("max_budget_paise", { mode: "bigint" }),
  neededByDate: date("needed_by_date"),
  isNegotiable: boolean("is_negotiable").notNull().default(false),
});

export const listingImages = pgTable("listing_images", {
  id: uuid("id").defaultRandom().primaryKey(),
  listingId: uuid("listing_id")
    .notNull()
    .references(() => listings.id, { onDelete: "cascade" }),
  uploadedBy: uuid("uploaded_by")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  status: uploadStatusEnum("status").notNull().default("initiated"),
  declaredMime: varchar("declared_mime", { length: 30 }).notNull(),
  declaredBytes: integer("declared_bytes").notNull(),
  tempObjectKey: varchar("temp_object_key", { length: 220 }).notNull().unique(),
  approvedObjectKey: varchar("approved_object_key", { length: 220 }).unique(),
  detectedMime: varchar("detected_mime", { length: 30 }),
  actualBytes: integer("actual_bytes"),
  sha256Checksum: char("sha256_checksum", { length: 64 }),
  width: smallint("width"),
  height: smallint("height"),
  exifStripped: boolean("exif_stripped").notNull().default(false),
  rejectionReason: varchar("rejection_reason", { length: 120 }),
  sortOrder: smallint("sort_order").notNull().default(0),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  cleanupAfter: timestamp("cleanup_after", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Borrow, Interactions, Contact Grants, Moderation & Audit
export const borrowRequests = pgTable("borrow_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  listingId: uuid("listing_id")
    .notNull()
    .references(() => listings.id, { onDelete: "restrict" }),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  borrowerId: uuid("borrower_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  bookingRange: daterange("booking_range"),
  status: borrowStatusEnum("status").notNull().default("pending"),
  message: varchar("message", { length: 500 }),
  agreedRentPaise: bigint("agreed_rent_paise", { mode: "bigint" }).notNull(),
  agreedDepositPaise: bigint("agreed_deposit_paise", { mode: "bigint" }).notNull(),
  decisionNote: varchar("decision_note", { length: 300 }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  handoverOwnerConfirmedAt: timestamp("handover_owner_confirmed_at", { withTimezone: true }),
  handoverBorrowerConfirmedAt: timestamp("handover_borrower_confirmed_at", { withTimezone: true }),
  cashReceivedOwnerConfirmedAt: timestamp("cash_received_owner_confirmed_at", { withTimezone: true }),
  returnOwnerConfirmedAt: timestamp("return_owner_confirmed_at", { withTimezone: true }),
  returnBorrowerConfirmedAt: timestamp("return_borrower_confirmed_at", { withTimezone: true }),
  depositReturnedOwnerConfirmedAt: timestamp("deposit_returned_owner_confirmed_at", {
    withTimezone: true,
  }),
  depositReturnedBorrowerConfirmedAt: timestamp("deposit_returned_borrower_confirmed_at", {
    withTimezone: true,
  }),
  stateDeadlineAt: timestamp("state_deadline_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const borrowEvents = pgTable("borrow_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  borrowRequestId: uuid("borrow_request_id")
    .notNull()
    .references(() => borrowRequests.id, { onDelete: "restrict" }),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  actorRole: userRoleEnum("actor_role"),
  fromStatus: borrowStatusEnum("from_status"),
  toStatus: borrowStatusEnum("to_status").notNull(),
  eventType: varchar("event_type", { length: 50 }).notNull(),
  note: varchar("note", { length: 400 }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const listingEnquiries = pgTable("listing_enquiries", {
  id: uuid("id").defaultRandom().primaryKey(),
  listingId: uuid("listing_id")
    .notNull()
    .references(() => listings.id, { onDelete: "restrict" }),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  senderId: uuid("sender_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  message: varchar("message", { length: 1000 }).notNull(),
  offeredPricePaise: bigint("offered_price_paise", { mode: "bigint" }),
  status: enquiryStatusEnum("status").notNull().default("open"),
  ownerReply: varchar("owner_reply", { length: 1000 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const lostFoundClaims = pgTable("lost_found_claims", {
  id: uuid("id").defaultRandom().primaryKey(),
  listingId: uuid("listing_id")
    .notNull()
    .references(() => listings.id, { onDelete: "restrict" }),
  listingOwnerId: uuid("listing_owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  claimantId: uuid("claimant_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  proofDetails: text("proof_details").notNull(),
  status: claimStatusEnum("status").notNull().default("pending"),
  reviewerNote: varchar("reviewer_note", { length: 300 }),
  reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const contactAccessGrants = pgTable("contact_access_grants", {
  id: uuid("id").defaultRandom().primaryKey(),
  contextType: contactContextTypeEnum("context_type").notNull(),
  contextId: uuid("context_id").notNull(),
  grantorId: uuid("grantor_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  granteeId: uuid("grantee_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  status: contactGrantStatusEnum("status").notNull().default("requested"),
  grantedBy: uuid("granted_by").references(() => users.id, { onDelete: "set null" }),
  grantedAt: timestamp("granted_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revocationReason: varchar("revocation_reason", { length: 160 }),
  accessCount: integer("access_count").notNull().default(0),
  lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const reports = pgTable("reports", {
  id: uuid("id").defaultRandom().primaryKey(),
  reporterId: uuid("reporter_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  targetType: targetTypeEnum("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  reason: reportReasonEnum("reason").notNull(),
  priority: reportPriorityEnum("priority").notNull().default("medium"),
  details: varchar("details", { length: 1500 }),
  evidenceMetadata: jsonb("evidence_metadata").notNull().default([]),
  status: reportStatusEnum("status").notNull().default("open"),
  assignedModeratorId: uuid("assigned_moderator_id").references(() => users.id, {
    onDelete: "set null",
  }),
  resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
  resolutionNote: varchar("resolution_note", { length: 500 }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const moderationActions = pgTable("moderation_actions", {
  id: uuid("id").defaultRandom().primaryKey(),
  moderatorId: uuid("moderator_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  targetType: targetTypeEnum("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  action: moderationActionTypeEnum("action").notNull(),
  reason: varchar("reason", { length: 500 }).notNull(),
  relatedReportId: uuid("related_report_id").references(() => reports.id, {
    onDelete: "set null",
  }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const appeals = pgTable("appeals", {
  id: uuid("id").defaultRandom().primaryKey(),
  moderationActionId: uuid("moderation_action_id")
    .notNull()
    .references(() => moderationActions.id, { onDelete: "restrict" }),
  appellantId: uuid("appellant_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  reason: varchar("reason", { length: 1500 }).notNull(),
  status: appealStatusEnum("status").notNull().default("open"),
  reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  decisionNote: varchar("decision_note", { length: 500 }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  actorRole: userRoleEnum("actor_role"),
  action: varchar("action", { length: 80 }).notNull(),
  entityType: varchar("entity_type", { length: 40 }).notNull(),
  entityId: uuid("entity_id"),
  metadata: jsonb("metadata").notNull().default({}),
  ipHash: char("ip_hash", { length: 64 }),
  requestId: varchar("request_id", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Infrastructure
export const notificationJobs = pgTable("notification_jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
  eventId: uuid("event_id").notNull().unique().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  recipientEmail: citext("recipient_email").notNull(),
  template: varchar("template", { length: 60 }).notNull(),
  payload: jsonb("payload").notNull(),
  dedupeKey: varchar("dedupe_key", { length: 160 }).unique(),
  status: jobStatusEnum("status").notNull().default("pending"),
  providerUsed: varchar("provider_used", { length: 20 }),
  attempts: smallint("attempts").notNull().default(0),
  maxAttempts: smallint("max_attempts").notNull().default(5),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  lastError: varchar("last_error", { length: 400 }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: varchar("key", { length: 64 }).notNull(),
    method: varchar("method", { length: 10 }).notNull(),
    path: varchar("path", { length: 160 }).notNull(),
    requestHash: char("request_hash", { length: 64 }).notNull(),
    responseStatus: smallint("response_status"),
    responseBody: jsonb("response_body"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key, table.method, table.path] })],
);

export const securityCounters = pgTable(
  "security_counters",
  {
    scope: varchar("scope", { length: 40 }).notNull(),
    keyHash: char("key_hash", { length: 64 }).notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(1),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.scope, table.keyHash, table.windowStart] })],
);

export const platformSettings = pgTable("platform_settings", {
  key: varchar("key", { length: 80 }).primaryKey(),
  value: jsonb("value").notNull(),
  description: varchar("description", { length: 200 }).notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
