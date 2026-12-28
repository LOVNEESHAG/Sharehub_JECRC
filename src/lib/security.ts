import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { hash as argon2Hash, verify as argon2Verify, Algorithm } from "@node-rs/argon2";

// Tuned for 512 MB RAM free-tier container (OWASP minimum-safe Argon2id params).
const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
};

export async function hashPassword(plain: string): Promise<string> {
  return argon2Hash(plain, ARGON2_OPTIONS);
}

export async function verifyPassword(storedHash: string, plain: string): Promise<boolean> {
  try {
    return await argon2Verify(storedHash, plain);
  } catch {
    return false;
  }
}

export function generateOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashOtpCode(
  pepper: string,
  userId: string,
  purpose: string,
  code: string,
): string {
  return createHmac("sha256", pepper)
    .update(`${userId}:${purpose}:${code}`)
    .digest("hex");
}

export function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hashIp(salt: string, ip: string | undefined): string {
  return createHmac("sha256", salt).update(ip ?? "unknown").digest("hex");
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

const SHORT_ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // avoids 0/O/1/l/i ambiguity

export function generateShortId(length = 8): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += SHORT_ID_ALPHABET[randomInt(0, SHORT_ID_ALPHABET.length)];
  }
  return out;
}
