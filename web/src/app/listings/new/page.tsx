"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ArrowLeftIcon, ShieldCheckIcon } from "@/components/Icons";
import {
  apiFetch,
  ApiClientError,
  buildListingPath,
  CASH_DISCLAIMER,
  makeIdemKey,
  type CategoryDto,
  type CommunityDto,
  type ListingDetailResponse,
  type ListingKind,
} from "@/lib/api";

function ListingFormInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editShortId = searchParams.get("edit");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [communities, setCommunities] = useState<CommunityDto[]>([]);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [kind, setKind] = useState<ListingKind>("lend");
  const [communityId, setCommunityId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [approxArea, setApproxArea] = useState("");
  const [condition, setCondition] = useState("good");
  const [rentRupees, setRentRupees] = useState("0");
  const [depositRupees, setDepositRupees] = useState("0");
  const [minBorrowDays, setMinBorrowDays] = useState("1");
  const [maxBorrowDays, setMaxBorrowDays] = useState("30");
  const [availabilityNotes, setAvailabilityNotes] = useState("");
  const [priceRupees, setPriceRupees] = useState("0");
  const [isNegotiable, setIsNegotiable] = useState(true);
  const [eventDate, setEventDate] = useState(new Date().toISOString().slice(0, 10));
  const [claimPrompt, setClaimPrompt] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loadingEdit, setLoadingEdit] = useState(Boolean(editShortId));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ data: CommunityDto[] }>("/communities"),
      apiFetch<{ data: CategoryDto[] }>("/categories"),
    ])
      .then(([comm, cat]) => {
        setCommunities(comm.data);
        setCategories(cat.data);
        if (!editShortId) {
          if (comm.data[0]) setCommunityId(comm.data[0].id);
          const firstAllowed = cat.data.find((c) => c.allowedKinds.includes("lend"));
          if (firstAllowed) setCategoryId(firstAllowed.id);
        }
      })
      .catch(() => {});
  }, [editShortId]);

  useEffect(() => {
    if (!editShortId) return;
    setLoadingEdit(true);
    apiFetch<ListingDetailResponse>(`/listings/${encodeURIComponent(editShortId)}`)
      .then(({ listing }) => {
        setEditingId(listing.id);
        setKind(listing.kind);
        setCommunityId(listing.community.id);
        setCategoryId(listing.category.id);
        setTitle(listing.title);
        setDescription(listing.description);
        setApproxArea(listing.approxArea ?? "");
        const d = listing.details;
        if (typeof d.condition === "string") setCondition(d.condition);
        if (typeof d.rentPerDayPaise === "number") setRentRupees(String(d.rentPerDayPaise / 100));
        if (typeof d.depositPaise === "number") setDepositRupees(String(d.depositPaise / 100));
        if (typeof d.minBorrowDays === "number") setMinBorrowDays(String(d.minBorrowDays));
        if (typeof d.maxBorrowDays === "number") setMaxBorrowDays(String(d.maxBorrowDays));
        if (typeof d.availabilityNotes === "string") setAvailabilityNotes(d.availabilityNotes);
        if (typeof d.pricePaise === "number") setPriceRupees(String(d.pricePaise / 100));
        if (typeof d.maxBudgetPaise === "number") setPriceRupees(String(d.maxBudgetPaise / 100));
        if (typeof d.isNegotiable === "boolean") setIsNegotiable(d.isNegotiable);
        if (typeof d.eventDate === "string") setEventDate(d.eventDate);
        if (typeof d.claimPrompt === "string") setClaimPrompt(d.claimPrompt);
      })
      .catch(() => setErr("Could not load listing for editing."))
      .finally(() => setLoadingEdit(false));
  }, [editShortId]);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const allowedCats = categories.filter((c) => c.allowedKinds.includes(kind));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      let details: Record<string, unknown> = {};
      if (kind === "lend") {
        details = {
          condition,
          rentPerDayPaise: Math.max(0, Math.round(Number(rentRupees || "0") * 100)),
          depositPaise: Math.max(0, Math.round(Number(depositRupees || "0") * 100)),
          minBorrowDays: Math.max(1, Math.min(90, Number(minBorrowDays || "1"))),
          maxBorrowDays: Math.max(1, Math.min(365, Number(maxBorrowDays || "30"))),
          ...(availabilityNotes.trim() ? { availabilityNotes: availabilityNotes.trim() } : {}),
        };
      } else if (kind === "sell") {
        details = {
          condition,
          pricePaise: Math.max(0, Math.round(Number(priceRupees || "0") * 100)),
          isNegotiable,
        };
      } else if (kind === "lost" || kind === "found") {
        details = {
          eventDate,
          ...(claimPrompt.trim() ? { claimPrompt: claimPrompt.trim() } : {}),
        };
      } else {
        details = {
          maxBudgetPaise: priceRupees.trim()
            ? Math.max(0, Math.round(Number(priceRupees) * 100))
            : null,
          isNegotiable,
        };
      }

      const res = editingId
        ? await apiFetch<{
            listing: { id: string; shortId: string; slug: string; kind: ListingKind; community: { slug: string } };
          }>(`/listings/${editingId}`, {
            method: "PATCH",
            body: JSON.stringify({
              communityId,
              categoryId,
              title: title.trim(),
              description: description.trim(),
              approxArea: approxArea.trim() || null,
              details,
            }),
          })
        : await apiFetch<{
            listing: { id: string; shortId: string; slug: string; kind: ListingKind; community: { slug: string } };
          }>("/listings", {
            method: "POST",
            idemKey: makeIdemKey("list"),
            body: JSON.stringify({
              kind,
              communityId,
              categoryId,
              title: title.trim(),
              description: description.trim(),
              ...(approxArea.trim() ? { approxArea: approxArea.trim() } : {}),
              details,
            }),
          });

      if (file) {
        try {
          const presign = await apiFetch<{ imageId: string; uploadUrl: string }>(
            `/listings/${res.listing.id}/images/presign`,
            {
              method: "POST",
              idemKey: makeIdemKey("img"),
              body: JSON.stringify({ mimeType: file.type, byteSize: file.size }),
            },
          );
          const putRes = await fetch(presign.uploadUrl, {
            method: "PUT",
            headers: { "Content-Type": file.type },
            body: file,
          });
          if (putRes.ok) {
            await apiFetch(`/listings/${res.listing.id}/images/${presign.imageId}/confirm`, {
              method: "POST",
            });
          }
        } catch {
          // Listing is already created; do not trap user on form if optional image upload is unavailable.
        }
      }

      router.push(buildListingPath(res.listing));
    } catch (error) {
      setErr(
        error instanceof ApiClientError
          ? error.message
          : "Could not save listing. Please sign in and verify your email first.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (loadingEdit) {
    return <div className="mx-auto max-w-2xl py-16 text-center text-sm text-[#5C4E44]">Loading listing…</div>;
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-2">
        <Link href={editingId ? "/dashboard?tab=listings" : "/marketplace"} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5C4E44] hover:text-[#A63D19]">
          <ArrowLeftIcon className="h-3.5 w-3.5" />
          <span>{editingId ? "Back to My Listings" : "Back to Marketplace"}</span>
        </Link>
        <h1 className="text-2xl font-extrabold tracking-tight text-[#241A14] sm:text-3xl">
          {editingId ? "Edit listing" : "List an item"}
        </h1>
        <p className="inline-flex items-center gap-1.5 text-xs text-[#5C4E44]">
          <ShieldCheckIcon className="h-3.5 w-3.5 text-[#A63D19]" />
          <span>Photos are verified, EXIF/GPS-stripped, and converted to WebP automatically.</span>
        </p>
      </div>

      {err && (
        <div role="alert" aria-live="polite" className="rounded-xl border border-[#F5D0D0] bg-[#FDF0F0] px-4 py-3 text-sm text-[#9B2C2C]">
          {err}
        </div>
      )}

      <form onSubmit={submit} className="card space-y-5 p-6">
        {kind === "lend" && (
          <p className="rounded-lg border border-[#F1DEB3] bg-[#FDF6E7] px-3 py-2 text-xs text-[#6B440A]">
            {CASH_DISCLAIMER}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-xs font-medium text-[#241A14]">
            Listing type
            <select
              value={kind}
              disabled={Boolean(editingId)}
              onChange={(e) => {
                const next = e.target.value as ListingKind;
                setKind(next);
                const first = categories.find((c) => c.allowedKinds.includes(next));
                if (first) setCategoryId(first.id);
              }}
              className="input mt-1 disabled:opacity-60"
            >
              <option value="lend">Borrow &amp; Lend</option>
              <option value="sell">Buy &amp; Sell</option>
              <option value="lost">Lost</option>
              <option value="found">Found</option>
              <option value="wanted">Wanted</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-[#241A14]">
            Community
            <select value={communityId} onChange={(e) => setCommunityId(e.target.value)} className="input mt-1">
              {communities.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-[#241A14]">
            Category
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="input mt-1">
              {allowedCats.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
        </div>

        <label className="block text-xs font-medium text-[#241A14]">
          Item title <span className="tabular-nums text-[#5C4E44]">({title.length}/120)</span>
          <input
            type="text"
            required
            minLength={3}
            maxLength={120}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="input mt-1"
            placeholder="e.g., Fujifilm X-T30 Camera Kit"
          />
        </label>

        <label className="block text-xs font-medium text-[#241A14]">
          Description
          <textarea
            required
            minLength={10}
            maxLength={4000}
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="input mt-1"
            placeholder="Share condition, what’s included, and preferred pickup times…"
          />
        </label>

        <label className="block text-xs font-medium text-[#241A14]">
          General area / landmark (leave out full address)
          <input
            type="text"
            maxLength={80}
            value={approxArea}
            onChange={(e) => setApproxArea(e.target.value)}
            className="input mt-1"
            placeholder="e.g., Malviya Nagar or Central Library"
          />
        </label>

        {kind === "lend" && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-xs font-medium text-[#241A14]">
                Rent per day (₹)
                <input type="number" min="0" value={rentRupees} onChange={(e) => setRentRupees(e.target.value)} className="input mt-1 tabular-nums" />
              </label>
              <label className="block text-xs font-medium text-[#241A14]">
                Refundable deposit (₹)
                <input type="number" min="0" value={depositRupees} onChange={(e) => setDepositRupees(e.target.value)} className="input mt-1 tabular-nums" />
              </label>
              <label className="block text-xs font-medium text-[#241A14]">
                Condition
                <select value={condition} onChange={(e) => setCondition(e.target.value)} className="input mt-1">
                  <option value="new">New</option>
                  <option value="like_new">Like New</option>
                  <option value="good">Good</option>
                  <option value="fair">Fair</option>
                  <option value="poor">Poor</option>
                </select>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-[#241A14]">
                Min borrow days
                <input type="number" min="1" max="90" value={minBorrowDays} onChange={(e) => setMinBorrowDays(e.target.value)} className="input mt-1 tabular-nums" />
              </label>
              <label className="block text-xs font-medium text-[#241A14]">
                Max borrow days
                <input type="number" min="1" max="365" value={maxBorrowDays} onChange={(e) => setMaxBorrowDays(e.target.value)} className="input mt-1 tabular-nums" />
              </label>
            </div>
            <label className="block text-xs font-medium text-[#241A14]">
              Availability &amp; pickup schedule (optional)
              <input
                type="text"
                maxLength={300}
                value={availabilityNotes}
                onChange={(e) => setAvailabilityNotes(e.target.value)}
                className="input mt-1"
                placeholder="e.g., Weekdays after 5 PM or weekends; unavailable during exams"
              />
            </label>
            <p className="text-xs text-[#5C4E44]">
              Any future dates stay open for requests automatically; approved bookings block overlapping dates.
            </p>
          </div>
        )}

        {(kind === "sell" || kind === "wanted") && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-[#241A14]">
              {kind === "sell" ? "Price (₹)" : "Max budget (₹)"}
              <input type="number" min="0" value={priceRupees} onChange={(e) => setPriceRupees(e.target.value)} className="input mt-1 tabular-nums" />
            </label>
            <label className="flex cursor-pointer items-center gap-2 pt-6 text-xs font-medium text-[#241A14]">
              <input type="checkbox" checked={isNegotiable} onChange={(e) => setIsNegotiable(e.target.checked)} />
              Price is negotiable
            </label>
          </div>
        )}

        {(kind === "lost" || kind === "found") && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-[#241A14]">
              Event date
              <input type="date" required value={eventDate} onChange={(e) => setEventDate(e.target.value)} className="input mt-1" />
            </label>
            <label className="block text-xs font-medium text-[#241A14]">
              Public claim question (optional)
              <input type="text" maxLength={240} value={claimPrompt} onChange={(e) => setClaimPrompt(e.target.value)} className="input mt-1" placeholder="e.g., What sticker is on the back?" />
            </label>
          </div>
        )}

        <div className="space-y-2">
          <label className="block text-xs font-medium text-[#241A14]">
            {editingId ? "Add another photo (optional, JPEG/PNG/WebP ≤ 5 MB)" : "Photo (optional, JPEG/PNG/WebP ≤ 5 MB)"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="mt-1.5 block w-full text-xs text-[#5C4E44] file:mr-3 file:rounded-full file:border-0 file:bg-[#F5EFE6] file:px-3.5 file:py-1.5 file:text-xs file:font-semibold file:text-[#241A14] hover:file:bg-[#EAE0D2]"
            />
          </label>
          {previewUrl && (
            <div className="aspect-[4/3] w-48 overflow-hidden rounded-xl border border-[#EAE0D2] bg-[#F5EFE6]">
              <img src={previewUrl} alt="Selected upload preview" width={400} height={300} className="h-full w-full object-cover" />
            </div>
          )}
        </div>

        <button type="submit" disabled={busy} className="btn-primary w-full">
          {busy ? "Saving…" : editingId ? "Save Changes" : "Publish Listing"}
        </button>
      </form>
    </div>
  );
}

export default function NewListingPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-sm text-[#5C4E44]">Loading…</div>}>
      <ListingFormInner />
    </Suspense>
  );
}
