import type { Metadata } from "next";
import Link from "next/link";
import { Bell, Search } from "lucide-react";
import "./globals.css";
import { Nav } from "@/components/nav";
import { Orb } from "@/components/ui";
import { openEscalationCount } from "@/lib/queries";

export const metadata: Metadata = {
  title: "Glowleaf Studio",
  description: "AI-run creator outreach and fee negotiation for Glowleaf campaigns.",
};
export const dynamic = "force-dynamic";

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2.5 px-2">
      <span className="relative flex h-9 w-9 items-center justify-center overflow-hidden rounded-2xl bg-night">
        <span className="absolute -right-2 -top-2 h-7 w-7 rounded-full bg-gradient-to-br from-[#FFB36B] via-glow to-[#FF5E8A] blur-[2px]" />
        <svg viewBox="0 0 24 24" className="relative h-[18px] w-[18px] text-white" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14Z" /><path d="M5 19 13 11" />
        </svg>
      </span>
      <span className="leading-none">
        <span className="block font-display text-[22px] tracking-tight text-ink">Glowleaf</span>
        <span className="block text-2xs font-semibold uppercase tracking-[0.2em] text-glow">Studio</span>
      </span>
    </Link>
  );
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const open = await openEscalationCount();
  const mailbox = process.env.MAIL_USER ?? process.env.GMAIL_USER ?? "";
  const who = mailbox ? mailbox.split("@")[0].replace(/[._]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "Brand manager";
  return (
    <html lang="en">
      <body className="min-h-screen bg-canvas font-sans text-ink">
        <div className="mx-auto max-w-[1480px] p-0 md:p-5">
          <div className="relative flex min-h-screen overflow-hidden bg-frame md:min-h-[calc(100vh-40px)] md:rounded-4xl md:shadow-frame">
            <aside className="hidden w-[236px] shrink-0 flex-col border-r border-line/70 px-4 py-6 md:flex">
              <Logo />
              <div className="mt-9"><Nav openEscalations={open} /></div>
              <div className="relative mt-auto overflow-hidden rounded-3xl bg-night p-4 text-white">
                <div className="glow-blob -right-10 -top-10 h-28 w-28 opacity-70" />
                <div className="relative font-display text-lg leading-tight">Exceptions only.</div>
                <p className="relative mt-1 text-2xs leading-relaxed text-white/70">Agents negotiate inside your approved fees. Anything else comes to you.</p>
              </div>
            </aside>

            <div className="flex min-w-0 flex-1 flex-col">
              <header className="flex items-center gap-3 px-4 pb-2 pt-4 md:px-10 md:pt-6">
                <div className="md:hidden"><Logo /></div>
                <form action="/campaigns" method="get" className="relative hidden max-w-md flex-1 sm:block">
                  <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
                  <input name="q" placeholder="Search campaigns, creators, invite IDs…"
                    className="h-11 w-full rounded-full bg-muted pl-11 pr-4 text-[13px] text-ink placeholder:text-ink-faint focus:bg-surface focus:outline-none focus:ring-4 focus:ring-glow-100" />
                </form>
                <div className="ml-auto flex items-center gap-2.5">
                  <Link href="/escalations" aria-label="Escalations" className="relative flex h-11 w-11 items-center justify-center rounded-full bg-surface ring-1 ring-line hover:ring-glow-200">
                    <Bell className="h-[18px] w-[18px] text-ink-soft" strokeWidth={1.9} />
                    {open > 0 && <span className="absolute right-2.5 top-2.5 h-2.5 w-2.5 rounded-full bg-glow ring-2 ring-surface" />}
                  </Link>
                  <Link href="/settings" className="flex items-center gap-2.5 rounded-full bg-surface py-1 pl-1 pr-4 ring-1 ring-line hover:ring-glow-200">
                    <Orb name={who} size={36} />
                    <span className="hidden text-[13px] font-semibold text-ink lg:block">{who}</span>
                  </Link>
                </div>
              </header>
              <div className="px-4 pt-2 md:hidden"><Nav openEscalations={open} compact /></div>
              <main className="w-full min-w-0 flex-1 px-4 pb-12 pt-6 md:px-10">{children}</main>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
