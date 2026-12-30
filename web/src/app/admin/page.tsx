"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { apiFetch, ApiClientError } from "@/lib/api";

type Tab = "dashboard" | "reports" | "users" | "listings" | "settings" | "audit" | "ops";

interface DashboardStats {
  users: { total: number; active: number; suspended: number; banned: number };
  listings: { total: number; active: number; hidden: number };
  borrows: { pending: number; active: number; completed: number; disputed: number };
  reports: { open: number; critical: number; high: number };
  outbox: { pending: number; dead: number };
}

export default function AdminPanelPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("dashboard");
  const [me, setMe] = useState<{ displayName: string; role: string } | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [reports, setReports] = useState<Array<{ id: string; targetType: string; reason: string; priority: string; status: string }>>([]);
  const [users, setUsers] = useState<Array<{ id: string; email: string; displayName: string; role: string; status: string }>>([]);
  const [listings, setListings] = useState<Array<{ id: string; title: string; kind: string; status: string }>>([]);
  const [settings, setSettings] = useState<Array<{ key: string; value: unknown; description: string }>>([]);
  const [audit, setAudit] = useState<Array<{ id: string; action: string; entityType: string; createdAt: string }>>([]);
  const [ops, setOps] = useState<Record<string, unknown> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const auth = await apiFetch<{ user: { displayName: string; role: string } }>("/admin/auth/me");
      setMe(auth.user);
      const dash = await apiFetch<{ stats: DashboardStats }>("/admin/dashboard");
      setStats(dash.stats);

      const [rRes, uRes, lRes] = await Promise.all([
        apiFetch<{ data: typeof reports }>("/admin/reports"),
        apiFetch<{ data: typeof users }>("/admin/users"),
        apiFetch<{ data: typeof listings }>("/admin/listings"),
      ]);
      setReports(rRes.data);
      setUsers(uRes.data);
      setListings(lRes.data);

      if (auth.user.role === "admin" || auth.user.role === "super_admin") {
        const [sRes, aRes, oRes] = await Promise.all([
          apiFetch<{ settings: typeof settings }>("/admin/settings"),
          apiFetch<{ data: typeof audit }>("/admin/audit-events?limit=25"),
          apiFetch<{ ops: Record<string, unknown> }>("/admin/ops/status"),
        ]);
        setSettings(sRes.settings);
        setAudit(aRes.data);
        setOps(oRes.ops);
      }
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        router.push("/admin/login");
      }
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  const logout = async () => {
    await apiFetch("/admin/auth/logout", { method: "POST" }).catch(() => {});
    router.push("/admin/login");
  };

  const quickAction = async (path: string, body: unknown, okText: string) => {
    setMsg(null);
    try {
      await apiFetch(path, { method: "POST", body: JSON.stringify(body) });
      setMsg(okText);
      await load();
    } catch (err) {
      setMsg(err instanceof ApiClientError ? err.message : "Action failed.");
    }
  };

  if (!me) {
    return <div className="py-12 text-center text-sm text-slate-500">Loading admin console...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Admin Console</h1>
          <p className="text-xs text-slate-500">{me.displayName} • Role: <span className="font-semibold">{me.role}</span></p>
        </div>
        <button onClick={logout} className="btn-secondary">Sign out</button>
      </div>

      {msg && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2 text-sm text-teal-900">
          {msg}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-sm">
        {(["dashboard", "reports", "users", "listings", "settings", "audit", "ops"] as Tab[]).map((t) => (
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

      {tab === "dashboard" && stats && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="card p-4">
            <p className="text-xs text-slate-500">Users</p>
            <p className="text-2xl font-bold">{stats.users.total}</p>
            <p className="text-xs text-slate-500">{stats.users.active} active • {stats.users.suspended} suspended</p>
          </div>
          <div className="card p-4">
            <p className="text-xs text-slate-500">Listings</p>
            <p className="text-2xl font-bold">{stats.listings.active}</p>
            <p className="text-xs text-slate-500">{stats.listings.total} total • {stats.listings.hidden} hidden</p>
          </div>
          <div className="card p-4">
            <p className="text-xs text-slate-500">Borrows</p>
            <p className="text-2xl font-bold">{stats.borrows.active}</p>
            <p className="text-xs text-slate-500">{stats.borrows.pending} pending • {stats.borrows.disputed} disputed</p>
          </div>
          <div className="card p-4">
            <p className="text-xs text-slate-500">Open Reports</p>
            <p className="text-2xl font-bold">{stats.reports.open}</p>
            <p className="text-xs text-rose-600">{stats.reports.critical} critical • {stats.reports.high} high</p>
          </div>
        </div>
      )}

      {tab === "reports" && (
        <div className="space-y-2.5">
          {reports.map((r) => (
            <div key={r.id} className="card flex flex-wrap items-center justify-between gap-2 p-3.5 text-sm">
              <div>
                <p className="font-semibold capitalize">{r.priority} • {r.reason} ({r.targetType})</p>
                <p className="text-xs text-slate-500">Status: {r.status}</p>
              </div>
              {r.status !== "resolved" && r.status !== "dismissed" && (
                <button
                  onClick={() => quickAction(`/admin/reports/${r.id}/resolve`, { status: "resolved", resolutionNote: "Reviewed by staff." }, "Report resolved.")}
                  className="btn-secondary !py-1 text-xs"
                >
                  Mark Resolved
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "users" && (
        <div className="space-y-2.5">
          {users.map((u) => (
            <div key={u.id} className="card flex flex-wrap items-center justify-between gap-2 p-3.5 text-sm">
              <div>
                <p className="font-semibold">{u.displayName} <span className="text-xs font-normal text-slate-500">({u.email})</span></p>
                <p className="text-xs text-slate-500">{u.role} • {u.status}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "listings" && (
        <div className="space-y-2.5">
          {listings.map((l) => (
            <div key={l.id} className="card flex flex-wrap items-center justify-between gap-2 p-3.5 text-sm">
              <div>
                <p className="font-semibold">{l.title}</p>
                <p className="text-xs text-slate-500 capitalize">{l.kind} • {l.status}</p>
              </div>
              {l.status === "active" && (
                <button
                  onClick={() => quickAction(`/admin/listings/${l.id}/moderate`, { action: "hide", reason: "Hidden for review." }, "Listing hidden.")}
                  className="btn-secondary !py-1 text-xs"
                >
                  Hide
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "settings" && (
        <div className="space-y-2.5">
          {settings.map((s) => (
            <div key={s.key} className="card flex items-center justify-between gap-2 p-3.5 text-sm">
              <div>
                <p className="font-mono text-xs font-semibold">{s.key}</p>
                <p className="text-xs text-slate-500">{s.description}</p>
              </div>
              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs">{JSON.stringify(s.value)}</span>
            </div>
          ))}
        </div>
      )}

      {tab === "audit" && (
        <div className="space-y-2">
          {audit.map((a) => (
            <div key={a.id} className="card flex items-center justify-between p-3 text-xs">
              <span className="font-mono font-semibold">{a.action}</span>
              <span className="text-slate-500">{a.entityType} • {new Date(a.createdAt).toLocaleString("en-IN")}</span>
            </div>
          ))}
        </div>
      )}

      {tab === "ops" && (
        <pre className="card overflow-auto p-4 text-xs text-slate-700">
          {JSON.stringify(ops, null, 2)}
        </pre>
      )}
    </div>
  );
}
