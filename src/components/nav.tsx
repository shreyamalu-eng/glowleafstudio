"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, LayoutGrid, Megaphone, Settings } from "lucide-react";
import { cn } from "@/lib/utils";

const items = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/campaigns", label: "Campaigns", icon: Megaphone },
  { href: "/escalations", label: "Escalations", icon: AlertTriangle },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Nav({ openEscalations }: { openEscalations: number }) {
  const path = usePathname();
  return (
    <nav className="space-y-0.5">
      {items.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <Link key={href} href={href}
            className={cn("flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] transition-colors",
              active ? "bg-surface font-medium text-ink shadow-card ring-1 ring-line" : "text-ink-soft hover:bg-muted hover:text-ink")}>
            <Icon className={cn("h-4 w-4", active ? "text-forest" : "text-ink-faint")} strokeWidth={1.75} />
            <span className="flex-1">{label}</span>
            {label === "Escalations" && openEscalations > 0 && (
              <span className="rounded bg-red-50 px-1.5 text-2xs font-semibold text-red-700 ring-1 ring-inset ring-red-200 tabular">{openEscalations}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
