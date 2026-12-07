"use client";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { Button } from "@/components/ui";
import { api, ApiError, useGet } from "@/lib/client/api";
import type { Me } from "@/lib/client/session";

function Accept() {
  const token = useSearchParams().get("token") ?? ""; const router = useRouter();
  const me = useGet<Me>("/auth/me"); const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  async function accept() { setBusy(true); setErr(null); try { await api("/auth/invitations/accept", { json: { token } }); location.assign("/"); } catch (x) { setErr(x instanceof Error ? x.message : "Could not accept"); } finally { setBusy(false); } }
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  return (
    <AuthShell title="Join your team" sub="You were invited to an organization on Fortiv Intelligence.">
      {me.isLoading ? <p className="text-sm text-ink-soft">Checking your session...</p> : signedOut ? (
        <div className="space-y-3 text-sm"><p>Sign in or create an account with the email address that received this invitation, then return to this link.</p><div className="flex gap-2"><Link href="/login" className="btn btn-md btn-primary">Sign in</Link><Link href="/register" className="btn btn-md btn-secondary">Create account</Link></div></div>
      ) : (
        <div className="space-y-3"><p className="text-sm">Signed in as <b>{me.data?.data.user.email}</b>.</p>{err && <p role="alert" className="text-sm text-risk-critical">{err}</p>}<Button variant="primary" loading={busy} onClick={accept} disabled={!token}>Accept invitation</Button></div>
      )}
    </AuthShell>
  );
}
export default function AcceptInvitePage() { return <Suspense><Accept /></Suspense>; }
