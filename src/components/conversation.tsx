import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { StatusBadge } from "./ui";
import { cn, dateTime, inr } from "@/lib/utils";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function Conversation({ messages }: { messages: any[] }) {
  if (!messages.length) return <div className="px-4 py-8 text-center text-xs text-ink-faint">No messages yet.</div>;
  return (
    <ol className="divide-y divide-line">
      {messages.map((m) => {
        const inbound = m.direction === "INBOUND";
        const c = m.classification;
        return (
          <li key={m.id} className={cn("px-4 py-3", inbound && "bg-canvas")}>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {inbound ? <ArrowDownLeft className="h-3.5 w-3.5 text-sky-700" /> : <ArrowUpRight className="h-3.5 w-3.5 text-forest" />}
              <span className="font-medium">{inbound ? m.from_email : `To ${m.to_emails?.join(", ")}`}</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-2xs text-ink-soft">{String(m.kind).replace(/_/g, " ").toLowerCase()}</span>
              <StatusBadge status={m.status} />
              <span className="ml-auto text-2xs text-ink-faint">{dateTime(m.sent_at ?? m.received_at ?? m.created_at)}</span>
            </div>
            <div className="mt-1 truncate text-2xs text-ink-faint">Subject: {m.subject}{m.provider_message_id && <> · message id <span className="font-mono">{m.provider_message_id}</span></>}{m.delivery_status && <> · {m.delivery_status}</>}</div>
            <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-ink">{(inbound ? m.body_clean || m.body_text : m.body_text) || "(empty)"}</pre>
            {c && (
              <div className="mt-2 rounded-md border border-line bg-surface px-3 py-2 text-xs">
                <span className="font-medium text-ink">AI interpretation:</span>{" "}
                <span className="font-mono">{c.intent}</span>
                {c.requested_fee ? <> · requested {inr(c.requested_fee)}</> : null}
                {c.agreed_fee ? <> · agreed {inr(c.agreed_fee)}</> : null}
                {c.explicit_fee_acceptance ? <> · explicit acceptance</> : null}
                {c.additional_terms?.length ? <> · terms: {c.additional_terms.join(", ")}</> : null}
                {c.decision && <> → rules engine: <span className="font-mono">{c.decision}</span></>}
                {c.reasoning_summary && <div className="mt-0.5 text-ink-faint">{c.reasoning_summary}</div>}
              </div>
            )}
            {m.error && <div className="mt-1 text-2xs text-red-700">{m.error}</div>}
          </li>
        );
      })}
    </ol>
  );
}
