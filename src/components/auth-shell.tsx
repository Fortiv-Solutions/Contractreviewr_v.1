import Link from "next/link";
import { ShieldCheck } from "lucide-react";

export function AuthShell({ title, sub, children, foot }: { title: string; sub?: string; children: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <section className="hidden flex-col justify-between border-r border-line bg-sunken/70 p-10 lg:flex">
        <Link href="/login" className="flex items-center gap-2 text-lg font-semibold"><span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-white">F</span>Fortiv Intelligence</Link>
        <div className="max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight">Every clause, number and date traced back to its source.</h2>
          <p className="mt-4 text-ink-soft">Upload agreements and financial documents. Review risks with page-level citations, compare versions, reconcile figures, and keep an audit trail of every decision.</p>
          <ul className="mt-8 space-y-3 text-sm text-ink-soft">
            {["Real estate, legal and finance workspaces in one tenant", "Deterministic financial calculations, never guessed by a model", "AI assists; authorised people decide"].map((t) => <li key={t} className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" />{t}</li>)}
          </ul>
        </div>
        <p className="text-xs text-ink-faint">Demo data is synthetic. AI-assisted output is not legal, tax or credit advice.</p>
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-6 lg:hidden"><span className="inline-flex items-center gap-2 font-semibold"><span className="grid h-7 w-7 place-items-center rounded-lg bg-brand text-white">F</span>Fortiv Intelligence</span></div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {sub && <p className="mt-1 text-sm text-ink-soft">{sub}</p>}
          <div className="mt-6">{children}</div>
          {foot && <div className="mt-6 text-sm text-ink-soft">{foot}</div>}
        </div>
      </section>
    </main>
  );
}
