"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeftIcon, CheckIcon, CopyIcon, ShieldCheckIcon } from "@/components/Icons";
import { apiFetch, ApiClientError } from "@/lib/api";

interface ContactInfo {
  displayName: string;
  phone: string | null;
  email: string | null;
  phoneVerified: boolean;
  expiresAt: string | null;
}

export default function ContactGrantPage() {
  const { grantId } = useParams<{ grantId: string }>();
  const [contact, setContact] = useState<ContactInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  useEffect(() => {
    apiFetch<{ contact: ContactInfo }>(`/contacts/${grantId}`)
      .then((res) => setContact(res.contact))
      .catch((e) =>
        setErr(
          e instanceof ApiClientError
            ? e.message
            : "Contact access denied or expired.",
        ),
      );
  }, [grantId]);

  const copy = async (field: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      setCopiedField(null);
    }
  };

  const revoke = async () => {
    try {
      await apiFetch(`/contacts/${grantId}/revoke`, {
        method: "POST",
        body: JSON.stringify({ reason: "User revoked" }),
      });
      setContact(null);
      setConfirmRevoke(false);
      setErr("Access has been revoked.");
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "Could not revoke access.");
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-5 py-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-extrabold text-[#241A14]">Shared contact details</h1>
        <p className="inline-flex items-center gap-1.5 text-xs text-[#5C4E44]">
          <ShieldCheckIcon className="h-3.5 w-3.5 text-[#A63D19]" />
          <span>Every view is recorded in the audit log for safety.</span>
        </p>
      </div>

      {err && (
        <div role="alert" className="rounded-xl border border-[#F5D0D0] bg-[#FDF0F0] p-4 text-sm text-[#9B2C2C]">
          {err}
        </div>
      )}

      {contact && (
        <div className="card space-y-4 p-5 text-sm">
          <div>
            <p className="text-xs text-[#5C4E44]">Name</p>
            <p className="text-base font-bold text-[#241A14]">{contact.displayName}</p>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-[#EAE0D2] pt-3">
            <div className="min-w-0">
              <p className="text-xs text-[#5C4E44]">Email</p>
              <p className="truncate font-medium text-[#241A14]">{contact.email ?? "Not shared"}</p>
            </div>
            {contact.email && (
              <button type="button" onClick={() => copy("email", contact.email!)} className="btn-secondary !min-h-[34px] !px-3 !text-xs">
                {copiedField === "email" ? <CheckIcon className="h-3.5 w-3.5 text-[#1D5E4C]" /> : <CopyIcon className="h-3.5 w-3.5" />}
                <span>{copiedField === "email" ? "Copied" : "Copy"}</span>
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-[#EAE0D2] pt-3">
            <div className="min-w-0">
              <p className="text-xs text-[#5C4E44]">
                Mobile ({contact.phoneVerified ? "verified" : "format-only, unverified"})
              </p>
              <p className="tabular-nums font-medium text-[#241A14]">{contact.phone ?? "Not provided"}</p>
            </div>
            {contact.phone && (
              <button type="button" onClick={() => copy("phone", contact.phone!)} className="btn-secondary !min-h-[34px] !px-3 !text-xs">
                {copiedField === "phone" ? <CheckIcon className="h-3.5 w-3.5 text-[#1D5E4C]" /> : <CopyIcon className="h-3.5 w-3.5" />}
                <span>{copiedField === "phone" ? "Copied" : "Copy"}</span>
              </button>
            )}
          </div>
          {contact.expiresAt && (
            <p className="border-t border-[#EAE0D2] pt-3 text-xs text-[#5C4E44]">
              Expires: {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(contact.expiresAt))}
            </p>
          )}
          {!confirmRevoke ? (
            <button onClick={() => setConfirmRevoke(true)} className="btn-secondary w-full text-xs">
              Revoke access
            </button>
          ) : (
            <div className="space-y-2 rounded-xl border border-[#F5D0D0] bg-[#FDF0F0] p-3">
              <p className="text-xs font-medium text-[#9B2C2C]">Revoke contact access immediately?</p>
              <div className="flex gap-2">
                <button onClick={revoke} className="btn-primary !bg-[#9B2C2C] !min-h-[34px] !text-xs hover:!bg-[#7F2323]">
                  Confirm revoke
                </button>
                <button onClick={() => setConfirmRevoke(false)} className="btn-secondary !min-h-[34px] !text-xs">
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <Link href="/dashboard" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#A63D19] hover:underline">
        <ArrowLeftIcon className="h-3.5 w-3.5" />
        <span>Back to Dashboard</span>
      </Link>
    </div>
  );
}
