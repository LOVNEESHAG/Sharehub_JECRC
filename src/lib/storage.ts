import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import sharp from "sharp";
import type { AppConfig } from "../config.js";
import { AppError } from "./errors.js";
import { sha256Hex } from "./security.js";

// Keep libvips memory bounded for 512 MB free-tier containers.
sharp.concurrency(1);

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_IMAGE_DIMENSION = 4096;
export const PRESIGN_TTL_SECONDS = 300; // 5 minutes
export const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIMES)[number];

export interface StorageObjectHead {
  exists: boolean;
  contentLength: number;
  contentType?: string;
}

export interface StorageAdapter {
  readonly enabled: boolean;
  presignQuarantinePut(params: {
    key: string;
    contentType: AllowedImageMime;
    contentLength: number;
    expiresInSeconds?: number;
  }): Promise<string>;
  headQuarantine(key: string): Promise<StorageObjectHead>;
  getQuarantineBytes(key: string): Promise<Buffer>;
  deleteQuarantine(key: string): Promise<void>;
  putPublicObject(params: {
    key: string;
    body: Buffer;
    contentType: "image/webp";
    cacheControl?: string;
  }): Promise<void>;
  deletePublic(key: string): Promise<void>;
  getPublicUrl(key: string): string;
}

/**
 * Inspects actual file magic bytes — never trusts extension or Content-Type header.
 * Rejects SVG, HTML, JS, PDF, GIF, executables, etc.
 */
export function detectImageMime(buffer: Buffer): AllowedImageMime | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }

  // WebP: "RIFF" <4 bytes> "WEBP"
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  return null;
}

export interface SanitizedImage {
  body: Buffer;
  detectedMime: AllowedImageMime;
  outputMime: "image/webp";
  actualBytes: number;
  sha256Checksum: string;
  width: number;
  height: number;
  exifStripped: true;
}

/**
 * Steps 7–10 of the 12-step upload pipeline:
 * magic-byte check -> SHA-256 -> pixel/dimension cap -> strip ALL EXIF/GPS -> re-encode WebP.
 */
export async function sanitizeAndReencodeImage(raw: Buffer): Promise<SanitizedImage> {
  if (raw.length === 0 || raw.length > MAX_UPLOAD_BYTES) {
    throw new AppError(400, "UPLOAD_INVALID", "Image file size is invalid or exceeds 5 MB.");
  }

  const detectedMime = detectImageMime(raw);
  if (!detectedMime) {
    throw new AppError(
      400,
      "UPLOAD_INVALID",
      "File content is not a supported JPEG, PNG, or WebP image.",
    );
  }

  const sha256Checksum = sha256Hex(raw);

  try {
    const metadata = await sharp(raw, {
      limitInputPixels: MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION,
      failOn: "error",
    }).metadata();

    const inWidth = metadata.width ?? 0;
    const inHeight = metadata.height ?? 0;
    if (
      inWidth < 1 ||
      inHeight < 1 ||
      inWidth > MAX_IMAGE_DIMENSION ||
      inHeight > MAX_IMAGE_DIMENSION
    ) {
      throw new AppError(
        400,
        "UPLOAD_INVALID",
        `Image dimensions must be between 1 and ${MAX_IMAGE_DIMENSION} pixels.`,
      );
    }

    // Without .withMetadata(), sharp strips EXIF, GPS, ICC comments, and thumbnails.
    const { data, info } = await sharp(raw, {
      limitInputPixels: MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION,
      failOn: "error",
    })
      .rotate() // auto-orient based on EXIF BEFORE stripping orientation tag
      .resize({
        width: 1600,
        height: 1600,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 82, effort: 4 })
      .toBuffer({ resolveWithObject: true });

    if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) {
      throw new AppError(400, "UPLOAD_INVALID", "Processed image exceeds allowed size.");
    }

    return {
      body: data,
      detectedMime,
      outputMime: "image/webp",
      actualBytes: data.length,
      sha256Checksum,
      width: Math.min(info.width, MAX_IMAGE_DIMENSION),
      height: Math.min(info.height, MAX_IMAGE_DIMENSION),
      exifStripped: true,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(400, "UPLOAD_INVALID", "Image could not be decoded safely.");
  }
}

export class R2StorageAdapter implements StorageAdapter {
  readonly enabled = true;
  private readonly client: S3Client;

  constructor(
    private readonly params: {
      accountId: string;
      accessKeyId: string;
      secretAccessKey: string;
      quarantineBucket: string;
      publicBucket: string;
      publicBaseUrl: string;
    },
  ) {
    this.client = new S3Client({
      region: "auto",
      endpoint: `https://${params.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
      },
    });
  }

  async presignQuarantinePut(input: {
    key: string;
    contentType: AllowedImageMime;
    contentLength: number;
    expiresInSeconds?: number;
  }): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.params.quarantineBucket,
      Key: input.key,
      ContentType: input.contentType,
      ContentLength: input.contentLength,
    });
    return getSignedUrl(this.client, command, {
      expiresIn: input.expiresInSeconds ?? PRESIGN_TTL_SECONDS,
    });
  }

  async headQuarantine(key: string): Promise<StorageObjectHead> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({ Bucket: this.params.quarantineBucket, Key: key }),
      );
      return {
        exists: true,
        contentLength: res.ContentLength ?? 0,
        contentType: res.ContentType,
      };
    } catch (err) {
      const code = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (code === 404) return { exists: false, contentLength: 0 };
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Image storage is temporarily unavailable.");
    }
  }

  async getQuarantineBytes(key: string): Promise<Buffer> {
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.params.quarantineBucket, Key: key }),
      );
      if (!res.Body) {
        throw new AppError(400, "UPLOAD_INVALID", "Uploaded object is empty.");
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength;
        if (total > MAX_UPLOAD_BYTES) {
          throw new AppError(400, "UPLOAD_INVALID", "Uploaded object exceeds 5 MB limit.");
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, total);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Image storage is temporarily unavailable.");
    }
  }

  async deleteQuarantine(key: string): Promise<void> {
    await this.client
      .send(new DeleteObjectCommand({ Bucket: this.params.quarantineBucket, Key: key }))
      .catch(() => {});
  }

  async putPublicObject(input: {
    key: string;
    body: Buffer;
    contentType: "image/webp";
    cacheControl?: string;
  }): Promise<void> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.params.publicBucket,
          Key: input.key,
          Body: input.body,
          ContentType: input.contentType,
          CacheControl: input.cacheControl ?? "public, max-age=31536000, immutable",
        }),
      );
    } catch {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Image storage is temporarily unavailable.");
    }
  }

  async deletePublic(key: string): Promise<void> {
    await this.client
      .send(new DeleteObjectCommand({ Bucket: this.params.publicBucket, Key: key }))
      .catch(() => {});
  }

  getPublicUrl(key: string): string {
    return `${this.params.publicBaseUrl.replace(/\/+$/, "")}/${key}`;
  }
}

export class DisabledStorageAdapter implements StorageAdapter {
  readonly enabled = false;

  async presignQuarantinePut(): Promise<string> {
    throw new AppError(503, "SERVICE_UNAVAILABLE", "Image uploads are not configured yet.");
  }
  async headQuarantine(): Promise<StorageObjectHead> {
    throw new AppError(503, "SERVICE_UNAVAILABLE", "Image uploads are not configured yet.");
  }
  async getQuarantineBytes(): Promise<Buffer> {
    throw new AppError(503, "SERVICE_UNAVAILABLE", "Image uploads are not configured yet.");
  }
  async deleteQuarantine(): Promise<void> {}
  async putPublicObject(): Promise<void> {
    throw new AppError(503, "SERVICE_UNAVAILABLE", "Image uploads are not configured yet.");
  }
  async deletePublic(): Promise<void> {}
  getPublicUrl(key: string): string {
    return `https://cdn.invalid/${key}`;
  }
}

export function createStorageAdapter(config: AppConfig): StorageAdapter {
  if (
    config.R2_ACCOUNT_ID &&
    config.R2_ACCESS_KEY_ID &&
    config.R2_SECRET_ACCESS_KEY &&
    config.R2_QUARANTINE_BUCKET &&
    config.R2_PUBLIC_BUCKET &&
    config.R2_PUBLIC_BASE_URL
  ) {
    return new R2StorageAdapter({
      accountId: config.R2_ACCOUNT_ID,
      accessKeyId: config.R2_ACCESS_KEY_ID,
      secretAccessKey: config.R2_SECRET_ACCESS_KEY,
      quarantineBucket: config.R2_QUARANTINE_BUCKET,
      publicBucket: config.R2_PUBLIC_BUCKET,
      publicBaseUrl: config.R2_PUBLIC_BASE_URL,
    });
  }
  return new DisabledStorageAdapter();
}
