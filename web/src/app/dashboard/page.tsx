"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import {
  EditIcon,
  LogOutIcon,
  PlusIcon,
  ShieldCheckIcon,
  TrashIcon,
} from "@/components/Icons";
import {
  apiFetch,
  ApiClientError,
  buildListingPath,
  CASH_DISCLAIMER,
  formatInrFromPaise,
  makeIdemKey,
  type CommunityDto,
  type ListingSummaryDto,
} from "@/lib/api";

type Tab = "borrows" | "listings" | "enquiries" | "claims" | "account";
const VALID_TABS: Tab[] = ["borrows", "listings", "enquiries", "claims", "account"];

interface MeDto {
  id: string;
  email: string;
  displayName: string;
  phone: string | null;
  phoneVerified: boolean;
  bio?: string | null;
  defaultCommunityId?: string | null;
  completedBorrowsCount?: number;
  role: string;
  status: string;
}

interface BorrowRow {
  id: string;
  status: string;
  startDate: string;
  endDate: string;
  agreedRentPaise: number;
  agreedDepositPaise: number;
  contactGrantId?: string | null;
}

interface EnquiryRow {
  id: string;
  message: string;
  status: string;
  ownerReply: string | null;
  contactGrantId?: string | null;
}

interface ClaimRow {
  id: string;
  proofDetails: string;
  status: string;
  contactGrantId?: string | null;
}

function DashboardInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab") as Tab | null;
  const [tab, setTab] = useState<Tab>(
    tabParam && VALID_TABS.includes(tabParam) ? tabParam : "borrows",
  );
  const [me, setMe] = useState<MeDto | null>(null);
  const [communities, setCommunities] = useState<CommunityDto[]>([]);
  const [borrowsRole, setBorrowsRole] = useState<"owner" | "borrower">("borrower");
  const [enquiryRole, setEnquiryRole] = useState<"received" | "sent">("received");
  const [claimRole, setClaimRole] = useState<"received" | "submitted">("received");
  const [borrows, setBorrows] = useState<BorrowRow[]>([]);
  const [myListings, setMyListings] = useState<ListingSummaryDto[]>([]);
  const [enquiries, setEnquiries] = useState<EnquiryRow[]>([]);
  const [claims, setClaims] = useState<ClaimRow[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Profile fields
  const [phoneInput, setPhoneInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [bioInput, setBioInput] = useState("");
  const [commInput, setCommInput] = useState("");

  // Inline confirmations / dispute state
  const [disputeId, setDisputeId] = useState<string | null>(null);
  const [disputeDetails, setDisputeDetails] = useState("");
  const [deleteListingId, setDeleteListingId] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const meRes = await apiFetch<{ user: MeDto }>("/me");
      setMe(meRes.user);
      setPhoneInput(meRes.user.phone ?? "");
      setNameInput(meRes.user.displayName);
      setBioInput(meRes.user.bio ?? "");
      setCommInput(meRes.user.defaultCommunityId ?? "");

      const [bRes, lRes, eRes, cRes, commRes] = await Promise.all([
        apiFetch<{ data: BorrowRow[] }>(`/borrow-requests?role=${borrowsRole}`),
        apiFetch<{ data: ListingSummaryDto[] }>("/my/listings"),
        apiFetch<{ data: EnquiryRow[] }>(`/enquiries?role=${enquiryRole}`),
        apiFetch<{ data: ClaimRow[] }>(`/claims?role=${claimRole}`),
        apiFetch<{ data: CommunityDto[] }>("/communities"),
      ]);
      setBorrows(bRes.data);
      setMyListings(lRes.data);
      setEnquiries(eRes.data);
      setClaims(cRes.data);
      setCommunities(commRes.data ?? []);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        router.push("/auth");
      }
    }
  }, [borrowsRole, enquiryRole, claimRole, router]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const switchTab = (next: Tab) => {
    setTab(next);
    setMsg(null);
    router.replace(next === "borrows" ? "/dashboard" : `/dashboard?tab=${next}`, { scroll: false });
  };

  const act = async (path: string, body?: unknown, label = "Updated.") => {
    setMsg(null);
    try {
      await apiFetch(path, {
        method: "POST",
        idemKey: makeIdemKey("dash"),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      setMsg({ kind: "ok", text: label });
      await loadAll();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof ApiClientError ? err.message : "Action failed." });
    }
  };

  const submitDispute = async (e: React.FormEvent, requestId: string) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetch(`/borrow-requests/${requestId}/dispute`, {
        method: "POST",
        idemKey: makeIdemKey("disp"),
        body: JSON.stringify({ reason: "dispute", details: disputeDetails.trim() }),
      });
      setDisputeId(null);
      setDisputeDetails("");
      setMsg({ kind: "ok", text: "Dispute opened. A moderator will review the booking." });
      await loadAll();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof ApiClientError ? err.message : "Could not open dispute." });
    }
  };

  const deleteListing = async (id: string) => {
    setMsg(null);
    try {
      await apiFetch(`/listings/${id}`, { method: "DELETE" });
      setDeleteListingId(null);
      setMsg({ kind: "ok", text: "Listing removed." });
      await loadAll();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof ApiClientError ? err.message : "Could not remove listing." });
    }
  };

  const logout = async (all = false) => {
    await apiFetch(all ? "/auth/logout-all" : "/auth/logout", { method: "POST" }).catch(() => {});
    window.dispatchEvent(new Event("cb:auth-changed"));
    router.push("/");
    router.refresh();
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetch("/me", {
        method: "PATCH",
        body: JSON.stringify({
          displayName: nameInput.trim(),
          phone: phoneInput.trim() || null,
          bio: bioInput.trim() || null,
          ...(commInput ? { defaultCommunityId: commInput } : {}),
        }),
      });
      setMsg({ kind: "ok", text: "Profile updated." });
      await loadAll();
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof ApiClientError ? err.message : "Could not update profile.",
      });
    }
  };

  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetch("/me", {
        method: "DELETE",
        body: JSON.stringify({ currentPassword: deletePassword }),
      });
      window.dispatchEvent(new Event("cb:auth-changed"));
      router.push("/");
      router.refresh();
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof ApiClientError ? err.message : "Could not delete account.",
      });
    }
  };

  if (!me) {
    return (
      <div className="space-y-6 py-4">
        <div className="h-28 animate-pulse rounded-2xl bg-[#F5EFE6]" />
        <div className="h-12 animate-pulse rounded-full bg-[#F5EFE6]" />
        <div className="h-44 animate-pulse rounded-2xl bg-[#F5EFE6]" />
      </div>
    );
  }

  const pendingCount = borrows.filter((b) => b.status === "pending").length;
  const activeCount = borrows.filter((b) =>
    ["approved", "handover_pending", "active", "return_pending"].includes(b.status),
  ).length;

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-5 rounded-2xl border border-[#EFE2C6] bg-[#FBF5E8] p-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-extrabold tracking-tight text-[#241A14] sm:text-3xl">
            {me.displayName}
          </h1>
          <p className="text-xs text-[#5C4E44]">
            {me.email} · Status: <span className="font-semibold capitalize text-[#241A14]">{me.status}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/listings/new" className="btn-primary">
            <PlusIcon className="h-4 w-4" />
            <span>List an Item</span>
          </Link>
          <button type="button" onClick={() => logout(false)} className="btn-secondary">
            <LogOutIcon className="h-4 w-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </section>

      <section className="grid grid-cols-3 divide-x divide-[#EAE0D2] border-y border-[#EAE0D2] py-4">
        <div className="px-3 sm:px-5">
          <p className="text-xs text-[#5C4E44]">Pending requests</p>
          <p className="tabular-nums text-2xl font-extrabold text-[#241A14]">{pendingCount}</p>
        </div>
        <div className="px-3 sm:px-5">
          <p className="text-xs text-[#5C4E44]">Active borrows</p>
          <p className="tabular-nums text-2xl font-extrabold text-[#A63D19]">{activeCount}</p>
        </div>
        <div className="px-3 sm:px-5">
          <p className="text-xs text-[#5C4E44]">My listings</p>
          <p className="tabular-nums text-2xl font-extrabold text-[#241A14]">{myListings.length}</p>
        </div>
      </section>

      {msg && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-4 py-2.5 text-sm ${
            msg.kind === "ok"
              ? "border-[#CBE6D7] bg-[#EEF7F2] text-[#1E6043]"
              : "border-[#F5D0D0] bg-[#FDF0F0] text-[#9B2C2C]"
          }`}
        >
          {msg.text}
        </div>
      )}

      <div role="tablist" aria-label="Dashboard sections" className="flex flex-wrap gap-2">
        {VALID_TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => switchTab(t)}
            className={`min-h-[38px] rounded-full px-4 text-sm font-medium capitalize transition ${
              tab === t
                ? "bg-[#A63D19] text-white"
                : "border border-[#EAE0D2] bg-white text-[#5C4E44] hover:bg-[#F5EFE6] hover:text-[#241A14]"
            }`}
          >
            {t === "account" ? "Profile" : t}
          </button>
        ))}
      </div>

      {tab === "borrows" && (
        <div className="space-y-4">
          <p className="rounded-xl border border-[#F1DEB3] bg-[#FDF6E7] px-3.5 py-2.5 text-xs text-[#6B440A]">
            {CASH_DISCLAIMER}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setBorrowsRole("borrower")}
              className={borrowsRole === "borrower" ? "btn-primary !min-h-[36px] !text-xs" : "btn-secondary !min-h-[36px] !text-xs"}
            >
              Borrowing
            </button>
            <button
              type="button"
              onClick={() => setBorrowsRole("owner")}
              className={borrowsRole === "owner" ? "btn-primary !min-h-[36px] !text-xs" : "btn-secondary !min-h-[36px] !text-xs"}
            >
              Lending
            </button>
          </div>
          {borrows.length === 0 ? (
            <div className="rounded-2xl border border-[#EAE0D2] bg-white p-8 text-center text-sm text-[#5C4E44]">
              No {borrowsRole === "borrower" ? "borrowing" : "lending"} requests yet.{" "}
              <Link href="/marketplace?kind=lend" className="font-semibold text-[#A63D19] hover:underline">
                Browse borrowable items
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
              {borrows.map((b) => (
                <div key={b.id} className="space-y-3 py-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <p className="tabular-nums font-semibold capitalize text-[#241A14]">
                        {b.status.replace("_", " ")} · {b.startDate} → {b.endDate}
                      </p>
                      <p className="tabular-nums text-xs text-[#5C4E44]">
                        Rent: {formatInrFromPaise(b.agreedRentPaise)} · Deposit: {formatInrFromPaise(b.agreedDepositPaise)}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {b.contactGrantId && (
                        <Link href={`/contacts/${b.contactGrantId}`} className="btn-secondary !min-h-[36px] !text-xs">
                          Contact
                        </Link>
                      )}
                      {borrowsRole === "owner" && b.status === "pending" && (
                        <>
                          <button type="button" onClick={() => act(`/borrow-requests/${b.id}/approve`, {}, "Approved!")} className="btn-primary !min-h-[36px] !text-xs">Approve</button>
                          <button type="button" onClick={() => act(`/borrow-requests/${b.id}/reject`, {}, "Rejected.")} className="btn-secondary !min-h-[36px] !text-xs">Reject</button>
                        </>
                      )}
                      {["approved", "handover_pending"].includes(b.status) && (
                        <button type="button" onClick={() => act(`/borrow-requests/${b.id}/confirm-handover`, { cashReceived: true }, "Handover confirmed!")} className="btn-primary !min-h-[36px] !text-xs">Confirm handover</button>
                      )}
                      {["active", "return_pending"].includes(b.status) && (
                        <button type="button" onClick={() => act(`/borrow-requests/${b.id}/confirm-return`, { depositReturned: true }, "Return confirmed!")} className="btn-primary !min-h-[36px] !text-xs">Confirm return</button>
                      )}
                      {["pending", "approved"].includes(b.status) && (
                        <button type="button" onClick={() => act(`/borrow-requests/${b.id}/cancel`, {}, "Cancelled.")} className="btn-secondary !min-h-[36px] !text-xs">Cancel</button>
                      )}
                      {["approved", "handover_pending", "active", "return_pending"].includes(b.status) && (
                        <button
                          type="button"
                          onClick={() => setDisputeId(disputeId === b.id ? null : b.id)}
                          className="btn-ghost !min-h-[36px] !text-xs !text-[#9B2C2C]"
                        >
                          Dispute
                        </button>
                      )}
                    </div>
                  </div>
                  {disputeId === b.id && (
                    <form onSubmit={(e) => submitDispute(e, b.id)} className="space-y-2 rounded-xl border border-[#F5D0D0] bg-[#FDF0F0] p-4">
                      <label className="block text-xs font-medium text-[#9B2C2C]">
                        Describe the issue (min 10 chars)
                        <textarea
                          required
                          minLength={10}
                          maxLength={1500}
                          rows={2}
                          value={disputeDetails}
                          onChange={(e) => setDisputeDetails(e.target.value)}
                          className="input mt-1 bg-white"
                          placeholder="Explain the handover or return issue…"
                        />
                      </label>
                      <div className="flex gap-2">
                        <button type="submit" className="btn-primary !bg-[#9B2C2C] !min-h-[34px] !text-xs hover:!bg-[#7F2323]">Submit dispute</button>
                        <button type="button" onClick={() => setDisputeId(null)} className="btn-secondary !min-h-[34px] !text-xs">Cancel</button>
                      </div>
                    </form>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "listings" && (
        myListings.length === 0 ? (
          <div className="rounded-2xl border border-[#EAE0D2] bg-white p-8 text-center space-y-3">
            <p className="text-sm text-[#5C4E44]">You haven&apos;t posted any listings yet.</p>
            <Link href="/listings/new" className="btn-primary">List your first item</Link>
          </div>
        ) : (
          <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
            {myListings.map((l) => (
              <div key={l.id} className="space-y-2 py-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={buildListingPath(l)} className="font-semibold text-[#241A14] hover:text-[#A63D19] hover:underline">
                      {l.title}
                    </Link>
                    <p className="text-xs capitalize text-[#5C4E44]">
                      {l.kind} · {l.status}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {l.status !== "hidden" && (
                      <Link href={`/listings/new?edit=${l.shortId}`} className="btn-secondary !min-h-[36px] !px-3 !text-xs">
                        <EditIcon className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => setDeleteListingId(deleteListingId === l.id ? null : l.id)}
                      className="btn-secondary !min-h-[36px] !px-3 !text-xs !text-[#9B2C2C] hover:!border-[#F5D0D0]"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
                {deleteListingId === l.id && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F5D0D0] bg-[#FDF0F0] px-3.5 py-2.5 text-xs">
                    <span className="font-medium text-[#9B2C2C]">Remove this listing from public view?</span>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => deleteListing(l.id)} className="btn-primary !bg-[#9B2C2C] !min-h-[32px] !text-xs hover:!bg-[#7F2323]">Confirm remove</button>
                      <button type="button" onClick={() => setDeleteListingId(null)} className="btn-secondary !min-h-[32px] !text-xs">Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      )}

      {tab === "enquiries" && (
        <div className="space-y-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setEnquiryRole("received")}
              className={enquiryRole === "received" ? "btn-primary !min-h-[36px] !text-xs" : "btn-secondary !min-h-[36px] !text-xs"}
            >
              Received
            </button>
            <button
              type="button"
              onClick={() => setEnquiryRole("sent")}
              className={enquiryRole === "sent" ? "btn-primary !min-h-[36px] !text-xs" : "btn-secondary !min-h-[36px] !text-xs"}
            >
              Sent
            </button>
          </div>
          {enquiries.length === 0 ? (
            <p className="rounded-xl border border-[#EAE0D2] bg-white p-6 text-center text-sm text-[#5C4E44]">
              No {enquiryRole} enquiries yet.
            </p>
          ) : (
            <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
              {enquiries.map((e) => (
                <div key={e.id} className="space-y-2 py-4 text-sm">
                  <p className="text-[#241A14]">{e.message}</p>
                  {e.ownerReply && (
                    <p className="rounded-lg bg-[#F5EFE6] px-3 py-2 text-xs text-[#463A32]">
                      <span className="font-semibold">Reply: </span>{e.ownerReply}
                    </p>
                  )}
                  <p className="text-xs capitalize text-[#5C4E44]">Status: {e.status.replace("_", " ")}</p>
                  <div className="flex flex-wrap gap-2">
                    {e.contactGrantId && (
                      <Link href={`/contacts/${e.contactGrantId}`} className="btn-secondary !min-h-[36px] !text-xs">View contact</Link>
                    )}
                    {enquiryRole === "received" && e.status === "open" && (
                      <button type="button" onClick={() => act(`/enquiries/${e.id}/respond`, { reply: "Happy to connect!", shareContact: true }, "Contact shared!")} className="btn-primary !min-h-[36px] !text-xs">Reply &amp; share contact</button>
                    )}
                    {e.status === "open" && (
                      <button type="button" onClick={() => act(`/enquiries/${e.id}/close`, {}, "Closed.")} className="btn-secondary !min-h-[36px] !text-xs">Close</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "claims" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setClaimRole("received")}
                className={claimRole === "received" ? "btn-primary !min-h-[36px] !text-xs" : "btn-secondary !min-h-[36px] !text-xs"}
              >
                Received
              </button>
              <button
                type="button"
                onClick={() => setClaimRole("submitted")}
                className={claimRole === "submitted" ? "btn-primary !min-h-[36px] !text-xs" : "btn-secondary !min-h-[36px] !text-xs"}
              >
                Submitted
              </button>
            </div>
            <p className="inline-flex items-center gap-1.5 text-xs text-[#5C4E44]">
              <ShieldCheckIcon className="h-3.5 w-3.5 text-[#A63D19]" />
              <span>Claim proofs remain strictly private.</span>
            </p>
          </div>
          {claims.length === 0 ? (
            <p className="rounded-xl border border-[#EAE0D2] bg-white p-6 text-center text-sm text-[#5C4E44]">
              No {claimRole} Lost &amp; Found claims yet.
            </p>
          ) : (
            <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
              {claims.map((c) => (
                <div key={c.id} className="space-y-2 py-4 text-sm">
                  <p className="rounded-lg bg-[#F5EFE6] p-3 text-xs text-[#241A14]">{c.proofDetails}</p>
                  <p className="text-xs capitalize text-[#5C4E44]">Status: {c.status}</p>
                  <div className="flex flex-wrap gap-2">
                    {c.contactGrantId && (
                      <Link href={`/contacts/${c.contactGrantId}`} className="btn-secondary !min-h-[36px] !text-xs">View contact</Link>
                    )}
                    {claimRole === "received" && c.status === "pending" && (
                      <>
                        <button type="button" onClick={() => act(`/claims/${c.id}/approve`, {}, "Claim approved!")} className="btn-primary !min-h-[36px] !text-xs">Approve</button>
                        <button type="button" onClick={() => act(`/claims/${c.id}/reject`, {}, "Claim rejected.")} className="btn-secondary !min-h-[36px] !text-xs">Reject</button>
                      </>
                    )}
                    {claimRole === "submitted" && c.status === "pending" && (
                      <button type="button" onClick={() => act(`/claims/${c.id}/withdraw`, {}, "Claim withdrawn.")} className="btn-secondary !min-h-[36px] !text-xs">Withdraw</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "account" && (
        <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
          <form onSubmit={saveProfile} className="card space-y-4 p-6">
            <h2 className="text-base font-bold text-[#241A14]">Public profile &amp; defaults</h2>
            <label className="block text-xs font-medium text-[#241A14]">
              Display name
              <input type="text" required minLength={2} maxLength={80} value={nameInput} onChange={(e) => setNameInput(e.target.value)} className="input mt-1" />
            </label>
            <label className="block text-xs font-medium text-[#241A14]">
              Mobile number (format-only; unverified)
              <input type="tel" inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} value={phoneInput} onChange={(e) => setPhoneInput(e.target.value)} className="input mt-1 tabular-nums" placeholder="9876543210" />
            </label>
            <label className="block text-xs font-medium text-[#241A14]">
              Default community
              <select value={commInput} onChange={(e) => setCommInput(e.target.value)} className="input mt-1">
                <option value="">Select community</option>
                {communities.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} · {c.city}</option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-[#241A14]">
              Short bio (optional)
              <textarea rows={2} maxLength={300} value={bioInput} onChange={(e) => setBioInput(e.target.value)} className="input mt-1" placeholder="Branch, hostel block, or pickup preference…" />
            </label>
            <button type="submit" className="btn-primary">Save changes</button>
          </form>

          <div className="space-y-4">
            <div className="card space-y-3 p-6 text-sm">
              <h2 className="text-base font-bold text-[#241A14]">Trust &amp; sessions</h2>
              <p className="inline-flex items-center gap-2 text-xs text-[#1E6043]">
                <ShieldCheckIcon className="h-4 w-4 shrink-0" />
                <span>Email verified via OTP</span>
              </p>
              <p className="text-xs leading-relaxed text-[#5C4E44]">
                Peer star ratings are not enabled in this version. Trust is built through verified email accounts, completed borrow counts, and moderated dispute records.
              </p>
              <button type="button" onClick={() => logout(true)} className="btn-secondary w-full !text-xs">
                Sign out from all devices
              </button>
            </div>

            <div className="rounded-2xl border border-[#F5D0D0] bg-[#FDF0F0]/60 p-6 space-y-3">
              <h2 className="text-sm font-bold text-[#9B2C2C]">Delete account</h2>
              <p className="text-xs text-[#6E2626]">
                Blocked if you have active or disputed borrows. Anonymizes personal details and revokes all sessions.
              </p>
              {!showDeleteAccount ? (
                <button type="button" onClick={() => setShowDeleteAccount(true)} className="btn-secondary !border-[#F5D0D0] !text-xs !text-[#9B2C2C]">
                  Delete my account
                </button>
              ) : (
                <form onSubmit={deleteAccount} className="space-y-2">
                  <label className="block text-xs font-medium text-[#9B2C2C]">
                    Confirm current password
                    <input type="password" required value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} className="input mt-1 bg-white" />
                  </label>
                  <div className="flex gap-2">
                    <button type="submit" className="btn-primary !bg-[#9B2C2C] !min-h-[36px] !text-xs hover:!bg-[#7F2323]">Permanently delete</button>
                    <button type="button" onClick={() => setShowDeleteAccount(false)} className="btn-secondary !min-h-[36px] !text-xs">Cancel</button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-sm text-[#5C4E44]">Loading dashboard…</div>}>
      <DashboardInner />
    </Suspense>
  );
}
