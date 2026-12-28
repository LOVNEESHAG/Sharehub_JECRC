import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });
import type { AppConfig } from "../src/config.js";
import { loadConfig } from "../src/config.js";
import type { DbContext } from "../src/db/index.js";
import { createDb } from "../src/db/index.js";
import { buildApp, type BuiltApp } from "../src/app.js";
import type { EmailMessage, EmailProvider } from "../src/lib/email.js";

export class FakeEmailProvider implements EmailProvider {
  readonly name = "fake";
  readonly sent: EmailMessage[] = [];
  shouldFail = false;

  async send(message: EmailMessage) {
    if (this.shouldFail) {
      throw new Error("Simulated email provider outage");
    }
    this.sent.push(message);
    return { provider: this.name, messageId: `fake-${this.sent.length}` };
  }
}

export function resolveTestDatabaseUrl(): string | undefined {
  return (
    process.env.TEST_DATABASE_URL ??
    (process.env.NEON_BRANCH && process.env.NEON_BRANCH !== "production"
      ? (process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL)
      : undefined)
  );
}

export function isSslDatabaseUrl(url: string): boolean {
  return (
    process.env.DATABASE_SSL === "true" ||
    url.includes("sslmode=require") ||
    url.includes(".neon.tech")
  );
}

export function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dbUrl =
    resolveTestDatabaseUrl() ??
    process.env.DATABASE_URL ??
    "postgresql://sharehub:sharehub@localhost:5432/sharehub_test";
  const base = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: dbUrl,
    DATABASE_SSL: isSslDatabaseUrl(dbUrl) ? "true" : "false",
    OTP_HMAC_PEPPER: "test-otp-hmac-pepper-minimum-32-characters-long",
    IP_HASH_SALT: "test-ip-hash-salt-minimum-32-characters-long!!",
    ALLOWED_ORIGINS: "http://localhost:3001",
    EMAIL_PROVIDER: "console",
    OUTBOX_WORKER_ENABLED: "false",
  });
  return { ...base, ...overrides };
}

export function makeMockDbContext(pingResult: () => Promise<boolean>): DbContext {
  return {
    pool: {} as DbContext["pool"],
    db: {} as DbContext["db"],
    ping: pingResult,
    close: async () => {},
  };
}

export async function createRealTestApp(): Promise<{
  built: BuiltApp;
  dbContext: DbContext;
  email: FakeEmailProvider;
  config: AppConfig;
}> {
  const config = makeTestConfig();
  const dbContext = createDb(config);
  const email = new FakeEmailProvider();
  const built = await buildApp({ config, dbContext, emailProvider: email });
  return { built, dbContext, email, config };
}

export const HAS_TEST_DB = Boolean(resolveTestDatabaseUrl());
