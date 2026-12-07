"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AuthShell } from "@/components/auth-shell";
import { Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client/api";

const problems = (pw: string) => [pw.length < 10 && "at least 10 characters", !(/[a-z]/.test(pw) && /[A-Z]/.test(pw)) && "upper and lower case letters", !/\d/.test(pw) && "a number"].filter(Boolean) as string[];

export default function RegisterPage() {
  const router = useRouter();
  const [f, setF] = useState({ name: "", email: "", password: "" }), [err, setErr] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); const next: Record<string, string> = {};
    if (f.name.trim().length < 2) next.name = "Enter your full name"; if (!/^\S+@\S+\.\S+$/.test(f.email)) next.email = "Enter a valid email address"; const p = problems(f.password); if (p.length) next.password = `Password needs ${p.join(", ")}`;
    setErr(next); if (Object.keys(next).length) return;
    setBusy(true);
    try { await api("/auth/register", { json: f }); location.assign("/onboarding"); } catch (e2) { setErr({ form: e2 instanceof Error ? e2.message : "Could not create the account" }); } finally { setBusy(false); }
  }
  return (
    <AuthShell title="Create your account" sub="You will set up your organization and workspace next." foot={<span>Already registered? <Link className="link" href="/login">Sign in</Link></span>}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Full name" error={err.name}><Input autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Work email" error={err.email}><Input type="email" autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Password" error={err.password} hint="At least 10 characters with upper and lower case letters and a number."><Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        {err.form && <p role="alert" className="rounded-lg border border-risk-critical/30 bg-risk-critical-bg px-3 py-2 text-sm text-risk-critical">{err.form}</p>}
        <Button type="submit" variant="primary" loading={busy} className="w-full">Create account</Button>
      </form>
    </AuthShell>
  );
}
