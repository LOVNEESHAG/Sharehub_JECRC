"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  apiFetch,
  ApiClientError,
  CASH_DISCLAIMER,
  makeIdemKey,
  type ListingDetailDto,
} from "@/lib/api";

interface BlockedRange {
  startDate: string;
  endDate: string;
}

export function ListingDetailClient({ listing }: { listing: ListingDetailDto }) {
  const [blocked, setBlocked] = useState<BlockedRange[]>([]);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [message, setMessage] = useState("");
  const [offeredPrice, setOfferedPrice] = useState("");
  const [proofDetails, setProofDetails] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState("spam");
  const [reportDetails, setReportDetails] = useState("");

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (listing.kind !== "lend") return;
    apiFetch<{ blockedRanges: BlockedRange[] }>(`/listings/${listing.shortId}/availability`)
      .then((res) => setBlocked(res.blockedRanges ?? []))
      .catch(() => setBlocked([]));
  }, [listing.kind, listing.shortId]);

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
        text: "Borrow request sent! Track approval, handover, and return in your Dashboard.",
      });
      setMessage("");
    } catch (err) {
      const text =
        err instanceof ApiClientError
          ? err.code === "UNAUTHORIZED"
            ? "Please sign in to send a borrow request."
            : err.message
          : "Could not send request. Please try again.";
      setStatusMsg({ kind: "err", text });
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
        text: "Enquiry sent privately. The owner decides if/when to share contact details.",
      });
      setMessage("");
      setOfferedPrice("");
    } catch (err) {
      const text =
        err instanceof ApiClientError
          ? err.code === "UNAUTHORIZED"
            ? "Please sign in to send an enquiry."
            : err.message
          : "Could not send enquiry.";
      setStatusMsg({ kind: "err", text });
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
        text: "Private claim submitted. Only you, the listing owner, and moderators can view your proof.",
      });
      setProofDetails("");
    } catch (err) {
      const text =
        err instanceof ApiClientError
          ? err.code === "UNAUTHORIZED"
            ? "Please sign in to submit a claim."
            : err.message
          : "Could not submit claim.";
      setStatusMsg({ kind: "err", text });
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
          className={`rounded-lg border px-4 py-3 text-sm ${
            statusMsg.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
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

      {listing.kind === "lend" && (
        <form onSubmit={handleBorrow} className="card space-y-3 p-4">
          <h2 className="text-base font-semibold text-slate-900">Request to Borrow</h2>
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {CASH_DISCLAIMER}
          </p>
          {blocked.length > 0 && (
            <div className="text-xs text-slate-600">
              <span className="font-semibold">Booked dates (half-open): </span>
              {blocked.map((r, i) => (
                <span key={i} className="mr-2 inline-block rounded bg-slate-100 px-1.5 py-0.5">
                  {r.startDate} → {r.endDate}
                </span>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-slate-700">
              Pickup date
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="input mt-1"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Return date
              <input
                type="date"
                required
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="input mt-1"
              />
            </label>
          </div>
          <label className="block text-xs font-medium text-slate-700">
            Note to owner (optional)
            <textarea
              rows={2}
              maxLength={500}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="input mt-1"
              placeholder="When can you pick it up?"
            />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? "Sending..." : "Send Borrow Request"}
          </button>
        </form>
      )}

      {(listing.kind === "sell" || listing.kind === "wanted") && (
        <form onSubmit={handleEnquiry} className="card space-y-3 p-4">
          <h2 className="text-base font-semibold text-slate-900">
            {listing.kind === "sell" ? "Send Private Enquiry" : "Respond to Wanted Post"}
          </h2>
          <p className="text-xs text-slate-500">
            Personal contact details stay hidden until the owner chooses to share them.
          </p>
          <label className="block text-xs font-medium text-slate-700">
            Message
            <textarea
              required
              rows={3}
              maxLength={1000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="input mt-1"
              placeholder="Introduce yourself and ask about availability..."
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Offered price in ₹ (optional)
            <input
              type="number"
              min="0"
              step="1"
              value={offeredPrice}
              onChange={(e) => setOfferedPrice(e.target.value)}
              className="input mt-1"
            />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? "Sending..." : "Send Enquiry"}
          </button>
        </form>
      )}

      {(listing.kind === "lost" || listing.kind === "found") && (
        <form onSubmit={handleClaim} className="card space-y-3 p-4">
          <h2 className="text-base font-semibold text-slate-900">Submit Private Claim</h2>
          <p className="text-xs text-slate-500">
            Your proof is strictly private and never shown publicly, in search, or in email alerts.
          </p>
          {typeof listing.details.claimPrompt === "string" && (
            <p className="rounded-md bg-teal-50 px-3 py-2 text-xs text-teal-900">
              <span className="font-semibold">Prompt: </span>
              {listing.details.claimPrompt}
            </p>
          )}
          <label className="block text-xs font-medium text-slate-700">
            Verification details (min 10 chars)
            <textarea
              required
              minLength={10}
              maxLength={1500}
              rows={3}
              value={proofDetails}
              onChange={(e) => setProofDetails(e.target.value)}
              className="input mt-1"
              placeholder="Describe unique marks, contents, serial suffix, etc."
            />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? "Submitting..." : "Submit Private Claim"}
          </button>
        </form>
      )}

      <div className="pt-1">
        <button
          type="button"
          onClick={() => setReportOpen((v) => !v)}
          className="text-xs font-medium text-slate-500 hover:text-rose-700"
        >
          {reportOpen ? "Cancel report" : "Report this listing"}
        </button>
        {reportOpen && (
          <form onSubmit={handleReport} className="card mt-2 space-y-2.5 p-3.5">
            <select
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              className="input"
            >
              <option value="spam">Spam</option>
              <option value="scam">Scam / Fraud</option>
              <option value="fake_listing">Fake listing</option>
              <option value="prohibited_item">Prohibited item</option>
              <option value="privacy_leak">Privacy leak</option>
              <option value="harassment">Harassment</option>
              <option value="other">Other</option>
            </select>
            <textarea
              rows={2}
              maxLength={1500}
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              className="input"
              placeholder="Briefly explain the issue (optional)"
            />
            <button type="submit" disabled={busy} className="btn-secondary">
              Submit Report
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
