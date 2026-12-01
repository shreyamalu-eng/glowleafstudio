/**
 * TEST-ONLY stand-in for the SMTP/IMAP mailbox, used by integration tests to exercise the engine against a real
 * database. The application never imports this; production always talks to the real mail servers.
 */
import type { InboundMail, OutgoingMail } from "@/lib/email/mailbox";

export interface Sent { id: string; to: string; subject: string; body: string; replyTo: string; messageId: string; headers: Record<string, string> }

export class FakeMailbox {
  sent: Sent[] = [];
  inbox: InboundMail[] = [];
  uidValidity = "1";
  private n = 0;
  private uid = 100;

  send(m: OutgoingMail) {
    const id = `sent-${++this.n}`;
    const s: Sent = { id, to: m.to.join(", "), subject: m.subject, body: m.text, replyTo: m.replyTo ?? "", messageId: m.messageId,
      headers: { ...(m.headers ?? {}), ...(m.inReplyTo ? { "In-Reply-To": m.inReplyTo } : {}), ...(m.references ? { References: m.references } : {}) } };
    this.sent.push(s);
    return { messageId: m.messageId, accepted: m.to, rejected: [] };
  }

  existsInSent(messageId: string) { return this.sent.some((s) => s.messageId === messageId); }

  fetchInbox(cursor: { uidValidity: string | null; lastUid: number | null }) {
    const from = cursor.uidValidity === this.uidValidity && cursor.lastUid !== null ? cursor.lastUid : 0;
    const messages = this.inbox.filter((m) => m.uid > from).sort((a, b) => a.uid - b.uid);
    return { uidValidity: this.uidValidity, lastUid: messages.length ? messages[messages.length - 1].uid : Math.max(from, this.uid), messages };
  }

  /** A creator hits "Reply" on the last message we sent them: the reply goes to our Reply-To address. */
  reply(to: Sent, from: string, text: string, opts: { toAddress?: string; noRefs?: boolean; subject?: string; headers?: Record<string, string> } = {}) {
    const uid = ++this.uid;
    const id = `recv-${uid}`;
    this.inbox.push({
      key: `imap:${this.uidValidity}:${uid}`, uid, from, to: [opts.toAddress ?? to.replyTo],
      subject: opts.subject ?? `Re: ${to.subject}`,
      text: `${text}\n\nOn Mon, Glowleaf wrote:\n> ${to.body.split("\n")[0]}`, html: null,
      messageId: `<${id}@creator.test>`,
      inReplyTo: opts.noRefs ? null : to.messageId, references: opts.noRefs ? null : to.messageId,
      headers: { from: `Creator <${from}>`, ...(opts.headers ?? {}) }, date: new Date(Date.now() + uid),
    });
    return `imap:${this.uidValidity}:${uid}`; // the stored provider_message_id
  }

  lastTo(email: string) { return [...this.sent].reverse().find((s) => s.to === email)!; }
  allTo(email: string) { return this.sent.filter((s) => s.to === email); }
}
