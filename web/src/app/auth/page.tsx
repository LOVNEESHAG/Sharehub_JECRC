"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, ApiClientError } from "@/lib/api";

type Mode = "login" | "register" | "verify" | "forgot" | "reset";

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "login") {
        await apiFetch("/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        });
        router.push("/dashboard");
        router.refresh();
      } else if (mode === "register") {
        await apiFetch("/auth/register", {
          method: "POST",
          body: JSON.stringify({
            email,
            password,
            displayName,
            ...(phone.trim() ? { phone: phone.trim() } : {}),
          }),
        });
        setMsg({ kind: "ok", text: "Check your email for the 6-digit verification code." });
        setMode("verify");
      } else if (mode === "verify") {
        await apiFetch("/auth/verify-email", {
          method: "POST",
          body: JSON.stringify({ email, code }),
        });
        setMsg({ kind: "ok", text: "Email verified! You can sign in now." });
        setMode("login");
      } else if (mode === "forgot") {
        await apiFetch("/auth/forgot-password", {
          method: "POST",
          body: JSON.stringify({ email }),
        });
        setMsg({ kind: "ok", text: "If eligible, a 6-digit reset code was sent to your email." });
        setMode("reset");
      } else if (mode === "reset") {
        await apiFetch("/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({ email, code, newPassword }),
        });
        setMsg({ kind: "ok", text: "Password reset cleanly. All old sessions were signed out." });
        setMode("login");
      }
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof ApiClientError ? err.message : "Request failed. Please try again.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-5 py-8">
      <div className="text-center">
        <h1 className="text-2xl font-bold text-slate-900">
          {mode === "login" && "Sign in to ShareHub"}
          {mode === "register" && "Create your account"}
          {mode === "verify" && "Verify your email"}
          {mode === "forgot" && "Forgot password"}
          {mode === "reset" && "Reset password"}
        </h1>
        <p className="mt-1 text-xs text-slate-500">Email OTP verification • No SMS OTP required</p>
      </div>

      {msg && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-sm ${
            msg.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {msg.text}
        </div>
      )}

      <form onSubmit={submit} className="card space-y-3.5 p-6">
        <label className="block text-xs font-medium text-slate-700">
          Email
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input mt-1"
          />
        </label>

        {mode === "register" && (
          <>
            <label className="block text-xs font-medium text-slate-700">
              Display name
              <input
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="input mt-1"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Indian mobile (optional, format-only: 10 digits starting 6–9)
              <input
                type="tel"
                pattern="[6-9][0-9]{9}"
                maxLength={10}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="input mt-1"
                placeholder="9876543210"
              />
            </label>
          </>
        )}

        {(mode === "login" || mode === "register") && (
          <label className="block text-xs font-medium text-slate-700">
            Password {mode === "register" && "(min 10 chars)"}
            <input
              type="password"
              required
              minLength={mode === "register" ? 10 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="input mt-1"
            />
          </label>
        )}

        {(mode === "verify" || mode === "reset") && (
          <label className="block text-xs font-medium text-slate-700">
            6-digit OTP code
            <input
              type="text"
              required
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="input mt-1 tracking-widest"
            />
          </label>
        )}

        {mode === "reset" && (
          <label className="block text-xs font-medium text-slate-700">
            New password (min 10 chars)
            <input
              type="password"
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="input mt-1"
            />
          </label>
        )}

        <button type="submit" disabled={busy} className="btn-primary w-full">
          {busy ? "Working..." : mode === "login" ? "Sign in" : "Continue"}
        </button>

        <div className="flex flex-wrap justify-between gap-2 pt-2 text-xs text-slate-600">
          {mode !== "login" && (
            <button type="button" onClick={() => setMode("login")} className="hover:text-teal-700">
              Back to sign in
            </button>
          )}
          {mode === "login" && (
            <>
              <button
                type="button"
                onClick={() => setMode("register")}
                className="font-medium text-teal-700 hover:underline"
              >
                Create account
              </button>
              <button
                type="button"
                onClick={() => setMode("forgot")}
                className="hover:text-teal-700"
              >
                Forgot password?
              </button>
            </>
          )}
          {mode === "register" && (
            <button type="button" onClick={() => setMode("verify")} className="hover:text-teal-700">
              Have an OTP code?
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
