import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getApiBase } from "@/lib/api";

const LOCATION_COOKIE = "cb_community";
const LABEL_COOKIE = "cb_location_label";
const SLUG_RE = /^[a-z0-9-]{2,80}$/;
const NOMINATIM_UA = "CollegeBazar/1.0 (student-community-marketplace)";

interface NominatimAddress {
  suburb?: string;
  neighbourhood?: string;
  quarter?: string;
  city_district?: string;
  city?: string;
  town?: string;
  village?: string;
  county?: string;
  state_district?: string;
  state?: string;
  postcode?: string;
}

interface NominatimResult {
  place_id?: number;
  name?: string;
  display_name?: string;
  lat?: string;
  lon?: string;
  address?: NominatimAddress;
}

function cleanCity(raw: string): string {
  return raw.replace(/\s+Municipal Corporation$/i, "").trim();
}

function formatSuggestion(r: NominatimResult) {
  const addr = r.address ?? {};
  const firstSegment = (r.display_name ?? "").split(",")[0]?.trim() ?? "";
  const area =
    addr.neighbourhood ??
    addr.suburb ??
    addr.quarter ??
    addr.city_district ??
    addr.town ??
    addr.village ??
    "";
  const rawCity =
    addr.city ?? addr.town ?? addr.village ?? addr.state_district ?? addr.county ?? addr.state ?? "";
  const city = cleanCity(rawCity);
  const primary = area || r.name?.trim() || firstSegment || city;
  const secondary =
    city && city.toLowerCase() !== primary.toLowerCase()
      ? city
      : addr.state && addr.state.toLowerCase() !== primary.toLowerCase()
        ? addr.state
        : "";
  const shortLabel = [primary, secondary].filter(Boolean).join(", ");
  return {
    id: String(r.place_id ?? `${r.lat},${r.lon}`),
    label: shortLabel,
    fullAddress: r.display_name ?? shortLabel,
    area: area || primary,
    city,
    state: addr.state ?? "",
    pincode: addr.postcode ?? "",
    lat: r.lat ? Number(r.lat) : null,
    lon: r.lon ? Number(r.lon) : null,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get("action");

  // 1. Swiggy-style live area autocomplete via free OpenStreetMap Nominatim (India-biased)
  if (action === "search") {
    const q = (searchParams.get("q") ?? "").trim();
    if (q.length < 2 || q.length > 100) {
      return NextResponse.json({ suggestions: [] });
    }
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=in&limit=6&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { "User-Agent": NOMINATIM_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        return NextResponse.json({ suggestions: [] });
      }
      const data = (await res.json()) as NominatimResult[];
      return NextResponse.json({ suggestions: data.map(formatSuggestion) });
    } catch {
      return NextResponse.json({ suggestions: [] });
    }
  }

  // 2. GPS reverse geocoding ("Use current location")
  if (action === "reverse") {
    const lat = Number(searchParams.get("lat"));
    const lon = Number(searchParams.get("lon"));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "Invalid coordinates." } },
        { status: 400 },
      );
    }
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lon))}`;
      const res = await fetch(url, {
        headers: { "User-Agent": NOMINATIM_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: { code: "SERVICE_UNAVAILABLE", message: "Could not resolve your address right now." } },
          { status: 503 },
        );
      }
      const data = (await res.json()) as NominatimResult;
      return NextResponse.json({ location: formatSuggestion(data) });
    } catch {
      return NextResponse.json(
        { error: { code: "SERVICE_UNAVAILABLE", message: "Location lookup timed out." } },
        { status: 503 },
      );
    }
  }

  // 3. Read current saved location
  const store = await cookies();
  const slug = store.get(LOCATION_COOKIE)?.value ?? "";
  const label = store.get(LABEL_COOKIE)?.value ?? "";
  return NextResponse.json({
    communitySlug: SLUG_RE.test(slug) ? slug : "",
    label: label.slice(0, 80),
  });
}

export async function POST(request: Request) {
  let body: {
    communitySlug?: string | null;
    communityId?: string | null;
    label?: string | null;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid JSON body." } },
      { status: 400 },
    );
  }

  const rawSlug =
    typeof body.communitySlug === "string" ? body.communitySlug.trim().toLowerCase() : "";
  if (rawSlug !== "" && !SLUG_RE.test(rawSlug)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid community slug." } },
      { status: 400 },
    );
  }
  const cleanLabel =
    typeof body.label === "string" ? body.label.trim().slice(0, 80) : "";

  // Best-effort sync to authenticated user's backend profile
  if (body.communityId && typeof body.communityId === "string") {
    const cookieHeader = request.headers.get("cookie") ?? "";
    if (cookieHeader.includes("sh_session=")) {
      const origin =
        request.headers.get("origin") ??
        process.env.NEXT_PUBLIC_SITE_URL ??
        "http://localhost:3001";
      await fetch(`${getApiBase()}/api/v1/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: cookieHeader,
          origin,
        },
        body: JSON.stringify({ defaultCommunityId: body.communityId }),
      }).catch(() => {});
    }
  }

  const cookieOpts = {
    httpOnly: false,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 180,
  };

  const res = NextResponse.json({ communitySlug: rawSlug, label: cleanLabel });
  if (rawSlug) {
    res.cookies.set(LOCATION_COOKIE, rawSlug, cookieOpts);
  } else {
    res.cookies.delete(LOCATION_COOKIE);
  }
  if (cleanLabel) {
    res.cookies.set(LABEL_COOKIE, cleanLabel, cookieOpts);
  } else {
    res.cookies.delete(LABEL_COOKIE);
  }
  return res;
}
