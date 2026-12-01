/**
 * TEST-ONLY stand-in for the Resend REST API, used by integration tests to exercise the engine against a real database.
 * The application never imports this; production always talks to api.resend.com.
 */
import type { ReceivedEmail, SendInput } from "@/lib/email/resend";

export interface Sent { id: string; to: string; subject: string; body: string; replyTo: string; messageId: string; headers: Record<string, string>; idempotencyKey: string }

export class FakeResend {
  sent: Sent[] = [];
  received = new Map<string, ReceivedEmail>();
  failNextSend: Error | null = null;
  private n = 0;
  private byKey = new Map<string, Sent>();

  send(m: SendInput) {
    if (this.failNextSend) { const e = this.failNextSend; this.failNextSend = null; throw e; }
    const existing = this.byKey.get(m.idempotencyKey);
    if (existing) return { id: existing.id }; // idempotent like Resend
    const id = `sent-${++this.n}`;
    const s: Sent = { id, to: m.to.join(", "), subject: m.subject, body: m.text, replyTo: m.replyTo ?? "", messageId: `<${id}@resend.test>`,
      headers: { ...(m.headers ?? {}), ...(m.inReplyTo ? { "In-Reply-To": m.inReplyTo } : {}), ...(m.references ? { References: m.references } : {}) }, idempotencyKey: m.idempotencyKey };
    this.sent.push(s);
    this.byKey.set(m.idempotencyKey, s);
    return { id };
  }

  /** A creator hits "Reply" on the last message we sent them: the reply goes to our Reply-To address. */
  reply(to: Sent, from: string, text: string, opts: { id?: string; headers?: Record<string, string>; toAddress?: string } = {}) {
    const id = opts.id ?? `recv-${++this.n}`;
    this.received.set(id, {
      id, from, to: [opts.toAddress ?? to.replyTo], subject: `Re: ${to.subject}`,
      text: `${text}\n\nOn Mon, Glowleaf wrote:\n> ${to.body.split("\n")[0]}`, html: null,
      headers: { from: `Creator <${from}>`, "in-reply-to": to.messageId, references: to.messageId, ...(opts.headers ?? {}) },
      message_id: `<${id}@creator.test>`, created_at: new Date(Date.now() + this.n).toISOString(),
    });
    return id;
  }

  lastTo(email: string) { return [...this.sent].reverse().find((s) => s.to === email)!; }
  allTo(email: string) { return this.sent.filter((s) => s.to === email); }
}
