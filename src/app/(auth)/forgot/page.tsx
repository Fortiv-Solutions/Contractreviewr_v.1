"use client";
import Link from "next/link";
import { useState } from "react";
import { AuthShell } from "@/components/auth-shell";
import { Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client/api";

export default function ForgotPage() {
  const [email, setEmail] = useState(""), [busy, setBusy] = useState(false), [res, setRes] = useState<{ message: string; devToken?: string } | null>(null), [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) { e.preventDefault(); setBusy(true); setErr(null); try { setRes((await api<{ message: string; devToken?: string }>("/auth/password-reset/request", { json: { email } })).data); } catch (x) { setErr(x instanceof Error ? x.message : "Request failed"); } finally { setBusy(false); } }
  return (
    <AuthShell title="Reset your password" sub="We will issue a reset link for your account." foot={<Link className="link" href="/login">Back to sign in</Link>}>
      {res ? (
        <div className="space-y-3 text-sm"><p className="rounded-lg border border-line bg-sunken/60 p-3">{res.message}</p>
          {res.devToken && <p className="rounded-lg border border-risk-medium/30 bg-risk-medium-bg p-3 text-risk-medium">Email delivery is not configured on this server, so the link is shown here: <Link className="link" href={`/reset?token=${res.devToken}`}>open reset link</Link></p>}</div>
      ) : (
        <form onSubmit={submit} className="space-y-4"><Field label="Email"><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>{err && <p role="alert" className="text-sm text-risk-critical">{err}</p>}<Button type="submit" variant="primary" loading={busy} className="w-full">Send reset link</Button></form>
      )}
    </AuthShell>
  );
}
