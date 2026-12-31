"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { EyeIcon, EyeOffIcon, ShieldCheckIcon } from "@/components/Icons";
import { apiFetch, ApiClientError } from "@/lib/api";

type Step = "login" | "mfa_setup" | "mfa_verify" | "recovery_codes";

export default function AdminLoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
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
          body: JSON.stringify({ email: email.trim(), password }),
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
      <div className="space-y-2">
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#FBECE6] text-[#A63D19]">
          <ShieldCheckIcon className="h-5 w-5" />
        </span>
        <h1 className="text-2xl font-extrabold tracking-tight text-[#241A14]">Staff sign in</h1>
        <p className="text-xs text-[#5C4E44]">
          Isolated admin session · No public registration
        </p>
      </div>

      {err && (
        <div role="alert" aria-live="polite" className="rounded-xl border border-[#F5D0D0] bg-[#FDF0F0] px-4 py-2.5 text-sm text-[#9B2C2C]">
          {err}
        </div>
      )}

      {step === "login" && (
        <form onSubmit={handleLogin} className="card space-y-4 p-6">
          <label className="block text-xs font-medium text-[#241A14]">
            Staff email
            <input type="email" required spellCheck={false} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="input mt-1" />
          </label>
          <label className="block text-xs font-medium text-[#241A14]">
            Password
            <div className="relative mt-1">
              <input type={showPw ? "text" : "password"} required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="input !pr-11" />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? "Hide password" : "Show password"}
                className="absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[#5C4E44] hover:bg-[#F5EFE6]"
              >
                {showPw ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
              </button>
            </div>
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? "Signing in…" : "Sign In"}
          </button>
        </form>
      )}

      {step === "mfa_setup" && (
        <form onSubmit={handleMfaConfirm} className="card space-y-4 p-6 text-sm">
          <p className="font-bold text-[#241A14]">Set up TOTP authenticator</p>
          <p className="break-all rounded-lg bg-[#F5EFE6] p-3 font-mono text-xs text-[#241A14]">{secret}</p>
          <label className="block text-xs font-medium text-[#241A14]">
            6-digit authenticator code
            <input type="text" required spellCheck={false} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} className="input mt-1 tabular-nums tracking-[0.25em]" />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">Confirm MFA</button>
        </form>
      )}

      {step === "recovery_codes" && (
        <div className="card space-y-4 p-6 text-sm">
          <p className="font-bold text-[#241A14]">Save these one-time recovery codes</p>
          <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#F5EFE6] p-3 font-mono text-xs text-[#241A14]">
            {recoveryCodes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <button onClick={() => router.push("/admin")} className="btn-primary w-full">
            Continue to Admin Console
          </button>
        </div>
      )}

      {step === "mfa_verify" && (
        <form onSubmit={handleMfaVerify} className="card space-y-4 p-6 text-sm">
          <p className="font-bold text-[#241A14]">Enter TOTP or recovery code</p>
          <label className="block text-xs font-medium text-[#241A14]">
            Verification code
            <input type="text" required spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} className="input mt-1 tabular-nums" placeholder="123456 or XXXX-XXXX" />
          </label>
          <button type="submit" disabled={busy} className="btn-primary w-full">Verify &amp; Enter</button>
        </form>
      )}
    </div>
  );
}
