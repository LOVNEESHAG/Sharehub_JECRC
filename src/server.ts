import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });
import { loadConfig } from "./config.js";
import { createDb } from "./db/index.js";
import { buildApp } from "./app.js";
import { createStorageAdapter } from "./lib/storage.js";
import { runBorrowTimeoutSweep } from "./modules/borrow.js";
import { runRetentionCleanup } from "./modules/moderation.js";

const SWEEP_INTERVAL_MS = 60 * 60 * 1000; // Hourly maintenance sweep

async function main(): Promise<void> {
  const config = loadConfig();
  const dbContext = createDb(config);
  const storage = createStorageAdapter(config);
  const { app, outboxWorker, markShuttingDown } = await buildApp({ config, dbContext, storage });

  let sweepTimer: NodeJS.Timeout | null = null;
  let sweepRunning = false;
  const runMaintenanceSweep = async (): Promise<void> => {
    if (sweepRunning) return;
    sweepRunning = true;
    try {
      await runBorrowTimeoutSweep(dbContext.db);
      await runRetentionCleanup(dbContext.db, storage);
    } catch (err) {
      app.log.error({ err }, "Periodic maintenance sweep failed");
    } finally {
      sweepRunning = false;
    }
  };

  let closed = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closed) return;
    closed = true;
    markShuttingDown();
    app.log.info({ signal }, "Graceful shutdown started");

    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }

    const forceTimer = setTimeout(() => {
      app.log.fatal("Forced exit after shutdown timeout");
      process.exit(1);
    }, 25_000);
    forceTimer.unref();

    try {
      await app.close();
      await outboxWorker.stop(10_000);
      await dbContext.close();
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => {
    app.log.fatal({ err: reason }, "Unhandled promise rejection");
    void shutdown("unhandledRejection");
  });

  await app.listen({ port: config.PORT, host: config.HOST });
  if (config.OUTBOX_WORKER_ENABLED) {
    outboxWorker.start();
    sweepTimer = setInterval(() => void runMaintenanceSweep(), SWEEP_INTERVAL_MS);
    sweepTimer.unref?.();
  }
}

main().catch((err) => {
  console.error("Fatal startup error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
