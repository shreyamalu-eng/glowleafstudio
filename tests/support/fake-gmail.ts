/**
 * TEST-ONLY stand-in for the Gmail REST API, used by integration tests to exercise the engine against a real database.
 * The application never imports this; production always talks to gmail.googleapis.com.
 */
import type { GmailMessage } from "@/lib/gmail/mime";

export interface Sent { id: string; threadId: string; raw: string; to: string; subject: string; body: string; headers: Record<string, string> }

export class FakeMailbox {
  sent: Sent[] = [];
  inbox = new Map<string, GmailMessage>();
  history: { id: number; messageId: string }[] = [];
  historyId = 1000;
  failNextSend: Error | null = null;
  private n = 0;

  send(raw: string, threadId?: string | null) {
    if (this.failNextSend) { const e = this.failNextSend; this.failNextSend = null; throw e; }
    const text = Buffer.from(raw, "base64url").toString("utf8");
    const [head, b64] = text.split("\r\n\r\n");
    const headers: Record<string, string> = {};
    for (const line of head.split("\r\n")) { const i = line.indexOf(":"); headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim(); }
    const id = `out${++this.n}`;
    const tid = threadId ?? `thread${this.n}`;
    let subject = headers["subject"];
    const m = subject.match(/^=\?UTF-8\?B\?(.+)\?=$/);
    if (m) subject = Buffer.from(m[1], "base64").toString("utf8");
    const s = { id, threadId: tid, raw, to: headers["to"], subject, body: Buffer.from(b64.replace(/\r\n/g, ""), "base64").toString("utf8"), headers };
    this.sent.push(s);
    return { id, threadId: tid };
  }

  /** A creator replies in-thread to the last message we sent them. */
  reply(to: Sent, from: string, text: string, opts: { id?: string; extraHeaders?: Record<string, string>; subject?: string; newThread?: boolean; toAddress?: string; noRefs?: boolean } = {}) {
    const id = opts.id ?? `in${++this.n}`;
    const msg: GmailMessage = {
      id, threadId: opts.newThread ? `thread-new-${this.n}` : to.threadId, labelIds: ["INBOX", "UNREAD"], internalDate: String(Date.now() + this.n),
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: `Creator <${from}>` }, { name: "To", value: opts.toAddress ?? to.headers["reply-to"] ?? to.headers["from"] },
          { name: "Subject", value: opts.subject ?? `Re: ${to.subject}` }, { name: "Message-ID", value: `<${id}@creator.test>` },
          ...(opts.noRefs ? [] : [{ name: "In-Reply-To", value: to.headers["message-id"] }, { name: "References", value: to.headers["message-id"] }]),
          ...Object.entries(opts.extraHeaders ?? {}).map(([name, value]) => ({ name, value })),
        ],
        body: { data: Buffer.from(`${text}\n\nOn Mon, Glowleaf wrote:\n> ${to.body.split("\n")[0]}`).toString("base64url") },
      },
    };
    this.inbox.set(id, msg);
    this.history.push({ id: ++this.historyId, messageId: id });
    return id;
  }

  lastTo(email: string) { return [...this.sent].reverse().find((s) => s.to === email)!; }
  allTo(email: string) { return this.sent.filter((s) => s.to === email); }
}
