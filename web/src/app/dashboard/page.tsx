"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  apiFetch,
  ApiClientError,
  buildListingPath,
  CASH_DISCLAIMER,
  formatInrFromPaise,
  makeIdemKey,
  type ListingSummaryDto,
} from "@/lib/api";

type Tab = "borrows" | "listings" | "enquiries" | "claims" | "account";

interface MeDto {
  id: string;
  email: string;
  displayName: string;
  phone: string | null;
  phoneVerified: boolean;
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

export default function DashboardPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("borrows");
  const [me, setMe] = useState<MeDto | null>(null);
  const [borrowsRole, setBorrowsRole] = useState<"owner" | "borrower">("borrower");
  const [borrows, setBorrows] = useState<BorrowRow[]>([]);
  const [myListings, setMyListings] = useState<ListingSummaryDto[]>([]);
  const [enquiries, setEnquiries] = useState<EnquiryRow[]>([]);
  const [claims, setClaims] = useState<ClaimRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [nameInput, setNameInput] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const meRes = await apiFetch<{ user: MeDto }>("/me");
      setMe(meRes.user);
      setPhoneInput(meRes.user.phone ?? "");
      setNameInput(meRes.user.displayName);

      const [bRes, lRes, eRes, cRes] = await Promise.all([
        apiFetch<{ data: BorrowRow[] }>(`/borrow-requests?role=${borrowsRole}`),
        apiFetch<{ data: ListingSummaryDto[] }>("/my/listings"),
        apiFetch<{ data: EnquiryRow[] }>("/enquiries?role=received"),
        apiFetch<{ data: ClaimRow[] }>("/claims?role=received"),
      ]);
      setBorrows(bRes.data);
      setMyListings(lRes.data);
      setEnquiries(eRes.data);
      setClaims(cRes.data);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        router.push("/auth");
      }
    }
  }, [borrowsRole, router]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const act = async (path: string, body?: unknown, label = "Updated.") => {
    setMsg(null);
    try {
      await apiFetch(path, {
        method: "POST",
        idemKey: makeIdemKey("dash"),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      setMsg(label);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof ApiClientError ? err.message : "Action failed.");
    }
  };

  const logout = async () => {
    await apiFetch("/auth/logout", { method: "POST" }).catch(() => {});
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
        }),
      });
      setMsg("Profile updated.");
      await loadAll();
    } catch (err) {
      setMsg(err instanceof ApiClientError ? err.message : "Could not update profile.");
    }
  };

  if (!me) {
    return <div className="py-12 text-center text-sm text-slate-500">Loading your dashboard...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Hello, {me.displayName}</h1>
          <p className="text-xs text-slate-500">{me.email} • Status: {me.status}</p>
        </div>
        <div className="flex gap-2">
          <Link href="/listings/new" className="btn-primary">+ Post Item</Link>
          <button onClick={logout} className="btn-secondary">Sign out</button>
        </div>
      </div>

      {msg && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm text-teal-900">
          {msg}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-sm">
        {(["borrows", "listings", "enquiries", "claims", "account"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-md px-3 py-1.5 font-medium capitalize ${
              tab === t ? "bg-teal-700 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "borrows" && (
        <div className="space-y-4">
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {CASH_DISCLAIMER}
          </p>
          <div className="flex gap-2 text-xs">
            <button
              onClick={() => setBorrowsRole("borrower")}
              className={borrowsRole === "borrower" ? "btn-primary !py-1" : "btn-secondary !py-1"}
            >
              I&apos;m Borrowing
            </button>
            <button
              onClick={() => setBorrowsRole("owner")}
              className={borrowsRole === "owner" ? "btn-primary !py-1" : "btn-secondary !py-1"}
            >
              I&apos;m Lending
            </button>
          </div>
          {borrows.length === 0 ? (
            <div className="card p-6 text-sm text-slate-500">No borrow requests yet.</div>
          ) : (
            <div className="space-y-3">
              {borrows.map((b) => (
                <div key={b.id} className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div>
                    <p className="font-semibold capitalize text-slate-900">
                      {b.status.replace("_", " ")} • {b.startDate} → {b.endDate}
                    </p>
                    <p className="text-xs text-slate-500">
                      Rent: {formatInrFromPaise(b.agreedRentPaise)} • Deposit: {formatInrFromPaise(b.agreedDepositPaise)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {b.contactGrantId && (
                      <Link href={`/contacts/${b.contactGrantId}`} className="btn-secondary !py-1 text-xs">
                        View Contact
                      </Link>
                    )}
                    {borrowsRole === "owner" && b.status === "pending" && (
                      <>
                        <button onClick={() => act(`/borrow-requests/${b.id}/approve`, {}, "Approved!")} className="btn-primary !py-1 text-xs">Approve</button>
                        <button onClick={() => act(`/borrow-requests/${b.id}/reject`, {}, "Rejected.")} className="btn-secondary !py-1 text-xs">Reject</button>
                      </>
                    )}
                    {["approved", "handover_pending"].includes(b.status) && (
                      <button onClick={() => act(`/borrow-requests/${b.id}/confirm-handover`, { cashReceived: true }, "Handover confirmed!")} className="btn-primary !py-1 text-xs">Confirm Handover</button>
                    )}
                    {["active", "return_pending"].includes(b.status) && (
                      <button onClick={() => act(`/borrow-requests/${b.id}/confirm-return`, { depositReturned: true }, "Return confirmed!")} className="btn-primary !py-1 text-xs">Confirm Return</button>
                    )}
                    {["pending", "approved"].includes(b.status) && (
                      <button onClick={() => act(`/borrow-requests/${b.id}/cancel`, {}, "Cancelled.")} className="btn-secondary !py-1 text-xs">Cancel</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "listings" && (
        <div className="space-y-3">
          {myListings.length === 0 ? (
            <div className="card p-6 text-sm text-slate-500">You haven&apos;t posted any listings yet.</div>
          ) : (
            myListings.map((l) => (
              <div key={l.id} className="card flex items-center justify-between gap-3 p-4 text-sm">
                <div>
                  <Link href={buildListingPath(l)} className="font-semibold text-teal-800 hover:underline">
                    {l.title}
                  </Link>
                  <p className="text-xs text-slate-500 capitalize">{l.kind} • {l.status}</p>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "enquiries" && (
        <div className="space-y-3">
          {enquiries.length === 0 ? (
            <div className="card p-6 text-sm text-slate-500">No received enquiries yet.</div>
          ) : (
            enquiries.map((e) => (
              <div key={e.id} className="card space-y-2 p-4 text-sm">
                <p className="text-slate-800">{e.message}</p>
                <p className="text-xs text-slate-500 capitalize">Status: {e.status.replace("_", " ")}</p>
                <div className="flex flex-wrap gap-2">
                  {e.contactGrantId && (
                    <Link href={`/contacts/${e.contactGrantId}`} className="btn-secondary !py-1 text-xs">View Contact</Link>
                  )}
                  {e.status === "open" && (
                    <>
                      <button onClick={() => act(`/enquiries/${e.id}/respond`, { reply: "Happy to connect!", shareContact: true }, "Contact shared!")} className="btn-primary !py-1 text-xs">Reply &amp; Share Contact</button>
                      <button onClick={() => act(`/enquiries/${e.id}/close`, {}, "Closed.")} className="btn-secondary !py-1 text-xs">Close</button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "claims" && (
        <div className="space-y-3">
          {claims.length === 0 ? (
            <div className="card p-6 text-sm text-slate-500">No received Lost &amp; Found claims yet.</div>
          ) : (
            claims.map((c) => (
              <div key={c.id} className="card space-y-2 p-4 text-sm">
                <p className="font-medium text-slate-900">Private proof:</p>
                <p className="rounded bg-slate-50 p-2 text-xs text-slate-700">{c.proofDetails}</p>
                <p className="text-xs text-slate-500 capitalize">Status: {c.status}</p>
                <div className="flex flex-wrap gap-2">
                  {c.contactGrantId && (
                    <Link href={`/contacts/${c.contactGrantId}`} className="btn-secondary !py-1 text-xs">View Contact</Link>
                  )}
                  {c.status === "pending" && (
                    <>
                      <button onClick={() => act(`/claims/${c.id}/approve`, {}, "Claim approved!")} className="btn-primary !py-1 text-xs">Approve</button>
                      <button onClick={() => act(`/claims/${c.id}/reject`, {}, "Claim rejected.")} className="btn-secondary !py-1 text-xs">Reject</button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "account" && (
        <form onSubmit={saveProfile} className="card max-w-md space-y-3 p-5">
          <h2 className="text-base font-semibold text-slate-900">Account Profile</h2>
          <label className="block text-xs font-medium text-slate-700">
            Display name
            <input type="text" required value={nameInput} onChange={(e) => setNameInput(e.target.value)} className="input mt-1" />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Indian mobile (format-only; not OTP verified)
            <input type="tel" pattern="[6-9][0-9]{9}" maxLength={10} value={phoneInput} onChange={(e) => setPhoneInput(e.target.value)} className="input mt-1" />
          </label>
          <button type="submit" className="btn-primary">Save Changes</button>
        </form>
      )}
    </div>
  );
}
