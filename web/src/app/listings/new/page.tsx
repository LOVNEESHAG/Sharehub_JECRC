"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  apiFetch,
  ApiClientError,
  buildListingPath,
  CASH_DISCLAIMER,
  makeIdemKey,
  type CategoryDto,
  type CommunityDto,
  type ListingKind,
} from "@/lib/api";

export default function NewListingPage() {
  const router = useRouter();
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
  const [priceRupees, setPriceRupees] = useState("0");
  const [isNegotiable, setIsNegotiable] = useState(true);
  const [eventDate, setEventDate] = useState(new Date().toISOString().slice(0, 10));
  const [claimPrompt, setClaimPrompt] = useState("");
  const [file, setFile] = useState<File | null>(null);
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
        if (comm.data[0]) setCommunityId(comm.data[0].id);
        const firstAllowed = cat.data.find((c) => c.allowedKinds.includes("lend"));
        if (firstAllowed) setCategoryId(firstAllowed.id);
      })
      .catch(() => {});
  }, []);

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

      const res = await apiFetch<{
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

      // Optional 12-step quarantined R2 image upload flow
      if (file) {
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
      }

      router.push(buildListingPath(res.listing));
    } catch (error) {
      setErr(
        error instanceof ApiClientError
          ? error.message
          : "Could not create listing. Please sign in and verify your email first.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Post a Listing</h1>
        <p className="mt-1 text-xs text-slate-500">
          Images are scanned, EXIF/GPS-stripped, and converted to WebP before becoming public.
        </p>
      </div>

      {err && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {err}
        </div>
      )}

      <form onSubmit={submit} className="card space-y-4 p-6">
        {kind === "lend" && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {CASH_DISCLAIMER}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-xs font-medium text-slate-700">
            Type
            <select
              value={kind}
              onChange={(e) => {
                const next = e.target.value as ListingKind;
                setKind(next);
                const first = categories.find((c) => c.allowedKinds.includes(next));
                if (first) setCategoryId(first.id);
              }}
              className="input mt-1"
            >
              <option value="lend">Borrow &amp; Lend</option>
              <option value="sell">Buy &amp; Sell</option>
              <option value="lost">Lost</option>
              <option value="found">Found</option>
              <option value="wanted">Wanted</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Community
            <select
              value={communityId}
              onChange={(e) => setCommunityId(e.target.value)}
              className="input mt-1"
            >
              {communities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Category
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="input mt-1"
            >
              {allowedCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block text-xs font-medium text-slate-700">
          Title
          <input
            type="text"
            required
            minLength={3}
            maxLength={120}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="input mt-1"
          />
        </label>

        <label className="block text-xs font-medium text-slate-700">
          Description
          <textarea
            required
            minLength={10}
            maxLength={4000}
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="input mt-1"
          />
        </label>

        <label className="block text-xs font-medium text-slate-700">
          Approximate area / landmark (never full address!)
          <input
            type="text"
            maxLength={80}
            value={approxArea}
            onChange={(e) => setApproxArea(e.target.value)}
            className="input mt-1"
            placeholder="e.g., Central Library"
          />
        </label>

        {kind === "lend" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-xs font-medium text-slate-700">
              Rent per day (₹)
              <input type="number" min="0" value={rentRupees} onChange={(e) => setRentRupees(e.target.value)} className="input mt-1" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Deposit (₹)
              <input type="number" min="0" value={depositRupees} onChange={(e) => setDepositRupees(e.target.value)} className="input mt-1" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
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
        )}

        {(kind === "sell" || kind === "wanted") && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              {kind === "sell" ? "Price (₹)" : "Max Budget (₹)"}
              <input type="number" min="0" value={priceRupees} onChange={(e) => setPriceRupees(e.target.value)} className="input mt-1" />
            </label>
            <label className="flex items-center gap-2 pt-6 text-xs font-medium text-slate-700">
              <input type="checkbox" checked={isNegotiable} onChange={(e) => setIsNegotiable(e.target.checked)} />
              Negotiable
            </label>
          </div>
        )}

        {(kind === "lost" || kind === "found") && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              Event date
              <input type="date" required value={eventDate} onChange={(e) => setEventDate(e.target.value)} className="input mt-1" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Public claim question (optional)
              <input type="text" maxLength={240} value={claimPrompt} onChange={(e) => setClaimPrompt(e.target.value)} className="input mt-1" placeholder="e.g., What sticker is on the back?" />
            </label>
          </div>
        )}

        <label className="block text-xs font-medium text-slate-700">
          Photo (optional, JPEG/PNG/WebP ≤ 5 MB)
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="mt-1 block w-full text-xs text-slate-600"
          />
        </label>

        <button type="submit" disabled={busy} className="btn-primary w-full">
          {busy ? "Publishing..." : "Publish Listing"}
        </button>
      </form>
    </div>
  );
}
