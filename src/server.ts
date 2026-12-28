import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });
import { loadConfig } from "./config.js";
import { createDb } from "./db/index.js";
import { buildApp } from "./app.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const dbContext = createDb(config);
  const { app, outboxWorker, markShuttingDown } = await buildApp({ config, dbContext });

  let closed = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closed) return;
    closed = true;
    markShuttingDown();
    app.log.info({ signal }, "Graceful shutdown started");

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
  }
}

main().catch((err) => {
  console.error("Fatal startup error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
