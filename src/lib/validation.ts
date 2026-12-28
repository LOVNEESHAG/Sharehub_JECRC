import { z } from "zod";

export const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;

/**
 * Normalizes optional +91 / spaces / hyphens ONLY when unambiguous,
 * then strictly enforces exactly 10 digits starting with 6-9.
 * Format validation ONLY — never implies ownership verification.
 */
export const indianPhoneSchema = z
  .string()
  .trim()
  .transform((val) => {
    const compact = val.replace(/[\s-]/g, "");
    if (compact.startsWith("+91")) return compact.slice(3);
    return compact;
  })
  .refine((val) => INDIAN_MOBILE_REGEX.test(val), {
    message: "Must be a valid 10-digit Indian mobile number starting with 6-9.",
  });

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Must be a valid email address.")
  .max(254);

export const passwordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters.")
  .max(128, "Password must be at most 128 characters.");

export const otpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "OTP must be exactly 6 digits.");

export const uuidSchema = z.string().uuid("Must be a valid UUID.");

export const shortIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9]{6,10}$/, "Invalid listing identifier.");

export const moneyPaiseSchema = z
  .union([z.number().int().min(0).max(100_000_000_00), z.bigint().min(0n)])
  .transform((v) => BigInt(v));

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must use YYYY-MM-DD format.");

export const paginationQuerySchema = z.object({
  cursor: z.string().min(1).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, "Idempotency-Key must be 8-64 characters.")
  .max(64, "Idempotency-Key must be 8-64 characters.")
  .regex(/^[A-Za-z0-9._:-]+$/, "Invalid characters in Idempotency-Key.");

export function slugify(input: string, maxLength = 80): string {
  const slug = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || "item";
}
