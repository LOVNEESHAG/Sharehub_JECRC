import dotenv from "dotenv";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import type { AppConfig } from "../config.js";
import * as schema from "./schema.js";

export function loadEnvFiles(): void {
  dotenv.config({ path: ".env.local" });
  dotenv.config({ path: ".env" });
}

export function isSslDatabaseUrl(url: string): boolean {
  return (
    process.env.DATABASE_SSL === "true" ||
    url.includes("sslmode=require") ||
    url.includes(".neon.tech")
  );
}

export function resolveDirectDatabaseUrl(): string | undefined {
  return (
    process.env.DATABASE_DIRECT_URL ??
    process.env.DATABASE_URL_UNPOOLED ??
    process.env.DATABASE_URL
  );
}

export interface DbContext {
  pool: Pool;
  db: ReturnType<typeof drizzle<typeof schema>>;
  ping: () => Promise<boolean>;
  close: () => Promise<void>;
}

export function createDb(config: AppConfig): DbContext {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: config.DATABASE_SSL ? { rejectUnauthorized: true } : undefined,
    statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
  });

  // Prevent idle-connection disconnects (e.g. Neon TLS resets) from crashing the process.
  pool.on("error", (err) => {
    console.error("[pg-pool] idle client error:", err.message);
  });

  const db = drizzle(pool, { schema });

  async function ping(): Promise<boolean> {
    const res = await pool.query<{ ok: number }>("SELECT 1 AS ok");
    return res.rows[0]?.ok === 1;
  }

  async function close(): Promise<void> {
    await pool.end();
  }

  return { pool, db, ping, close };
}

export type Database = DbContext["db"];
