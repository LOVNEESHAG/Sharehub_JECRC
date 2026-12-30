"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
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

  const revoke = async () => {
    try {
      await apiFetch(`/contacts/${grantId}/revoke`, {
        method: "POST",
        body: JSON.stringify({ reason: "User revoked" }),
      });
      setContact(null);
      setErr("Access has been revoked.");
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "Could not revoke access.");
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-4 py-8">
      <h1 className="text-xl font-bold text-slate-900">Shared Contact Details</h1>
      <p className="text-xs text-slate-500">
        Every view is logged in ShareHub&apos;s immutable audit log for community safety.
      </p>

      {err && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {err}
        </div>
      )}

      {contact && (
        <div className="card space-y-3 p-5 text-sm">
          <div>
            <p className="text-xs text-slate-500">Name</p>
            <p className="font-semibold text-slate-900">{contact.displayName}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Email</p>
            <p className="font-medium">{contact.email ?? "Not shared"}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">
              Mobile ({contact.phoneVerified ? "verified" : "format-only, unverified"})
            </p>
            <p className="font-medium">{contact.phone ?? "Not provided"}</p>
          </div>
          {contact.expiresAt && (
            <p className="text-xs text-slate-500">
              Expires: {new Date(contact.expiresAt).toLocaleString("en-IN")}
            </p>
          )}
          <button onClick={revoke} className="btn-secondary w-full text-xs">
            Revoke Access
          </button>
        </div>
      )}

      <Link href="/dashboard" className="block text-center text-xs text-teal-700 hover:underline">
        ← Back to Dashboard
      </Link>
    </div>
  );
}
