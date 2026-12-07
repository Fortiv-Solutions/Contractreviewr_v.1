"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AuthShell } from "@/components/auth-shell";
import { Button, Field, Input } from "@/components/ui";
import { api, ApiError } from "@/lib/client/api";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api<{ needsOnboarding: boolean }>("/auth/login", { json: { email, password, ...(needCode ? { code } : {}) } });
      location.assign(r.data.needsOnboarding ? "/onboarding" : "/");
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_required") { setNeedCode(true); setError(null); }
      else setError(err instanceof Error ? err.message : "Sign in failed");
    } finally { setBusy(false); }
  }
  return (
    <AuthShell title="Sign in" sub="Use your work email to open your workspace." foot={<span>New here? <Link className="link" href="/register">Create an account</Link></span>}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Email"><Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></Field>
        <Field label="Password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {needCode && <Field label="Authenticator code" hint="Open your authenticator app and enter the 6-digit code."><Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></Field>}
        {error && <p role="alert" className="rounded-lg border border-risk-critical/30 bg-risk-critical-bg px-3 py-2 text-sm text-risk-critical">{error}</p>}
        <Button type="submit" variant="primary" loading={busy} className="w-full">{needCode ? "Verify and sign in" : "Sign in"}</Button>
        <div className="flex justify-between text-sm"><Link className="link" href="/forgot">Forgot password?</Link></div>
      </form>
      <div className="mt-6 rounded-lg border border-line bg-sunken/60 p-3 text-xs text-ink-soft">
        <p className="font-medium text-ink">Explore the demo workspace</p>
        <p className="mt-1">Synthetic data: <button type="button" className="link" onClick={() => { setEmail("demo@fortiv.example"); setPassword("DemoPassw0rd!"); }}>fill demo credentials</button></p>
      </div>
    </AuthShell>
  );
}
