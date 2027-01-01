"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { CheckIcon, ClockIcon, EditIcon, ShareIcon, ShieldCheckIcon, TrashIcon } from "@/components/Icons";
import {
  apiFetch,
  ApiClientError,
  CASH_DISCLAIMER,
  formatInrFromPaise,
  makeIdemKey,
  type ListingDetailDto,
} from "@/lib/api";

interface BlockedRange {
  startDate: string;
  endDate: string;
}

export function ListingDetailClient({ listing }: { listing: ListingDetailDto }) {
  const router = useRouter();
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [blocked, setBlocked] = useState<BlockedRange[]>([]);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [message, setMessage] = useState("");
  const [offeredPrice, setOfferedPrice] = useState("");
  const [proofDetails, setProofDetails] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState("spam");
  const [reportDetails, setReportDetails] = useState("");
  const [copied, setCopied] = useState(false);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<{ user: { id: string } }>("/me")
      .then((res) => {
        if (active) setViewerId(res.user.id);
      })
      .catch(() => {
        if (active) setViewerId(null);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (listing.kind !== "lend") return;
    apiFetch<{ blockedRanges: BlockedRange[] }>(`/listings/${listing.shortId}/availability`)
      .then((res) => setBlocked(res.blockedRanges ?? []))
      .catch(() => setBlocked([]));
  }, [listing.kind, listing.shortId]);

  const isOwner = viewerId === listing.owner.id;

  const handleDeleteOwn = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiFetch(`/listings/${listing.id}`, { method: "DELETE" });
      router.push("/dashboard?tab=listings");
      router.refresh();
    } catch (err) {
      setStatusMsg({
        kind: "err",
        text: err instanceof ApiClientError ? err.message : "Could not remove listing.",
      });
      setBusy(false);
    }
  };

  const estimate = useMemo(() => {
    if (listing.kind !== "lend" || !startDate || !endDate) return null;
    const ms = Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`);
    const days = Math.round(ms / 86_400_000);
    if (!Number.isFinite(days) || days <= 0) return { invalid: true as const };
    const perDay = Number(listing.details.rentPerDayPaise ?? 0);
    const depositPaise = Number(listing.details.depositPaise ?? 0);
    return {
      invalid: false as const,
      days,
      rentTotalPaise: days * perDay,
      depositPaise,
    };
  }, [listing.kind, listing.details.rentPerDayPaise, listing.details.depositPaise, startDate, endDate]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleBorrow = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiFetch(`/listings/${listing.shortId}/borrow-requests`, {
        method: "POST",
        idemKey: makeIdemKey("borrow"),
        body: JSON.stringify({
          startDate,
          endDate,
          message: message.trim() || undefined,
        }),
      });
      setStatusMsg({
        kind: "ok",
        text: "Borrow request sent! Track approval and handover in your Dashboard.",
      });
      setMessage("");
    } catch (err) {
      setStatusMsg({
        kind: "err",
        text:
          err instanceof ApiClientError
            ? err.code === "UNAUTHORIZED"
              ? "Please sign in to send a borrow request."
              : err.message
            : "Could not send request. Please try again.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleEnquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    try {
      const paise = offeredPrice.trim() ? Math.round(Number(offeredPrice) * 100) : undefined;
      await apiFetch(`/listings/${listing.shortId}/enquiries`, {
        method: "POST",
        idemKey: makeIdemKey("enq"),
        body: JSON.stringify({
          message: message.trim(),
          ...(paise !== undefined && Number.isFinite(paise) && paise >= 0
            ? { offeredPricePaise: paise }
            : {}),
        }),
      });
      setStatusMsg({
        kind: "ok",
        text: "Enquiry sent privately. The owner decides if and when to share contact details.",
      });
      setMessage("");
      setOfferedPrice("");
    } catch (err) {
      setStatusMsg({
        kind: "err",
        text:
          err instanceof ApiClientError
            ? err.code === "UNAUTHORIZED"
              ? "Please sign in to send an enquiry."
              : err.message
            : "Could not send enquiry.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiFetch(`/listings/${listing.shortId}/claims`, {
        method: "POST",
        idemKey: makeIdemKey("claim"),
        body: JSON.stringify({ proofDetails: proofDetails.trim() }),
      });
      setStatusMsg({
        kind: "ok",
        text: "Private claim submitted. Only you, the owner, and moderators can view your proof.",
      });
      setProofDetails("");
    } catch (err) {
      setStatusMsg({
        kind: "err",
        text:
          err instanceof ApiClientError
            ? err.code === "UNAUTHORIZED"
              ? "Please sign in to submit a claim."
              : err.message
            : "Could not submit claim.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiFetch("/reports", {
        method: "POST",
        idemKey: makeIdemKey("rep"),
        body: JSON.stringify({
          targetType: "listing",
          targetId: listing.id,
          reason: reportReason,
          details: reportDetails.trim() || undefined,
        }),
      });
      setStatusMsg({ kind: "ok", text: "Report submitted to moderators." });
      setReportOpen(false);
      setReportDetails("");
    } catch (err) {
      setStatusMsg({
        kind: "err",
        text: err instanceof ApiClientError ? err.message : "Could not submit report.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {statusMsg && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-4 py-3 text-sm ${
            statusMsg.kind === "ok"
              ? "border-[#CBE6D7] bg-[#EEF7F2] text-[#1E6043]"
              : "border-[#F5D0D0] bg-[#FDF0F0] text-[#9B2C2C]"
          }`}
        >
          {statusMsg.text}{" "}
          {statusMsg.text.includes("sign in") && (
            <Link href="/auth" className="font-semibold underline">
              Sign in
            </Link>
          )}
        </div>
      )}

      {isOwner ? (
        <div className="card shadow-soft space-y-4 p-5">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-[#241A14]">You own this listing</h2>
            <p className="text-xs text-[#5C4E44]">
              Edit details, review incoming requests, or remove this item anytime.
            </p>
          </div>
          {listing.kind === "lend" && typeof listing.details.availabilityNotes === "string" && (
            <p className="rounded-xl bg-[#F5EFE6] px-3.5 py-2.5 text-xs text-[#463A32]">
              <span className="font-semibold">Availability: </span>
              {listing.details.availabilityNotes}
            </p>
          )}
          <div className="flex flex-col gap-2">
            <Link href={`/listings/new?edit=${listing.shortId}`} className="btn-primary w-full">
              <EditIcon className="h-4 w-4" />
              <span>Edit listing</span>
            </Link>
            <Link
              href={
                listing.kind === "lend"
                  ? "/dashboard?tab=borrows"
                  : listing.kind === "lost" || listing.kind === "found"
                    ? "/dashboard?tab=claims"
                    : "/dashboard?tab=enquiries"
              }
              className="btn-secondary w-full"
            >
              Manage requests in Dashboard
            </Link>
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="btn-ghost w-full !text-xs !text-[#9B2C2C] hover:!bg-[#FDF0F0]"
              >
                <TrashIcon className="h-3.5 w-3.5" />
                <span>Remove listing</span>
              </button>
            ) : (
              <div className="space-y-2 rounded-xl border border-[#F5D0D0] bg-[#FDF0F0] p-3 text-xs">
                <p className="font-medium text-[#9B2C2C]">Remove this listing permanently?</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleDeleteOwn}
                    className="btn-primary !bg-[#9B2C2C] !min-h-[34px] !text-xs hover:!bg-[#7F2323]"
                  >
                    {busy ? "Removing…" : "Confirm remove"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="btn-secondary !min-h-[34px] !text-xs"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {listing.kind === "lend" && (
            <form onSubmit={handleBorrow} className="card shadow-soft space-y-4 p-5">
              <div className="space-y-1">
                <h2 className="text-base font-bold text-[#241A14]">Request to borrow</h2>
                <p className="text-xs text-[#5C4E44]">
                  Half-open booking dates (back-to-back allowed) ·{" "}
                  {Number(listing.details.minBorrowDays ?? 1)}–{Number(listing.details.maxBorrowDays ?? 30)} days.
                </p>
              </div>
              {typeof listing.details.availabilityNotes === "string" && (
                <p className="rounded-xl bg-[#F5EFE6] px-3 py-2 text-xs text-[#463A32]">
                  <span className="font-semibold">Schedule: </span>
                  {listing.details.availabilityNotes}
                </p>
              )}

          {blocked.length > 0 && (
            <div className="space-y-1.5 rounded-xl bg-[#F5EFE6] p-3 text-xs text-[#5C4E44]">
              <p className="inline-flex items-center gap-1.5 font-semibold text-[#241A14]">
                <ClockIcon className="h-3.5 w-3.5 text-[#A63D19]" />
                Booked ranges
              </p>
              <div className="flex flex-wrap gap-1.5">
                {blocked.map((r, i) => (
                  <span key={i} className="tabular-nums rounded-full border border-[#EAE0D2] bg-white px-2.5 py-0.5">
                    {r.startDate} → {r.endDate}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-[#241A14]">
              Pickup
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="input mt-1"
              />
            </label>
            <label className="block text-xs font-medium text-[#241A14]">
              Return
              <input
                type="date"
                required
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="input mt-1"
              />
            </label>
          </div>

          {estimate && (
            <div
              className={`space-y-1 rounded-xl px-3.5 py-2.5 text-xs ${
                estimate.invalid
                  ? "bg-[#FDF0F0] text-[#9B2C2C]"
                  : "border border-[#CBE6D7] bg-[#EEF7F2] text-[#1E6043]"
              }`}
            >
              {estimate.invalid ? (
                <p className="font-medium">Return date must be after pickup date.</p>
              ) : (
                <>
                  <div className="flex justify-between tabular-nums">
                    <span>Estimated rent ({estimate.days} day{estimate.days === 1 ? "" : "s"})</span>
                    <span className="font-semibold">{formatInrFromPaise(estimate.rentTotalPaise)}</span>
                  </div>
                  <div className="flex justify-between tabular-nums">
                    <span>Refundable cash deposit</span>
                    <span className="font-semibold">{formatInrFromPaise(estimate.depositPaise)}</span>
                  </div>
                </>
              )}
            </div>
          )}

          <label className="block text-xs font-medium text-[#241A14]">
            Pickup note (optional)
            <textarea
              rows={2}
              maxLength={500}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="input mt-1"
              placeholder="e.g., Can pick up near Main Gate after 4 PM…"
            />
          </label>

          <p className="rounded-lg border border-[#F1DEB3] bg-[#FDF6E7] px-3 py-2 text-xs text-[#6B440A]">
            {CASH_DISCLAIMER}
          </p>

          <button type="submit" disabled={busy || Boolean(estimate?.invalid)} className="btn-primary w-full">
            {busy ? "Sending…" : "Send borrow request"}
          </button>
        </form>
      )}

      {(listing.kind === "sell" || listing.kind === "wanted") && (
        <form onSubmit={handleEnquiry} className="card shadow-soft space-y-4 p-5">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-[#241A14]">
              {listing.kind === "sell" ? "Ask about this item" : "Offer your item"}
            </h2>
            <p className="text-xs text-[#5C4E44]">
              Contact details stay private until the owner approves sharing.
            </p>
          </div>
          <label className="block text-xs font-medium text-[#241A14]">
            Message
            <textarea
              required
              rows={3}
              maxLength={1000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="input mt-1"
              placeholder="Ask about condition or a good time to meet…"
            />
          </label>
          <label className="block text-xs font-medium text-[#241A14]">
            Offered price in ₹ (optional)
            <input
              type="number"
              min="0"
              step="1"
              value={offeredPrice}
              onChange={(e) => setOfferedPrice(e.target.value)}
              className="input mt-1 tabular-nums"
              placeholder="e.g., 500"
            />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? "Sending…" : "Send enquiry"}
          </button>
        </form>
      )}

      {(listing.kind === "lost" || listing.kind === "found") && (
        <form onSubmit={handleClaim} className="card shadow-soft space-y-4 p-5">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-[#241A14]">Submit private claim</h2>
            <p className="inline-flex items-start gap-1.5 text-xs text-[#5C4E44]">
              <ShieldCheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#A63D19]" />
              <span>Your proof is never shown publicly or included in email alerts.</span>
            </p>
          </div>
          {typeof listing.details.claimPrompt === "string" && (
            <p className="rounded-lg border border-[#F0DCD7] bg-[#FBF1EE] px-3 py-2 text-xs text-[#241A14]">
              <span className="font-semibold">Prompt: </span>
              {listing.details.claimPrompt}
            </p>
          )}
          <label className="block text-xs font-medium text-[#241A14]">
            Verification details (min 10 chars)
            <textarea
              required
              minLength={10}
              maxLength={1500}
              rows={3}
              value={proofDetails}
              onChange={(e) => setProofDetails(e.target.value)}
              className="input mt-1"
              placeholder="Describe unique marks, stickers, contents, or serial suffix…"
            />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? "Submitting…" : "Submit claim"}
          </button>
        </form>
      )}
        </>
      )}

      <div className="flex items-center justify-between gap-2 px-1">
        <button
          type="button"
          onClick={copyLink}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5C4E44] transition hover:text-[#241A14]"
        >
          {copied ? <CheckIcon className="h-3.5 w-3.5 text-[#1D5E4C]" /> : <ShareIcon className="h-3.5 w-3.5" />}
          <span>{copied ? "Link copied" : "Share listing"}</span>
        </button>

        {!isOwner && (
          <button
            type="button"
            onClick={() => setReportOpen((v) => !v)}
            className="text-xs font-medium text-[#5C4E44] transition hover:text-[#9B2C2C]"
          >
            {reportOpen ? "Cancel report" : "Report listing"}
          </button>
        )}
      </div>

      {!isOwner && reportOpen && (
        <form onSubmit={handleReport} className="card space-y-2.5 p-4">
          <label className="block text-xs font-medium text-[#241A14]">
            Reason
            <select
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              className="input mt-1"
            >
              <option value="spam">Spam</option>
              <option value="scam">Scam / Fraud</option>
              <option value="fake_listing">Fake listing</option>
              <option value="prohibited_item">Prohibited item</option>
              <option value="privacy_leak">Privacy leak</option>
              <option value="harassment">Harassment</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-[#241A14]">
            Details (optional)
            <textarea
              rows={2}
              maxLength={1500}
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              className="input mt-1"
              placeholder="Briefly describe the issue…"
            />
          </label>
          <button type="submit" disabled={busy} className="btn-secondary !text-xs">
            Submit report
          </button>
        </form>
      )}
    </div>
  );
}
