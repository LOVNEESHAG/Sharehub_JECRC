"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import {
  BrandMarkIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "@/components/Icons";
import { apiFetch, ApiClientError } from "@/lib/api";

type Mode = "login" | "register" | "verify" | "forgot" | "reset";

function AuthFormInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedMode = searchParams.get("mode") as Mode | null;
  const [mode, setMode] = useState<Mode>(
    requestedMode && ["login", "register", "verify", "forgot", "reset"].includes(requestedMode)
      ? requestedMode
      : "login",
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (requestedMode && ["login", "register", "verify", "forgot", "reset"].includes(requestedMode)) {
      setMode(requestedMode);
    }
  }, [requestedMode]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const handleResend = async () => {
    if (!email.trim() || cooldown > 0) return;
    setMsg(null);
    try {
      await apiFetch("/auth/resend-otp", {
        method: "POST",
        body: JSON.stringify({
          email: email.trim(),
          purpose: mode === "reset" ? "reset_password" : "verify_email",
        }),
      });
      setCooldown(60);
      setMsg({ kind: "ok", text: "If eligible, a fresh 6-digit code has been sent to your email." });
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof ApiClientError ? err.message : "Could not resend OTP right now.",
      });
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "login") {
        await apiFetch("/auth/login", {
          method: "POST",
          body: JSON.stringify({ email: email.trim(), password }),
        });
        window.dispatchEvent(new Event("cb:auth-changed"));
        router.push("/dashboard");
        router.refresh();
      } else if (mode === "register") {
        await apiFetch("/auth/register", {
          method: "POST",
          body: JSON.stringify({
            email: email.trim(),
            password,
            displayName: displayName.trim(),
            ...(phone.trim() ? { phone: phone.trim() } : {}),
          }),
        });
        setCooldown(60);
        setMsg({ kind: "ok", text: "Check your email for the 6-digit verification code." });
        setMode("verify");
      } else if (mode === "verify") {
        await apiFetch("/auth/verify-email", {
          method: "POST",
          body: JSON.stringify({ email: email.trim(), code }),
        });
        setMsg({ kind: "ok", text: "Email verified! You can sign in now." });
        setCode("");
        setMode("login");
      } else if (mode === "forgot") {
        await apiFetch("/auth/forgot-password", {
          method: "POST",
          body: JSON.stringify({ email: email.trim() }),
        });
        setCooldown(60);
        setMsg({ kind: "ok", text: "If eligible, a 6-digit reset code was sent to your email." });
        setMode("reset");
      } else if (mode === "reset") {
        await apiFetch("/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({ email: email.trim(), code, newPassword }),
        });
        setMsg({ kind: "ok", text: "Password reset cleanly. All old sessions were signed out." });
        setCode("");
        setNewPassword("");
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
    <div className="mx-auto grid max-w-5xl items-center gap-8 py-4 lg:grid-cols-[0.95fr_1.05fr] lg:py-8">
      {/* Desktop editorial side panel with real campus photo */}
      <div className="hidden space-y-6 rounded-2xl border border-[#EFE2C6] bg-[#FBF5E8] p-7 lg:block">
        <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#F5EFE6]">
          <img
            src="/images/community-trust.jpg"
            alt="Students sharing laptops and study notes at a wooden table"
            width={1000}
            height={750}
            className="h-full w-full object-cover"
          />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-extrabold tracking-tight text-[#241A14]">
            Borrow More, Own Less.
          </h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            Join verified neighbors across campus to borrow gear, lend spare items, and help lost belongings get back home.
          </p>
        </div>
        <ul className="space-y-2.5 text-sm text-[#463A32]">
          <li className="flex items-center gap-2.5">
            <ShieldCheckIcon className="h-4 w-4 shrink-0 text-[#A63D19]" />
            <span>Email OTP verification (no SMS spam)</span>
          </li>
          <li className="flex items-center gap-2.5">
            <LockIcon className="h-4 w-4 shrink-0 text-[#A63D19]" />
            <span>Contacts stay hidden until you approve sharing</span>
          </li>
          <li className="flex items-center gap-2.5">
            <WalletIcon className="h-4 w-4 shrink-0 text-[#A63D19]" />
            <span>Zero platform fees — direct cash settlement</span>
          </li>
        </ul>
      </div>

      {/* Form Column */}
      <div className="mx-auto w-full max-w-md space-y-5">
        <div className="space-y-2">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#FBECE6] text-[#A63D19]">
            <BrandMarkIcon className="h-5 w-5" />
          </span>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#241A14] sm:text-3xl">
            {mode === "login" && "Welcome back"}
            {mode === "register" && "Create your account"}
            {mode === "verify" && "Verify your email"}
            {mode === "forgot" && "Forgot password"}
            {mode === "reset" && "Reset password"}
          </h1>
          <p className="text-sm text-[#5C4E44]">
            {mode === "login" && "Sign in to manage borrows, listings, and claims."}
            {mode === "register" && "Free community account verified with email OTP."}
            {mode === "verify" && "Enter the 6-digit code sent to your inbox."}
            {mode === "forgot" && "We’ll send a 6-digit recovery code if your account exists."}
            {mode === "reset" && "Enter your recovery code and choose a new password."}
          </p>
        </div>

        {/* Clean mode switch for Sign In / Create Account */}
        {(mode === "login" || mode === "register") && (
          <div className="grid grid-cols-2 rounded-full border border-[#EAE0D2] bg-[#F5EFE6] p-1">
            <button
              type="button"
              onClick={() => { setMsg(null); setMode("login"); }}
              className={`min-h-[38px] rounded-full text-sm font-semibold transition ${
                mode === "login" ? "bg-white text-[#241A14] shadow-sm" : "text-[#5C4E44] hover:text-[#241A14]"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setMsg(null); setMode("register"); }}
              className={`min-h-[38px] rounded-full text-sm font-semibold transition ${
                mode === "register" ? "bg-white text-[#241A14] shadow-sm" : "text-[#5C4E44] hover:text-[#241A14]"
              }`}
            >
              Create Account
            </button>
          </div>
        )}

        {msg && (
          <div
            role="status"
            aria-live="polite"
            className={`rounded-xl border px-4 py-3 text-sm ${
              msg.kind === "ok"
                ? "border-[#CBE6D7] bg-[#EEF7F2] text-[#1E6043]"
                : "border-[#F5D0D0] bg-[#FDF0F0] text-[#9B2C2C]"
            }`}
          >
            {msg.text}
          </div>
        )}

        <form onSubmit={submit} className="card space-y-4 p-6">
          <label className="block text-xs font-medium text-[#241A14]">
            Email address
            <input
              type="email"
              required
              spellCheck={false}
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="input mt-1"
              placeholder="aarav@jecrc.edu.in"
            />
          </label>

          {mode === "register" && (
            <>
              <label className="block text-xs font-medium text-[#241A14]">
                Full name
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="input mt-1"
                  placeholder="Aarav Sharma"
                />
              </label>
              <label className="block text-xs font-medium text-[#241A14]">
                Indian mobile number (optional, format-only)
                <input
                  type="tel"
                  inputMode="numeric"
                  pattern="[6-9][0-9]{9}"
                  maxLength={10}
                  autoComplete="tel-national"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="input mt-1 tabular-nums"
                  placeholder="9876543210"
                />
              </label>
            </>
          )}

          {(mode === "login" || mode === "register") && (
            <label className="block text-xs font-medium text-[#241A14]">
              Password {mode === "register" && "(min 10 chars)"}
              <div className="relative mt-1">
                <input
                  type={showPw ? "text" : "password"}
                  required
                  minLength={mode === "register" ? 10 : 1}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="input !pr-11"
                />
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
          )}

          {(mode === "verify" || mode === "reset") && (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[#241A14]">
                6-digit OTP code
                <input
                  type="text"
                  required
                  spellCheck={false}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="input mt-1 tabular-nums tracking-[0.28em]"
                  placeholder="000000"
                />
              </label>
              <button
                type="button"
                disabled={cooldown > 0 || !email.trim()}
                onClick={handleResend}
                className="text-xs font-medium text-[#A63D19] disabled:text-[#847568]"
              >
                {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend OTP code"}
              </button>
            </div>
          )}

          {mode === "reset" && (
            <label className="block text-xs font-medium text-[#241A14]">
              New password (min 10 chars)
              <div className="relative mt-1">
                <input
                  type={showPw ? "text" : "password"}
                  required
                  minLength={10}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="input !pr-11"
                />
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
          )}

          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy
              ? "Working…"
              : mode === "login"
                ? "Sign In"
                : mode === "register"
                  ? "Create Account"
                  : mode === "verify"
                    ? "Verify Email"
                    : mode === "forgot"
                      ? "Send Reset Code"
                      : "Reset Password"}
          </button>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[#5C4E44]">
            {mode !== "login" && (
              <button type="button" onClick={() => { setMsg(null); setMode("login"); }} className="hover:text-[#A63D19]">
                Back to Sign In
              </button>
            )}
            {mode === "login" && (
              <>
                <button type="button" onClick={() => { setMsg(null); setMode("verify"); }} className="hover:text-[#A63D19]">
                  Have an OTP code?
                </button>
                <button type="button" onClick={() => { setMsg(null); setMode("forgot"); }} className="font-medium text-[#A63D19] hover:underline">
                  Forgot password?
                </button>
              </>
            )}
            {mode === "register" && (
              <button type="button" onClick={() => { setMsg(null); setMode("verify"); }} className="hover:text-[#A63D19]">
                Verify existing OTP
              </button>
            )}
          </div>
        </form>

        <p className="text-xs text-[#5C4E44]">
          By continuing, you agree to our{" "}
          <Link href="/terms" className="underline hover:text-[#A63D19]">Terms</Link> and{" "}
          <Link href="/privacy" className="underline hover:text-[#A63D19]">Privacy Policy</Link>.
        </p>
      </div>
    </div>
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-sm text-[#5C4E44]">Loading…</div>}>
      <AuthFormInner />
    </Suspense>
  );
}
