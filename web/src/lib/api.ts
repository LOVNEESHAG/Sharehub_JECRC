export type ListingKind = "lend" | "sell" | "lost" | "found" | "wanted";

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: Array<{ field: string; issue: string }>;
  };
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Array<{ field: string; issue: string }>,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export function getApiBase(): string {
  if (typeof window === "undefined") {
    return (
      process.env.INTERNAL_API_URL ??
      process.env.NEXT_PUBLIC_API_URL ??
      "http://localhost:3000"
    );
  }
  return process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000";
}

export function getSiteUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001";
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { idemKey?: string } = {},
): Promise<T> {
  const { idemKey, headers, ...rest } = options;
  const h = new Headers(headers);
  if (rest.body && !h.has("Content-Type")) {
    h.set("Content-Type", "application/json");
  }
  if (idemKey) {
    h.set("Idempotency-Key", idemKey);
  }

  const res = await fetch(`${getApiBase()}/api/v1${path}`, {
    ...rest,
    headers: h,
    credentials: "include",
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const data = isJson ? await res.json() : null;

  if (!res.ok) {
    const errPayload = data as ApiErrorPayload | null;
    const retryAfterHeader = res.headers.get("retry-after");
    const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : undefined;
    throw new ApiClientError(
      res.status,
      errPayload?.error?.code ?? "REQUEST_FAILED",
      errPayload?.error?.message ?? `Request failed with status ${res.status}`,
      errPayload?.error?.details,
      Number.isFinite(retryAfterSec) ? retryAfterSec : undefined,
    );
  }

  return data as T;
}

export interface CommunityDto {
  id: string;
  slug: string;
  name: string;
  city: string;
  state: string;
  activeListingCount?: number;
}

export interface CategoryDto {
  id: string;
  slug: string;
  name: string;
  allowedKinds: ListingKind[];
  sortOrder: number;
}

export interface ListingSummaryDto {
  id: string;
  shortId: string;
  slug: string;
  kind: ListingKind;
  status: string;
  title: string;
  approxArea?: string | null;
  community: { id: string; slug: string; name: string; city: string };
  category: { id: string; slug: string; name: string };
  canonicalPath?: string;
  thumbnailUrl?: string | null;
  pricePaise?: number | null;
  rentPerDayPaise?: number | null;
  depositPaise?: number | null;
  condition?: string | null;
  createdAt: string;
}

export interface ListingDetailDto {
  id: string;
  shortId: string;
  slug: string;
  kind: ListingKind;
  status: string;
  title: string;
  description: string;
  approxArea: string | null;
  community: { id: string; slug: string; name: string; city: string };
  category: { id: string; slug: string; name: string };
  owner: {
    id: string;
    displayName: string;
    memberSince: string;
    completedBorrowsCount: number;
  };
  details: Record<string, unknown>;
  images: Array<{ id: string; url: string; width: number | null; height: number | null }>;
  publishedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListingSeoDto {
  canonicalPath: string;
  title: string;
  description: string;
  ogImageUrl: string | null;
  indexable: boolean;
  robots: string;
  schemaOrg: Record<string, unknown> | null;
}

export interface ListingDetailResponse {
  listing: ListingDetailDto;
  seo: ListingSeoDto;
  canonicalMismatch?: boolean;
}

export const CASH_DISCLAIMER =
  "Agreed rental and deposit amounts are recorded for mutual reference only. CollegeBazar does not collect, hold, or guarantee cash payments.";

export function formatInrFromPaise(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return "—";
  if (paise === 0) return "Free";
  return `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: paise % 100 === 0 ? 0 : 2 })}`;
}

export function kindLabel(kind: ListingKind): string {
  return (
    {
      lend: "Borrow & Lend",
      sell: "Buy & Sell",
      lost: "Lost",
      found: "Found",
      wanted: "Wanted",
    }[kind] ?? kind
  );
}

export function kindBadgeClass(kind: ListingKind): string {
  switch (kind) {
    case "lend":
      return "bg-[#EEF7F4] text-[#1D5E4C] border border-[#CFE6DE]";
    case "sell":
      return "bg-[#FBECE6] text-[#8C3213] border border-[#F2D1C4]";
    case "lost":
      return "bg-[#FDF0F0] text-[#9B2C2C] border border-[#F5D0D0]";
    case "found":
      return "bg-[#EEF7F2] text-[#1E6043] border border-[#CBE6D7]";
    case "wanted":
      return "bg-[#FDF6E7] text-[#8A5A10] border border-[#F1DEB3]";
  }
}

export function kindToPathPrefix(kind: ListingKind): string {
  if (kind === "lend") return "borrow";
  if (kind === "sell") return "buy-sell";
  if (kind === "wanted") return "wanted";
  return "lost-found";
}

export function buildListingPath(item: {
  kind: ListingKind;
  slug: string;
  shortId: string;
  community?: { slug: string } | null;
}): string {
  const commSlug = item.community?.slug ?? "all";
  return `/${kindToPathPrefix(item.kind)}/${commSlug}/${item.slug}-${item.shortId}`;
}

export function extractShortIdFromParam(slugParam: string): string {
  const parts = slugParam.split("-");
  return parts[parts.length - 1] ?? slugParam;
}

export function makeIdemKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}-${rand}`;
}
