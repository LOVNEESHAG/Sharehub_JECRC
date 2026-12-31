"use client";

import { useEffect, useState } from "react";
import {
  CheckIcon,
  LocateFixedIcon,
  MapPinIcon,
  SearchIcon,
  XIcon,
} from "@/components/Icons";
import type { CommunityDto } from "@/lib/api";

interface Suggestion {
  id: string;
  label: string;
  fullAddress: string;
  area: string;
  city: string;
  state: string;
  pincode: string;
}

interface LocationPickerModalProps {
  open: boolean;
  onClose: () => void;
  communities: CommunityDto[];
  selectedSlug: string;
  onSelect: (choice: { communitySlug: string; communityId: string | null; label: string }) => Promise<void>;
}

function matchCommunity(communities: CommunityDto[], area: string, city: string, full: string): CommunityDto | null {
  const hay = `${area} ${city} ${full}`.toLowerCase();
  return (
    communities.find((c) => hay.includes(c.name.toLowerCase())) ??
    communities.find((c) => hay.includes(c.city.toLowerCase())) ??
    null
  );
}

export function LocationPickerModal({
  open,
  onClose,
  communities,
  selectedSlug,
  onSelect,
}: LocationPickerModalProps) {
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    let active = true;
    setSearching(true);
    const t = setTimeout(() => {
      fetch(`/api/location?action=search&q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : { suggestions: [] }))
        .then((json: { suggestions?: Suggestion[] }) => {
          if (active) setSuggestions(json.suggestions ?? []);
        })
        .catch(() => {
          if (active) setSuggestions([]);
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 350);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [query, open]);

  if (!open) return null;

  const choose = async (choice: {
    communitySlug: string;
    communityId: string | null;
    label: string;
  }) => {
    setSaving(true);
    setError(null);
    try {
      await onSelect(choice);
      onClose();
    } catch {
      setError("Could not save location. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleUseGps = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setError("GPS location is not supported by your browser.");
      return;
    }
    setGpsLoading(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const res = await fetch(
            `/api/location?action=reverse&lat=${pos.coords.latitude}&lon=${pos.coords.longitude}`,
          );
          if (!res.ok) throw new Error("lookup_failed");
          const json = (await res.json()) as { location: Suggestion };
          const loc = json.location;
          const matched = matchCommunity(communities, loc.area, loc.city, loc.fullAddress);
          await choose({
            communitySlug: matched?.slug ?? "",
            communityId: matched?.id ?? null,
            label: loc.label || matched?.name || "Current location",
          });
        } catch {
          setError("Could not detect your area. Please search manually.");
        } finally {
          setGpsLoading(false);
        }
      },
      () => {
        setGpsLoading(false);
        setError("Location permission denied. Search your area below instead.");
      },
      { enableHighAccuracy: false, timeout: 10_000 },
    );
  };

  const qLower = query.trim().toLowerCase();
  const matchingCommunities = qLower
    ? communities.filter(
        (c) =>
          c.name.toLowerCase().includes(qLower) ||
          c.city.toLowerCase().includes(qLower) ||
          c.state.toLowerCase().includes(qLower),
      )
    : communities;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[#241A14]/40 p-4 pt-16 backdrop-blur-[2px] sm:pt-24"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Choose your location"
        onClick={(e) => e.stopPropagation()}
        className="overscroll-contain w-full max-w-md overflow-hidden rounded-2xl border border-[#EAE0D2] bg-[#FCF9F4] shadow-lg"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#EAE0D2] bg-white px-5 py-4">
          <h2 className="text-base font-bold text-[#241A14]">Set your location</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close location picker"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#66584D] transition hover:bg-[#F5EFE6] hover:text-[#241A14]"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5">
          {/* Search input */}
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A796B]" />
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search area, campus, or city in India..."
              className="input !rounded-full !pl-10"
            />
          </div>

          {/* Swiggy-style GPS button */}
          <button
            type="button"
            disabled={gpsLoading || saving}
            onClick={handleUseGps}
            className="flex w-full items-center gap-3 rounded-xl border border-[#EAE0D2] bg-white px-4 py-3 text-left transition hover:border-[#A63D19] disabled:opacity-60"
          >
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FBECE6] text-[#A63D19]">
              <LocateFixedIcon className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-[#A63D19]">
                {gpsLoading ? "Detecting location..." : "Get current location"}
              </span>
              <span className="block text-xs text-[#66584D]">Using GPS</span>
            </span>
          </button>

          {error && (
            <p role="alert" className="rounded-lg border border-[#F5D0D0] bg-[#FDF0F0] px-3 py-2 text-xs text-[#9B2C2C]">
              {error}
            </p>
          )}

          {/* OpenStreetMap live suggestions */}
          {query.trim().length >= 2 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#66584D]">
                {searching ? "Searching areas..." : "Search results"}
              </p>
              {!searching && suggestions.length === 0 && (
                <p className="py-2 text-xs text-[#66584D]">No street/area matches found.</p>
              )}
              <div className="divide-y divide-[#EAE0D2]">
                {suggestions.map((s) => {
                  const matched = matchCommunity(communities, s.area, s.city, s.fullAddress);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void choose({
                          communitySlug: matched?.slug ?? "",
                          communityId: matched?.id ?? null,
                          label: s.label,
                        })
                      }
                      className="flex w-full items-start gap-3 py-2.5 text-left transition hover:bg-[#F5EFE6] sm:px-2"
                    >
                      <MapPinIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#66584D]" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium text-[#241A14]">{s.label}</span>
                        <span className="line-clamp-1 block text-xs text-[#66584D]">
                          {s.fullAddress}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Active CollegeBazar communities */}
          <div className="space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[#66584D]">
              Campus &amp; communities
            </p>
            <div className="divide-y divide-[#EAE0D2]">
              {!qLower && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void choose({ communitySlug: "", communityId: null, label: "" })}
                  className="flex w-full items-center justify-between gap-2 py-2.5 text-left text-sm transition hover:bg-[#F5EFE6] sm:px-2"
                >
                  <span className="flex items-center gap-2.5 font-medium text-[#241A14]">
                    <MapPinIcon className="h-4 w-4 text-[#A63D19]" />
                    All locations
                  </span>
                  {selectedSlug === "" && <CheckIcon className="h-4 w-4 text-[#A63D19]" />}
                </button>
              )}
              {matchingCommunities.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void choose({
                      communitySlug: c.slug,
                      communityId: c.id,
                      label: `${c.name}, ${c.city}`,
                    })
                  }
                  className="flex w-full items-center justify-between gap-2 py-2.5 text-left text-sm transition hover:bg-[#F5EFE6] sm:px-2"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <MapPinIcon className="h-4 w-4 shrink-0 text-[#66584D]" />
                    <span className="truncate">
                      <span className="font-medium text-[#241A14]">{c.name}</span>{" "}
                      <span className="text-xs text-[#66584D]">{c.city}</span>
                    </span>
                  </span>
                  {selectedSlug === c.slug && <CheckIcon className="h-4 w-4 shrink-0 text-[#A63D19]" />}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
