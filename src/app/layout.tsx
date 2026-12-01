import type { Metadata } from "next";
import Link from "next/link";
import { Leaf } from "lucide-react";
import "./globals.css";
import { Nav } from "@/components/nav";
import { openEscalationCount } from "@/lib/queries";

export const metadata: Metadata = {
  title: "Glowleaf Creator Desk",
  description: "AI-run creator outreach and fee negotiation for Glowleaf campaigns.",
};
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const open = await openEscalationCount();
  return (
    <html lang="en">
      <body className="min-h-screen font-sans">
        <div className="flex min-h-screen">
          <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-line bg-canvas px-3 py-4 md:flex">
            <Link href="/" className="mb-6 flex items-center gap-2 px-2.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-forest text-white"><Leaf className="h-3.5 w-3.5" /></span>
              <span className="text-[13px] font-semibold tracking-tight">Glowleaf <span className="font-normal text-ink-faint">Creator Desk</span></span>
            </Link>
            <Nav openEscalations={open} />
            <div className="mt-auto px-2.5 text-2xs leading-relaxed text-ink-faint">
              Agents negotiate inside approved fee limits. Exceptions come to you.
            </div>
          </aside>
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex items-center gap-3 border-b border-line bg-canvas px-4 py-2.5 md:hidden">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-forest text-white"><Leaf className="h-3.5 w-3.5" /></span>
              <nav className="flex gap-3 text-[13px]">
                <Link href="/">Overview</Link><Link href="/campaigns">Campaigns</Link><Link href="/escalations">Escalations</Link><Link href="/settings">Settings</Link>
              </nav>
            </header>
            <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
