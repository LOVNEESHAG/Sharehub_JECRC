import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import type { AppConfig } from "./config.js";
import type { DbContext } from "./db/index.js";
import { createEmailProvider, type EmailProvider } from "./lib/email.js";
import { createStorageAdapter, type StorageAdapter } from "./lib/storage.js";
import { AppError, formatErrorEnvelope, toPublicError } from "./lib/errors.js";
import { enforceCsrfOrigin } from "./lib/authz.js";
import { registerRateLimit } from "./lib/rateLimit.js";
import { OutboxWorker } from "./lib/outbox.js";
import { registerAuthRoutes } from "./modules/auth.js";
import { registerCatalogRoutes } from "./modules/catalog.js";
import { registerBorrowRoutes } from "./modules/borrow.js";
import { registerInteractionRoutes } from "./modules/interactions.js";
import { registerModerationRoutes } from "./modules/moderation.js";

export const REDACT_PATHS = [
  "req.headers.cookie",
  "req.headers.authorization",
  "*.password",
  "*.newPassword",
  "*.currentPassword",
  "*.confirmPassword",
  "*.code",
  "*.totpCode",
  "*.otp",
  "*.token",
  "*.secret",
  "*.mfaSecretEncrypted",
  "*.recoveryCodes",
  "*.phone",
  "*.email",
  "*.proofDetails",
  "*.recipient_email",
];

export interface BuildAppOptions {
  config: AppConfig;
  dbContext: DbContext;
  emailProvider?: EmailProvider;
  storage?: StorageAdapter;
}

export interface BuiltApp {
  app: FastifyInstance;
  outboxWorker: OutboxWorker;
  isShuttingDown: () => boolean;
  markShuttingDown: () => void;
}

export async function buildApp(options: BuildAppOptions): Promise<BuiltApp> {
  const { config, dbContext } = options;
  const emailProvider = options.emailProvider ?? createEmailProvider(config);
  const storage = options.storage ?? createStorageAdapter(config);
  let shuttingDown = false;

  const trustProxy =
    typeof config.TRUST_PROXY === "number"
      ? (_address: string, hop: number) => hop <= (config.TRUST_PROXY as number)
      : config.TRUST_PROXY;

  const app = Fastify({
    trustProxy,
    bodyLimit: 128 * 1024, // 128 KB max JSON payload; images go directly to R2
    requestTimeout: 15_000,
    genReqId: (req) => {
      const incoming = req.headers["x-request-id"];
      if (typeof incoming === "string" && /^[A-Za-z0-9._-]{8,64}$/.test(incoming)) {
        return incoming;
      }
      return `req_${randomUUID()}`;
    },
    logger: {
      level: config.NODE_ENV === "test" ? "silent" : config.LOG_LEVEL,
      redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    },
  });

  const outboxWorker = new OutboxWorker(
    dbContext.db,
    emailProvider,
    app.log,
    config.OUTBOX_POLL_INTERVAL_MS,
  );

  // Security headers
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: "same-site" },
    hsts:
      config.NODE_ENV === "production" || config.NODE_ENV === "staging"
        ? { maxAge: 31_536_000, includeSubDomains: true }
        : false,
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (config.ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
      return cb(new AppError(403, "FORBIDDEN", "Origin not allowed."), false);
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Idempotency-Key", "X-Request-Id"],
  });

  await app.register(cookie);
  await registerRateLimit(app);

  // Response security & correlation headers on every response
  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("X-Request-Id", request.id);
    reply.header("X-Robots-Tag", "noindex, nofollow");
    reply.header("X-Content-Type-Options", "nosniff");
    if (request.url.startsWith("/api/v1/admin/")) {
      reply.header("Cache-Control", "private, no-store");
    }
    return payload;
  });

  // Global CSRF Origin guard for cookie-authenticated mutations
  app.addHook("preHandler", enforceCsrfOrigin(config));

  // Centralized error & 404 handlers
  app.setNotFoundHandler((request, reply) => {
    const err = new AppError(404, "NOT_FOUND", "Route not found.");
    reply.code(err.statusCode).send(formatErrorEnvelope(err, request.id));
  });

  app.setErrorHandler((rawErr, request, reply) => {
    const publicErr = toPublicError(rawErr);
    if (publicErr.statusCode >= 500) {
      request.log.error({ err: rawErr, errorCode: publicErr.code }, "Unhandled request error");
    } else {
      request.log.warn({ errorCode: publicErr.code }, publicErr.message);
    }
    reply.code(publicErr.statusCode).send(formatErrorEnvelope(publicErr, request.id));
  });

  // Health (liveness) & Readiness endpoints
  app.get("/api/v1/health", async () => {
    return { status: "ok" };
  });

  app.get("/api/v1/health/ready", async (_request, reply) => {
    if (shuttingDown) {
      return reply.code(503).send({ status: "shutting_down" });
    }
    try {
      const ok = await dbContext.ping();
      if (!ok) {
        return reply.code(503).send({ status: "degraded", db: "down" });
      }
      const hb = outboxWorker.getHeartbeat();
      const staleMs = hb.lastPollAt ? Date.now() - hb.lastPollAt.getTime() : null;
      const workerHealthy = !config.OUTBOX_WORKER_ENABLED || (staleMs !== null && staleMs < 120_000);
      return reply.code(200).send({
        status: workerHealthy ? "ready" : "degraded",
        db: "up",
        worker: hb.running ? (workerHealthy ? "up" : "stale") : "disabled",
      });
    } catch {
      return reply.code(503).send({ status: "degraded", db: "down" });
    }
  });

  registerAuthRoutes(app, { db: dbContext.db, config, outboxWorker });
  registerCatalogRoutes(app, { db: dbContext.db, config, storage });
  registerBorrowRoutes(app, { db: dbContext.db, config, outboxWorker });
  registerInteractionRoutes(app, { db: dbContext.db, config, outboxWorker });
  registerModerationRoutes(app, {
    db: dbContext.db,
    pool: dbContext.pool,
    config,
    outboxWorker,
    storage,
  });

  return {
    app,
    outboxWorker,
    isShuttingDown: () => shuttingDown,
    markShuttingDown: () => {
      shuttingDown = true;
    },
  };
}
