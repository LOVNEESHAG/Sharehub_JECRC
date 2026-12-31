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
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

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
      setMsg({ kind: "ok", text: okText });
      await load();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof ApiClientError ? err.message : "Action failed." });
    }
  };

  if (!me) {
    return <div className="py-16 text-center text-sm text-[#66584D]">Loading admin console...</div>;
  }

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EAE0D2] bg-[#F5EFE6] p-6">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#241A14]">Admin console</h1>
          <p className="text-xs text-[#66584D]">
            {me.displayName} · Role: <span className="font-semibold text-[#A63D19]">{me.role}</span>
          </p>
        </div>
        <button onClick={logout} className="btn-secondary">Sign out</button>
      </div>

      {msg && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-2.5 text-sm ${
            msg.kind === "ok"
              ? "border-[#CBE6D7] bg-[#EEF7F2] text-[#1E6043]"
              : "border-[#F5D0D0] bg-[#FDF0F0] text-[#9B2C2C]"
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {(["dashboard", "reports", "users", "listings", "settings", "audit", "ops"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`min-h-[38px] rounded-full px-4 text-sm font-medium capitalize transition ${
              tab === t
                ? "bg-[#A63D19] text-white"
                : "border border-[#EAE0D2] bg-white text-[#66584D] hover:bg-[#F5EFE6] hover:text-[#241A14]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "dashboard" && stats && (
        <div className="grid grid-cols-2 divide-y divide-[#EAE0D2] rounded-2xl border border-[#EAE0D2] bg-white lg:grid-cols-4 lg:divide-x lg:divide-y-0">
          <div className="p-5">
            <p className="text-xs text-[#66584D]">Users</p>
            <p className="text-2xl font-extrabold text-[#241A14]">{stats.users.total}</p>
            <p className="text-xs text-[#66584D]">{stats.users.active} active · {stats.users.suspended} suspended</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#66584D]">Listings</p>
            <p className="text-2xl font-extrabold text-[#241A14]">{stats.listings.active}</p>
            <p className="text-xs text-[#66584D]">{stats.listings.total} total · {stats.listings.hidden} hidden</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#66584D]">Borrows</p>
            <p className="text-2xl font-extrabold text-[#241A14]">{stats.borrows.active}</p>
            <p className="text-xs text-[#66584D]">{stats.borrows.pending} pending · {stats.borrows.disputed} disputed</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#66584D]">Open reports</p>
            <p className="text-2xl font-extrabold text-[#241A14]">{stats.reports.open}</p>
            <p className="text-xs text-[#9B2C2C]">{stats.reports.critical} critical · {stats.reports.high} high</p>
          </div>
        </div>
      )}

      {tab === "reports" && (
        <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {reports.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-4 text-sm">
              <div>
                <p className="font-semibold capitalize text-[#241A14]">
                  {r.priority} · {r.reason} ({r.targetType})
                </p>
                <p className="text-xs text-[#66584D]">Status: {r.status}</p>
              </div>
              {r.status !== "resolved" && r.status !== "dismissed" && (
                <button
                  onClick={() => quickAction(`/admin/reports/${r.id}/resolve`, { status: "resolved", resolutionNote: "Reviewed by staff." }, "Report resolved.")}
                  className="btn-secondary !min-h-[36px] !text-xs"
                >
                  Mark resolved
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "users" && (
        <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {users.map((u) => (
            <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 py-4 text-sm">
              <div>
                <p className="font-semibold text-[#241A14]">
                  {u.displayName} <span className="text-xs font-normal text-[#66584D]">({u.email})</span>
                </p>
                <p className="text-xs text-[#66584D]">{u.role} · {u.status}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "listings" && (
        <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {listings.map((l) => (
            <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-4 text-sm">
              <div>
                <p className="font-semibold text-[#241A14]">{l.title}</p>
                <p className="text-xs capitalize text-[#66584D]">{l.kind} · {l.status}</p>
              </div>
              {l.status === "active" && (
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Hide listing "${l.title}" from public view?`)) {
                      void quickAction(`/admin/listings/${l.id}/moderate`, { action: "hide", reason: "Hidden for review." }, "Listing hidden.");
                    }
                  }}
                  className="btn-secondary !min-h-[36px] !text-xs"
                >
                  Hide
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "settings" && (
        <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {settings.map((s) => (
            <div key={s.key} className="flex items-center justify-between gap-3 py-4 text-sm">
              <div>
                <p className="font-mono text-xs font-semibold text-[#241A14]">{s.key}</p>
                <p className="text-xs text-[#66584D]">{s.description}</p>
              </div>
              <span className="rounded-full bg-[#F5EFE6] px-3 py-1 font-mono text-xs text-[#241A14]">
                {JSON.stringify(s.value)}
              </span>
            </div>
          ))}
        </div>
      )}

      {tab === "audit" && (
        <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {audit.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
              <span className="font-mono font-semibold text-[#241A14]">{a.action}</span>
              <span className="text-[#66584D]">{a.entityType} · {new Date(a.createdAt).toLocaleString("en-IN")}</span>
            </div>
          ))}
        </div>
      )}

      {tab === "ops" && (
        <pre className="card overflow-auto p-5 text-xs text-[#241A14]">
          {JSON.stringify(ops, null, 2)}
        </pre>
      )}
    </div>
  );
}
