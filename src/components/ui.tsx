import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Button({ variant = "primary", size = "md", className, ...p }: ComponentProps<"button"> & { variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md" }) {
  return <button {...p} className={cn(btn(variant, size), className)} />;
}

export function ButtonLink({ variant = "primary", size = "md", className, ...p }: ComponentProps<typeof Link> & { variant?: "primary" | "secondary" | "ghost"; size?: "sm" | "md" }) {
  return <Link {...p} className={cn(btn(variant, size), className)} />;
}

function btn(variant: string, size: string) {
  return cn(
    "inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-forest/30 disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap",
    size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3 text-[13px]",
    variant === "primary" && "bg-forest text-white hover:bg-forest-800 shadow-card",
    variant === "secondary" && "border border-line bg-surface text-ink hover:bg-muted shadow-card",
    variant === "ghost" && "text-ink-soft hover:bg-muted hover:text-ink",
    variant === "danger" && "border border-red-200 bg-surface text-red-700 hover:bg-red-50",
  );
}

export function Card({ className, ...p }: ComponentProps<"div">) {
  return <div {...p} className={cn("rounded-lg border border-line bg-surface shadow-card", className)} />;
}

export function CardHeader({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line px-4 py-3">
      <div>
        <h2 className="text-[13px] font-semibold text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-ink-faint">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function PageHeader({ title, description, action, back }: { title: ReactNode; description?: ReactNode; action?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <div className="mb-6 flex items-end justify-between gap-4">
      <div>
        {back && <Link href={back.href} className="mb-2 inline-block text-xs text-ink-faint hover:text-ink">← {back.label}</Link>}
        <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
        {description && <p className="mt-1 text-[13px] text-ink-soft">{description}</p>}
      </div>
      {action && <div className="flex items-center gap-2">{action}</div>}
    </div>
  );
}

const STATUS_STYLES: Record<string, string> = {
  READY: "bg-muted text-ink-soft ring-line",
  CONTACTED: "bg-sky-50 text-sky-800 ring-sky-200",
  NEGOTIATING: "bg-amber-50 text-amber-800 ring-amber-200",
  AWAITING_RESPONSE: "bg-indigo-50 text-indigo-800 ring-indigo-200",
  CLARIFICATION: "bg-violet-50 text-violet-800 ring-violet-200",
  CONFIRMED: "bg-forest-50 text-forest-700 ring-forest-100",
  DECLINED: "bg-stone-100 text-stone-700 ring-stone-200",
  NO_RESPONSE: "bg-stone-50 text-stone-500 ring-stone-200",
  ESCALATED: "bg-red-50 text-red-700 ring-red-200",
  ACTIVE: "bg-sky-50 text-sky-800 ring-sky-200",
  FINALIZING: "bg-amber-50 text-amber-800 ring-amber-200",
  COMPLETED: "bg-forest-50 text-forest-700 ring-forest-100",
  VALIDATION_FAILED: "bg-red-50 text-red-700 ring-red-200",
  CANCELLED: "bg-stone-100 text-stone-600 ring-stone-200",
  OPEN: "bg-red-50 text-red-700 ring-red-200",
  RESOLVED: "bg-forest-50 text-forest-700 ring-forest-100",
  QUEUED: "bg-muted text-ink-soft ring-line",
  SENDING: "bg-amber-50 text-amber-800 ring-amber-200",
  ACCEPTED: "bg-forest-50 text-forest-700 ring-forest-100",
  FAILED: "bg-red-50 text-red-700 ring-red-200",
  BOUNCED: "bg-red-50 text-red-700 ring-red-200",
  RECEIVED: "bg-sky-50 text-sky-800 ring-sky-200",
  PROCESSED: "bg-forest-50 text-forest-700 ring-forest-100",
  IGNORED: "bg-stone-50 text-stone-500 ring-stone-200",
  CONNECTED: "bg-forest-50 text-forest-700 ring-forest-100",
  REAUTH_REQUIRED: "bg-red-50 text-red-700 ring-red-200",
  DISCONNECTED: "bg-stone-100 text-stone-600 ring-stone-200",
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium ring-1 ring-inset", STATUS_STYLES[status] ?? "bg-muted text-ink-soft ring-line", className)}>
      {status.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}
    </span>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "default" | "good" | "warn" }) {
  return (
    <div className="px-4 py-3">
      <div className="text-2xs font-medium uppercase tracking-wide text-ink-faint">{label}</div>
      <div className={cn("mt-1 text-xl font-semibold tabular", tone === "good" && "text-forest", tone === "warn" && "text-red-700")}>{value}</div>
      {hint && <div className="mt-0.5 text-2xs text-ink-faint">{hint}</div>}
    </div>
  );
}

export function Table({ className, ...p }: ComponentProps<"table">) {
  return <div className="overflow-x-auto"><table {...p} className={cn("w-full text-left text-[13px]", className)} /></div>;
}
export const Th = ({ className, ...p }: ComponentProps<"th">) => <th {...p} className={cn("border-b border-line bg-muted/50 px-3 py-2 text-2xs font-medium uppercase tracking-wide text-ink-faint", className)} />;
export const Td = ({ className, ...p }: ComponentProps<"td">) => <td {...p} className={cn("border-b border-line/70 px-3 py-2 align-middle", className)} />;

export function Empty({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="text-[13px] font-medium text-ink">{title}</div>
      {description && <p className="mt-1 max-w-sm text-xs text-ink-faint">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Notice({ tone = "info", title, children }: { tone?: "info" | "warn" | "error" | "good"; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={cn("rounded-md border px-3 py-2.5 text-[13px]",
      tone === "info" && "border-sky-200 bg-sky-50 text-sky-900",
      tone === "warn" && "border-amber-200 bg-amber-50 text-amber-900",
      tone === "error" && "border-red-200 bg-red-50 text-red-900",
      tone === "good" && "border-forest-100 bg-forest-50 text-forest-800")}>
      {title && <div className="font-medium">{title}</div>}
      {children && <div className={cn(title && "mt-0.5", "text-xs leading-relaxed")}>{children}</div>}
    </div>
  );
}

export function KV({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 text-[13px]">
      {items.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-ink-faint">{k}</dt>
          <dd className="min-w-0 break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
