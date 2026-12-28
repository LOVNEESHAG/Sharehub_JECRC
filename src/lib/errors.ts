import { ZodError } from "zod";

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "EMAIL_NOT_VERIFIED"
  | "FORBIDDEN"
  | "ACCOUNT_RESTRICTED"
  | "NOT_FOUND"
  | "BOOKING_CONFLICT"
  | "INVALID_STATE_TRANSITION"
  | "DUPLICATE_RESOURCE"
  | "IDEMPOTENCY_CONFLICT"
  | "REQUEST_IN_PROGRESS"
  | "OTP_INVALID"
  | "OTP_EXPIRED"
  | "OTP_LOCKED"
  | "RATE_LIMITED"
  | "UPLOAD_INVALID"
  | "CONTACT_ACCESS_DENIED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface ErrorDetail {
  field: string;
  issue: string;
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: ErrorDetail[];
  readonly expose: boolean;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    options?: { details?: ErrorDetail[]; expose?: boolean },
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
    this.expose = options?.expose ?? statusCode < 500;
  }
}

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    details?: ErrorDetail[];
  };
}

export function formatErrorEnvelope(
  error: AppError,
  requestId: string,
): ErrorEnvelope {
  return {
    error: {
      code: error.code,
      message: error.expose ? error.message : "An unexpected error occurred.",
      requestId,
      ...(error.details && error.details.length > 0 ? { details: error.details } : {}),
    },
  };
}

export function fromZodError(err: ZodError): AppError {
  const details: ErrorDetail[] = err.issues.map((issue) => ({
    field: issue.path.join(".") || "body",
    issue: issue.message,
  }));
  return new AppError(400, "VALIDATION_ERROR", "Request validation failed.", { details });
}

interface PgLikeError {
  code?: string;
  cause?: { code?: string };
}

export function mapDatabaseError(err: unknown): AppError | null {
  const pgErr = err as PgLikeError | undefined;
  const code = pgErr?.code ?? pgErr?.cause?.code;
  if (!code) return null;

  switch (code) {
    case "23P01":
      return new AppError(
        409,
        "BOOKING_CONFLICT",
        "Selected dates overlap with an existing booking.",
      );
    case "40P01":
    case "40001":
      return new AppError(
        409,
        "BOOKING_CONFLICT",
        "Concurrent booking update detected. Please retry.",
      );
    case "23505":
      return new AppError(409, "DUPLICATE_RESOURCE", "Resource already exists.");
    case "23503":
    case "23514":
    case "22P02":
      return new AppError(400, "VALIDATION_ERROR", "Invalid reference or field value.");
    case "57014":
      return new AppError(503, "SERVICE_UNAVAILABLE", "Request timed out. Please retry.");
    default:
      return null;
  }
}

export function toPublicError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) return fromZodError(err);

  const mappedPg = mapDatabaseError(err);
  if (mappedPg) return mappedPg;

  const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
  if (fastifyErr?.statusCode === 429) {
    return new AppError(429, "RATE_LIMITED", "Too many requests. Please slow down.");
  }
  if (fastifyErr?.statusCode === 400 || fastifyErr?.code === "FST_ERR_CTP_INVALID_JSON_BODY") {
    return new AppError(400, "VALIDATION_ERROR", "Malformed request payload.");
  }
  if (fastifyErr?.statusCode === 413) {
    return new AppError(400, "VALIDATION_ERROR", "Request body exceeds allowed size.");
  }
  if (fastifyErr?.statusCode === 415) {
    return new AppError(400, "VALIDATION_ERROR", "Unsupported content type.");
  }

  return new AppError(500, "INTERNAL_ERROR", "An unexpected error occurred.", { expose: false });
}
