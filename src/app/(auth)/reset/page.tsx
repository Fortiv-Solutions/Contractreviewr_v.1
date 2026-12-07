"use client";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client/api";

function Form() {
  const token = useSearchParams().get("token") ?? ""; const router = useRouter();
  const [pw, setPw] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) { e.preventDefault(); setBusy(true); setErr(null); try { await api("/auth/password-reset/confirm", { json: { token, password: pw } }); router.replace("/login"); } catch (x) { setErr(x instanceof Error ? x.message : "Could not reset the password"); } finally { setBusy(false); } }
  return <AuthShell title="Choose a new password" foot={<Link className="link" href="/login">Back to sign in</Link>}><form onSubmit={submit} className="space-y-4"><Field label="New password" hint="At least 10 characters with upper and lower case letters and a number."><Input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>{err && <p role="alert" className="text-sm text-risk-critical">{err}</p>}<Button type="submit" variant="primary" loading={busy} disabled={!token} className="w-full">Update password</Button>{!token && <p className="text-sm text-risk-critical">This link is missing its token.</p>}</form></AuthShell>;
}
export default function ResetPage() { return <Suspense><Form /></Suspense>; }
