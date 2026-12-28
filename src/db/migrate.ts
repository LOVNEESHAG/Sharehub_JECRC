import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

export async function runMigrations(connectionString: string, ssl: boolean): Promise<string[]> {
  const pool = new Pool({
    connectionString,
    max: 1,
    ssl: ssl ? { rejectUnauthorized: true } : undefined,
  });

  const appliedNow: string[] = [];

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const files = (await readdir(MIGRATIONS_DIR))
      .filter((f) => f.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    const existing = await pool.query<{ filename: string }>("SELECT filename FROM schema_migrations");
    const appliedSet = new Set(existing.rows.map((r) => r.filename));

    for (const file of files) {
      if (appliedSet.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        appliedNow.push(file);
        console.log(`Applied migration: ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration failed (${file}): ${(err as Error).message}`);
      } finally {
        client.release();
      }
    }

    if (appliedNow.length === 0) {
      console.log("Database schema is up to date.");
    }
    return appliedNow;
  } finally {
    await pool.end();
  }
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntry) {
  const url =
    process.env.DATABASE_DIRECT_URL ??
    process.env.DATABASE_URL_UNPOOLED ??
    process.env.DATABASE_URL;
  if (!url) {
    console.error("Missing DATABASE_DIRECT_URL, DATABASE_URL_UNPOOLED, or DATABASE_URL");
    process.exit(1);
  }
  const ssl =
    process.env.DATABASE_SSL === "true" ||
    url.includes("sslmode=require") ||
    url.includes(".neon.tech");
  runMigrations(url, ssl).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
