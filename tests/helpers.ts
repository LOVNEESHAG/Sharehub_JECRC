import type { AppConfig } from "../src/config.js";
import { loadConfig } from "../src/config.js";
import { createDb, isSslDatabaseUrl, loadEnvFiles, type DbContext } from "../src/db/index.js";

loadEnvFiles();
import { buildApp, type BuiltApp } from "../src/app.js";
import type { EmailMessage, EmailProvider } from "../src/lib/email.js";
import type { AllowedImageMime, StorageAdapter, StorageObjectHead } from "../src/lib/storage.js";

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

export class InMemoryStorageAdapter implements StorageAdapter {
  readonly enabled = true;
  readonly quarantine = new Map<string, { body: Buffer; contentType: string }>();
  readonly publicObjects = new Map<string, { body: Buffer; contentType: string }>();

  async presignQuarantinePut(params: {
    key: string;
    contentType: AllowedImageMime;
    contentLength: number;
  }): Promise<string> {
    return `https://quarantine.test/${params.key}`;
  }

  async headQuarantine(key: string): Promise<StorageObjectHead> {
    const obj = this.quarantine.get(key);
    if (!obj) return { exists: false, contentLength: 0 };
    return { exists: true, contentLength: obj.body.length, contentType: obj.contentType };
  }

  async getQuarantineBytes(key: string): Promise<Buffer> {
    const obj = this.quarantine.get(key);
    if (!obj) throw new Error("Object missing in quarantine");
    return obj.body;
  }

  async deleteQuarantine(key: string): Promise<void> {
    this.quarantine.delete(key);
  }

  async putPublicObject(params: {
    key: string;
    body: Buffer;
    contentType: "image/webp";
  }): Promise<void> {
    this.publicObjects.set(params.key, { body: params.body, contentType: params.contentType });
  }

  async deletePublic(key: string): Promise<void> {
    this.publicObjects.delete(key);
  }

  getPublicUrl(key: string): string {
    return `https://cdn.test/${key}`;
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

export { isSslDatabaseUrl };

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
    MFA_ENCRYPTION_KEY: "test-mfa-encryption-key-minimum-32-characters!!",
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
  storage: InMemoryStorageAdapter;
  config: AppConfig;
}> {
  const config = makeTestConfig();
  const dbContext = createDb(config);
  const email = new FakeEmailProvider();
  const storage = new InMemoryStorageAdapter();
  const built = await buildApp({ config, dbContext, emailProvider: email, storage });
  return { built, dbContext, email, storage, config };
}

export const HAS_TEST_DB = Boolean(resolveTestDatabaseUrl());
