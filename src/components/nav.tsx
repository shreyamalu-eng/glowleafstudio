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

export function Nav({ openEscalations, compact = false }: { openEscalations: number; compact?: boolean }) {
  const path = usePathname();
  return (
    <nav className={cn(compact ? "flex gap-1 overflow-x-auto" : "space-y-1.5")}>
      {items.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <Link key={href} href={href}
            className={cn("group flex items-center gap-3 rounded-full py-1.5 pl-1.5 pr-4 text-[13px] font-medium transition-colors",
              active ? "bg-glow-50 text-glow-700" : "text-ink-soft hover:bg-muted hover:text-ink", compact && "shrink-0")}>
            <span className={cn("flex h-9 w-9 items-center justify-center rounded-full transition-colors",
              active ? "bg-glow text-white shadow-glow" : "bg-surface text-ink-soft ring-1 ring-line group-hover:text-ink")}>
              <Icon className="h-[17px] w-[17px]" strokeWidth={1.9} />
            </span>
            <span className="flex-1">{label}</span>
            {label === "Escalations" && openEscalations > 0 && (
              <span className="rounded-full bg-glow px-2 py-0.5 text-2xs font-bold text-white tabular">{openEscalations}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
