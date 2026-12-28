import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import type { AppConfig } from "../config.js";
import * as schema from "./schema.js";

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
