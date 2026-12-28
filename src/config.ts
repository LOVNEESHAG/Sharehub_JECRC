import { z } from "zod";

const booleanFromEnv = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((val) => val === true || val === "true" || val === "1");

const trustProxySchema = z.string().default("false").transform((val): boolean | number => {
  if (val === "true") return true;
  if (val === "false" || val === "") return false;
  const num = Number(val);
  if (Number.isInteger(num) && num >= 0 && num <= 5) return num;
  throw new Error("TRUST_PROXY must be 'true', 'false', or an integer between 0 and 5");
});

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().min(1).default("0.0.0.0"),
    TRUST_PROXY: trustProxySchema,
    ALLOWED_ORIGINS: z
      .string()
      .default("http://localhost:3001")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),

    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    DATABASE_DIRECT_URL: z.string().optional(),
    DATABASE_SSL: booleanFromEnv.default(false),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(30).default(5),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),

    OTP_HMAC_PEPPER: z.string().min(32, "OTP_HMAC_PEPPER must be at least 32 characters"),
    IP_HASH_SALT: z.string().min(32, "IP_HASH_SALT must be at least 32 characters"),
    SESSION_COOKIE_NAME: z.string().min(1).max(40).default("sh_session"),
    SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(30).default(14),
    SESSION_ABSOLUTE_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    ADMIN_SESSION_COOKIE_NAME: z.string().min(1).max(40).default("sh_admin_session"),
    ADMIN_SESSION_IDLE_HOURS: z.coerce.number().int().min(1).max(24).default(4),
    ADMIN_SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(72).default(12),
    MFA_ENCRYPTION_KEY: z.string().min(32, "MFA_ENCRYPTION_KEY must be at least 32 characters").optional(),

    EMAIL_PROVIDER: z.enum(["console", "resend", "brevo"]).default("console"),
    EMAIL_FALLBACK_PROVIDER: z.enum(["none", "resend", "brevo"]).default("none"),
    EMAIL_FROM: z.string().min(3).default("ShareHub <no-reply@example.com>"),
    RESEND_API_KEY: z.string().optional(),
    BREVO_API_KEY: z.string().optional(),

    OUTBOX_WORKER_ENABLED: booleanFromEnv.default(true),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(120000).default(15000),

    R2_ACCOUNT_ID: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_QUARANTINE_BUCKET: z.string().optional(),
    R2_PUBLIC_BUCKET: z.string().optional(),
    R2_PUBLIC_BASE_URL: z.string().optional(),

    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    SENTRY_DSN: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" || data.NODE_ENV === "staging") {
      if (data.ALLOWED_ORIGINS.includes("*")) {
        ctx.addIssue({
          code: "custom",
          path: ["ALLOWED_ORIGINS"],
          message: "Wildcard '*' is forbidden in staging/production ALLOWED_ORIGINS",
        });
      }
      if (!data.DATABASE_SSL) {
        ctx.addIssue({
          code: "custom",
          path: ["DATABASE_SSL"],
          message: "DATABASE_SSL must be true in staging/production",
        });
      }
      if (!data.MFA_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["MFA_ENCRYPTION_KEY"],
          message: "MFA_ENCRYPTION_KEY is required in staging/production",
        });
      }
    }
    if (data.EMAIL_PROVIDER === "resend" && !data.RESEND_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["RESEND_API_KEY"],
        message: "RESEND_API_KEY is required when EMAIL_PROVIDER=resend",
      });
    }
    if (data.EMAIL_PROVIDER === "brevo" && !data.BREVO_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["BREVO_API_KEY"],
        message: "BREVO_API_KEY is required when EMAIL_PROVIDER=brevo",
      });
    }
    if (data.EMAIL_FALLBACK_PROVIDER === "resend" && !data.RESEND_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["RESEND_API_KEY"],
        message: "RESEND_API_KEY is required when EMAIL_FALLBACK_PROVIDER=resend",
      });
    }
    if (data.EMAIL_FALLBACK_PROVIDER === "brevo" && !data.BREVO_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["BREVO_API_KEY"],
        message: "BREVO_API_KEY is required when EMAIL_FALLBACK_PROVIDER=brevo",
      });
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "env"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
