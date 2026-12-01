import { Sparkles } from "lucide-react";
import { Orb, StatusBadge } from "./ui";
import { cn, dateTime, inr } from "@/lib/utils";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function Conversation({ messages, creatorName }: { messages: any[]; creatorName?: string }) {
  if (!messages.length) return <div className="px-6 py-10 text-center text-[13px] text-ink-faint">No messages yet.</div>;
  return (
    <ol className="space-y-5 px-5 pb-6 pt-1">
      {messages.map((m) => {
        const inbound = m.direction === "INBOUND";
        const c = m.classification;
        const who = inbound ? creatorName ?? m.from_email ?? "Creator" : "Glowleaf";
        return (
          <li key={m.id} className={cn("flex gap-3", !inbound && "flex-row-reverse")}>
            {inbound ? <Orb name={who} size={36} /> : (
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-night text-[11px] font-bold text-white">GL</span>
            )}
            <div className={cn("min-w-0 max-w-[78%]", !inbound && "items-end text-right")}>
              <div className={cn("mb-1.5 flex flex-wrap items-center gap-2 text-2xs text-ink-faint", !inbound && "justify-end")}>
                <span className="font-semibold text-ink-soft">{inbound ? m.from_email : `To ${m.to_emails?.join(", ")}`}</span>
                <span className="rounded-full bg-muted px-2 py-0.5 font-medium">{String(m.kind).replace(/_/g, " ").toLowerCase()}</span>
                <StatusBadge status={m.status} />
                <span>{dateTime(m.sent_at ?? m.received_at ?? m.created_at)}</span>
              </div>
              <div className={cn("rounded-3xl px-5 py-4 text-left text-[13.5px] leading-relaxed",
                inbound ? "rounded-tl-lg border border-line bg-surface" : "rounded-tr-lg bg-glow-50 text-ink")}>
                <div className="mb-2 truncate text-2xs font-semibold text-ink-faint">{m.subject}</div>
                <pre className="whitespace-pre-wrap break-words font-sans">{(inbound ? m.body_clean || m.body_text : m.body_text) || "(empty)"}</pre>
              </div>
              {c && (
                <div className="mt-2 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl bg-lavender px-3 py-2 text-left text-xs text-[#4B33B5]">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span className="font-semibold">AI read this as {String(c.intent).toLowerCase().replace(/_/g, " ")}</span>
                  {c.requested_fee ? <span>· asked {inr(c.requested_fee)}</span> : null}
                  {c.agreed_fee ? <span>· agreed {inr(c.agreed_fee)}</span> : null}
                  {c.additional_terms?.length ? <span>· terms: {c.additional_terms.join(", ")}</span> : null}
                  {c.decision && <span className="rounded-full bg-white/70 px-2 py-0.5 font-mono text-2xs">rules → {c.decision}</span>}
                  {c.reasoning_summary && <span className="basis-full text-[#6B5AC0]">{c.reasoning_summary}</span>}
                </div>
              )}
              {m.error && <div className="mt-1.5 text-2xs text-glow-700">{m.error}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
