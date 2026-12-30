"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, ApiClientError } from "@/lib/api";

type Step = "login" | "mfa_setup" | "mfa_verify" | "recovery_codes";

export default function AdminLoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const res = await apiFetch<{ mfaRequired: boolean; mfaSetupRequired: boolean }>(
        "/admin/auth/login",
        {
          method: "POST",
          body: JSON.stringify({ email, password }),
        },
      );
      if (res.mfaSetupRequired) {
        const setup = await apiFetch<{ secret: string }>("/admin/auth/mfa/setup", { method: "POST" });
        setSecret(setup.secret);
        setStep("mfa_setup");
      } else if (res.mfaRequired) {
        setStep("mfa_verify");
      } else {
        router.push("/admin");
      }
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : "Login failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleMfaConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const res = await apiFetch<{ recoveryCodes: string[] }>("/admin/auth/mfa/confirm", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      setRecoveryCodes(res.recoveryCodes);
      setStep("recovery_codes");
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : "Invalid code.");
    } finally {
      setBusy(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await apiFetch("/admin/auth/mfa/verify", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      router.push("/admin");
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : "Invalid MFA code.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-5 py-8">
      <div className="text-center">
        <h1 className="text-2xl font-bold text-slate-900">ShareHub Staff Sign In</h1>
        <p className="mt-1 text-xs text-slate-500">
          Isolated admin session (`sh_admin_session`) • No public registration
        </p>
      </div>

      {err && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
          {err}
        </div>
      )}

      {step === "login" && (
        <form onSubmit={handleLogin} className="card space-y-3.5 p-6">
          <label className="block text-xs font-medium text-slate-700">
            Staff Email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="input mt-1" />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Password
            <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className="input mt-1" />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? "Signing in..." : "Sign in"}
          </button>
        </form>
      )}

      {step === "mfa_setup" && (
        <form onSubmit={handleMfaConfirm} className="card space-y-3.5 p-6 text-sm">
          <p className="font-semibold text-slate-900">Set up TOTP Authenticator (Required)</p>
          <p className="break-all rounded bg-slate-100 p-2 font-mono text-xs">{secret}</p>
          <label className="block text-xs font-medium text-slate-700">
            6-digit authenticator code
            <input type="text" required pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} className="input mt-1 tracking-widest" />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">Confirm MFA</button>
        </form>
      )}

      {step === "recovery_codes" && (
        <div className="card space-y-3 p-6 text-sm">
          <p className="font-semibold text-slate-900">Save these one-time recovery codes</p>
          <div className="grid grid-cols-2 gap-1.5 rounded bg-slate-100 p-3 font-mono text-xs">
            {recoveryCodes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <button onClick={() => router.push("/admin")} className="btn-primary w-full">
            Continue to Admin Panel
          </button>
        </div>
      )}

      {step === "mfa_verify" && (
        <form onSubmit={handleMfaVerify} className="card space-y-3.5 p-6 text-sm">
          <p className="font-semibold text-slate-900">Enter TOTP or Recovery Code</p>
          <input type="text" required value={code} onChange={(e) => setCode(e.target.value)} className="input" placeholder="123456 or XXXX-XXXX" />
          <button type="submit" disabled={busy} className="btn-primary w-full">Verify &amp; Enter</button>
        </form>
      )}
    </div>
  );
}
