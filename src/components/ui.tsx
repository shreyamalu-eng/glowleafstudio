import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/* ---------------- buttons: pills ---------------- */
type BtnVariant = "primary" | "accent" | "secondary" | "ghost" | "danger";
function btn(variant: BtnVariant, size: "sm" | "md" | "lg") {
  return cn(
    "inline-flex items-center justify-center gap-2 rounded-full font-semibold transition-all focus:outline-none focus-visible:ring-4 focus-visible:ring-glow-200 disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap",
    size === "sm" && "h-8 px-3.5 text-xs",
    size === "md" && "h-10 px-5 text-[13px]",
    size === "lg" && "h-12 px-6 text-sm",
    variant === "primary" && "bg-night text-white shadow-night hover:bg-night-soft hover:-translate-y-px",
    variant === "accent" && "bg-glow text-white shadow-glow hover:bg-glow-600 hover:-translate-y-px",
    variant === "secondary" && "border border-line bg-surface text-ink hover:border-glow-200 hover:bg-glow-50",
    variant === "ghost" && "text-ink-soft hover:bg-muted hover:text-ink",
    variant === "danger" && "border border-red-200 bg-surface text-red-700 hover:bg-red-50",
  );
}
export function Button({ variant = "primary", size = "md", className, ...p }: ComponentProps<"button"> & { variant?: BtnVariant; size?: "sm" | "md" | "lg" }) {
  return <button {...p} className={cn(btn(variant, size), className)} />;
}
export function ButtonLink({ variant = "primary", size = "md", className, ...p }: ComponentProps<typeof Link> & { variant?: BtnVariant; size?: "sm" | "md" | "lg" }) {
  return <Link {...p} className={cn(btn(variant, size), className)} />;
}

/* ---------------- surfaces ---------------- */
export function Card({ className, ...p }: ComponentProps<"div">) {
  return <div {...p} className={cn("rounded-3xl border border-line/70 bg-surface shadow-soft", className)} />;
}

export function CardHeader({ title, description, action, icon }: { title: ReactNode; description?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-6 pb-3 pt-5">
      <div className="flex items-start gap-3">
        {icon}
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-xs leading-relaxed text-ink-faint">{description}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

export function PageHeader({ title, description, action, back, eyebrow }: { title: ReactNode; description?: ReactNode; action?: ReactNode; back?: { href: string; label: string }; eyebrow?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {back && <Link href={back.href} className="mb-3 inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-xs font-medium text-ink-soft hover:text-ink">← {back.label}</Link>}
        {eyebrow && <div className="mb-1 text-xs font-semibold uppercase tracking-[0.14em] text-glow">{eyebrow}</div>}
        <h1 className="font-display text-[44px] leading-[1.05] tracking-tight text-ink">{title}</h1>
        {description && <div className="mt-2 max-w-2xl text-[14px] text-ink-soft">{description}</div>}
      </div>
      {action && <div className="flex items-center gap-2">{action}</div>}
    </div>
  );
}

/* ---------------- status pills ---------------- */
const STATUS: Record<string, [string, string]> = {
  // [pill classes, dot colour]
  READY: ["bg-muted text-ink-soft", "bg-ink-faint"],
  CONTACTED: ["bg-sky text-[#1F5FAE]", "bg-[#3B82F6]"],
  NEGOTIATING: ["bg-butter text-[#8A5A00]", "bg-[#F5A524]"],
  AWAITING_RESPONSE: ["bg-lavender text-[#5B3FD0]", "bg-[#7C5CFF]"],
  CLARIFICATION: ["bg-lavender text-[#5B3FD0]", "bg-[#A78BFA]"],
  CONFIRMED: ["bg-mint text-[#11774A]", "bg-[#22C17A]"],
  DECLINED: ["bg-[#F1ECE8] text-ink-soft", "bg-ink-faint"],
  NO_RESPONSE: ["bg-[#F1ECE8] text-ink-faint", "bg-[#CFC6BF]"],
  ESCALATED: ["bg-blush text-glow-700", "bg-glow"],
  ACTIVE: ["bg-sky text-[#1F5FAE]", "bg-[#3B82F6]"],
  FINALIZING: ["bg-butter text-[#8A5A00]", "bg-[#F5A524]"],
  COMPLETED: ["bg-mint text-[#11774A]", "bg-[#22C17A]"],
  VALIDATION_FAILED: ["bg-blush text-glow-700", "bg-glow"],
  CANCELLED: ["bg-[#F1ECE8] text-ink-soft", "bg-ink-faint"],
  OPEN: ["bg-blush text-glow-700", "bg-glow"],
  RESOLVED: ["bg-mint text-[#11774A]", "bg-[#22C17A]"],
  QUEUED: ["bg-muted text-ink-soft", "bg-ink-faint"],
  SENDING: ["bg-butter text-[#8A5A00]", "bg-[#F5A524]"],
  ACCEPTED: ["bg-mint text-[#11774A]", "bg-[#22C17A]"],
  FAILED: ["bg-blush text-glow-700", "bg-glow"],
  BOUNCED: ["bg-blush text-glow-700", "bg-glow"],
  RECEIVED: ["bg-sky text-[#1F5FAE]", "bg-[#3B82F6]"],
  PROCESSED: ["bg-mint text-[#11774A]", "bg-[#22C17A]"],
  IGNORED: ["bg-[#F1ECE8] text-ink-faint", "bg-[#CFC6BF]"],
  CONNECTED: ["bg-mint text-[#11774A]", "bg-[#22C17A]"],
  REAUTH_REQUIRED: ["bg-blush text-glow-700", "bg-glow"],
  DISCONNECTED: ["bg-[#F1ECE8] text-ink-soft", "bg-ink-faint"],
};
const pretty = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const [pill, dot] = STATUS[status] ?? ["bg-muted text-ink-soft", "bg-ink-faint"];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-2xs font-semibold", pill, className)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />{pretty(status)}
    </span>
  );
}

/* ---------------- numbers ---------------- */
export function Stat({ label, value, hint, tone, icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "default" | "good" | "warn"; icon?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 px-5 py-4">
      {icon}
      <div className="min-w-0">
        <div className={cn("text-[26px] font-bold leading-none tracking-tight tabular", tone === "good" && "text-[#11774A]", tone === "warn" && "text-glow-600")}>{value}</div>
        <div className="mt-1.5 text-xs font-medium text-ink-faint">{label}</div>
        {hint && <div className="mt-0.5 text-2xs text-ink-faint">{hint}</div>}
      </div>
    </div>
  );
}

const TILE: Record<string, string> = {
  coral: "bg-blush text-glow-600", lavender: "bg-lavender text-[#6B4EF0]", mint: "bg-mint text-[#169A5E]",
  butter: "bg-butter text-[#C27C00]", sky: "bg-sky text-[#2F6FD6]", night: "bg-night text-white",
};
/** Rounded pastel icon tile (as in the "Popular Services" / "Past Events" references). */
export function IconTile({ children, tone = "coral", size = "md" }: { children: ReactNode; tone?: keyof typeof TILE; size?: "sm" | "md" | "lg" }) {
  return <span className={cn("inline-flex shrink-0 items-center justify-center rounded-2xl", TILE[tone], size === "sm" && "h-8 w-8 rounded-xl", size === "md" && "h-10 w-10", size === "lg" && "h-12 w-12")}>{children}</span>;
}

export function Progress({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cn("h-2 overflow-hidden rounded-full bg-muted", className)}>
      <div className="h-full rounded-full bg-gradient-to-r from-glow-400 to-[#FF5E8A] transition-all" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

/* ---------------- avatar orbs (gradient spheres + initials) ---------------- */
const ORBS = [
  ["#FFB36B", "#FF6B4A"], ["#FF9EC4", "#FF5E8A"], ["#B9A5FF", "#7C5CFF"], ["#8EE3B5", "#22C17A"],
  ["#FFE08A", "#F5A524"], ["#9CCBFF", "#3B82F6"], ["#FFC2A8", "#E8578C"], ["#C9F07A", "#3CB371"],
];
function hash(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("") || "?";

export function Orb({ name, size = 40, ring, className }: { name: string; size?: number; ring?: boolean; className?: string }) {
  const [a, b] = ORBS[hash(name) % ORBS.length];
  return (
    <span className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full", ring && "p-[3px] ring-2 ring-glow ring-offset-2 ring-offset-surface", className)} style={{ width: size, height: size }}>
      <span className="flex h-full w-full items-center justify-center rounded-full font-sans font-semibold not-italic leading-none tracking-normal text-white"
        style={{ background: `radial-gradient(circle at 30% 25%, #ffffffaa 0%, transparent 38%), linear-gradient(135deg, ${a}, ${b})`, fontSize: Math.max(10, size * 0.34) }}>
        {initials(name)}
      </span>
    </span>
  );
}

export function OrbStack({ names, max = 4, size = 30 }: { names: string[]; max?: number; size?: number }) {
  const shown = names.slice(0, max);
  return (
    <div className="flex items-center">
      {shown.map((n, i) => <span key={n + i} className="-ml-2 first:ml-0 rounded-full ring-2 ring-surface"><Orb name={n} size={size} /></span>)}
      {names.length > max && <span className="ml-2 whitespace-nowrap text-xs font-medium text-ink-faint">+{names.length - max}</span>}
    </div>
  );
}

/* ---------------- tables & misc ---------------- */
export function Table({ className, ...p }: ComponentProps<"table">) {
  return <div className="overflow-x-auto px-3 pb-3"><table {...p} className={cn("w-full border-separate border-spacing-0 text-left text-[13px]", className)} /></div>;
}
export const Th = ({ className, ...p }: ComponentProps<"th">) => <th {...p} className={cn("px-3 pb-2 pt-1 text-2xs font-semibold uppercase tracking-[0.08em] text-ink-faint", className)} />;
export const Td = ({ className, ...p }: ComponentProps<"td">) => <td {...p} className={cn("border-t border-line/70 px-3 py-3 align-middle", className)} />;

export function Empty({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="relative flex flex-col items-center justify-center overflow-hidden px-6 py-14 text-center">
      <div className="glow-blob left-1/2 top-1/2 h-40 w-40 -translate-x-1/2 -translate-y-1/2 opacity-25" />
      <div className="relative font-display text-2xl text-ink">{title}</div>
      {description && <p className="relative mt-1.5 max-w-sm text-[13px] text-ink-faint">{description}</p>}
      {action && <div className="relative mt-5">{action}</div>}
    </div>
  );
}

export function Notice({ tone = "info", title, children }: { tone?: "info" | "warn" | "error" | "good"; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={cn("rounded-2xl px-4 py-3 text-[13px]",
      tone === "info" && "bg-sky text-[#1E4F8F]", tone === "warn" && "bg-butter text-[#7A4F00]",
      tone === "error" && "bg-blush text-glow-700", tone === "good" && "bg-mint text-[#0F6B42]")}>
      {title && <div className="font-semibold">{title}</div>}
      {children && <div className={cn(title && "mt-0.5", "text-xs leading-relaxed")}>{children}</div>}
    </div>
  );
}

export function KV({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[130px_1fr] gap-x-4 gap-y-2.5 text-[13px]">
      {items.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-ink-faint">{k}</dt>
          <dd className="min-w-0 break-words font-medium text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Pill tab bar (as in "Followings / For You"). Links only, so it works without client JS. */
export function PillTabs({ tabs, active }: { tabs: { href: string; label: string; count?: number }[]; active: string }) {
  return (
    <div className="inline-flex rounded-full bg-muted p-1">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} className={cn("inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors",
          active === t.href ? "bg-glow text-white shadow-glow" : "text-ink-soft hover:text-ink")}>
          {t.label}{t.count !== undefined && <span className={cn("tabular", active === t.href ? "text-white/80" : "text-ink-faint")}>{t.count}</span>}
        </Link>
      ))}
    </div>
  );
}
