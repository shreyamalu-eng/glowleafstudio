import "server-only";
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";

/**
 * Generic mailbox over SMTP (send) + IMAP (read). Defaults to Gmail / Google Workspace with an app password:
 *   MAIL_USER=you@school.edu  MAIL_PASSWORD=<16-char app password>
 * Any other provider works by also setting MAIL_SMTP_HOST / MAIL_IMAP_HOST (and ports).
 * Emails therefore go out from — and replies are read in — the user's own mailbox.
 */
export class MailConfigError extends Error {}
export class MailError extends Error {
  constructor(message: string, public retryable: boolean) { super(message); }
}

export function mailConfig() {
  const user = (process.env.MAIL_USER ?? process.env.GMAIL_USER ?? "").trim();
  const pass = (process.env.MAIL_PASSWORD ?? process.env.GMAIL_APP_PASSWORD ?? "").replace(/\s+/g, "");
  if (!user || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(user)) throw new MailConfigError("MAIL_USER (the mailbox address to send from) is not configured.");
  if (!pass) throw new MailConfigError("MAIL_PASSWORD (the mailbox app password) is not configured.");
  return {
    user: user.toLowerCase(), pass,
    smtpHost: process.env.MAIL_SMTP_HOST?.trim() || "smtp.gmail.com",
    smtpPort: Number(process.env.MAIL_SMTP_PORT || 465),
    imapHost: process.env.MAIL_IMAP_HOST?.trim() || "imap.gmail.com",
    imapPort: Number(process.env.MAIL_IMAP_PORT || 993),
  };
}

export function mailConfigured(): boolean {
  try { mailConfig(); return true; } catch { return false; }
}

const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

/** Per-invitation reply address via plus-addressing: user+token@domain is delivered to user@domain's inbox. */
export function replyAddressFor(sender: string, token: string): string {
  const [local, domain] = sender.split("@");
  return `${local.split("+")[0]}+${token}@${domain}`;
}

export function replyTokenFromAddresses(addrs: string[]): string | null {
  for (const a of addrs) {
    const m = a.toLowerCase().match(/^[^@+\s]+\+([a-f0-9]{16})@/);
    if (m) return m[1];
  }
  return null;
}

export interface OutgoingMail {
  fromName: string;
  to: string[];
  subject: string;
  text: string;
  replyTo?: string;
  messageId: string; // with angle brackets
  inReplyTo?: string | null;
  references?: string | null;
  headers?: Record<string, string>;
}

function classifySmtpError(e: unknown): Error {
  const err = e as { code?: string; responseCode?: number; message?: string };
  const msg = err.message ?? String(e);
  if (err.code === "EAUTH" || err.responseCode === 535 || err.responseCode === 534)
    return new MailConfigError(`The mailbox rejected the login (${msg.slice(0, 160)}). Check MAIL_USER / MAIL_PASSWORD (app password).`);
  if (err.responseCode && err.responseCode >= 500) return new MailError(`SMTP rejected the message (${err.responseCode}): ${msg.slice(0, 300)}`, false);
  return new MailError(`SMTP error: ${msg.slice(0, 300)}`, true); // 4xx, timeouts, network
}

export const mailbox = {
  /** Sends via SMTP. Resolves only once the server has accepted the message. */
  async send(m: OutgoingMail): Promise<{ messageId: string; accepted: string[]; rejected: string[] }> {
    const c = mailConfig();
    const transport = nodemailer.createTransport({
      host: c.smtpHost, port: c.smtpPort, secure: c.smtpPort === 465, auth: { user: c.user, pass: c.pass },
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    });
    try {
      const info = await transport.sendMail({
        from: { name: clean(m.fromName).replace(/["<>]/g, ""), address: c.user },
        to: m.to.map(clean), subject: clean(m.subject), text: m.text,
        ...(m.replyTo ? { replyTo: clean(m.replyTo) } : {}),
        messageId: clean(m.messageId),
        ...(m.inReplyTo ? { inReplyTo: clean(m.inReplyTo) } : {}),
        ...(m.references ? { references: clean(m.references) } : {}),
        headers: m.headers ?? {},
      });
      const accepted = (info.accepted ?? []).map(String);
      const rejected = (info.rejected ?? []).map(String);
      if (!accepted.length) throw new MailError(`SMTP accepted no recipients (rejected: ${rejected.join(", ")})`, false);
      return { messageId: info.messageId ?? m.messageId, accepted, rejected };
    } catch (e) {
      throw e instanceof MailError || e instanceof MailConfigError ? e : classifySmtpError(e);
    } finally {
      transport.close();
    }
  },

  /** Checks the SMTP login (used before launching a campaign). */
  async verify(): Promise<void> {
    const c = mailConfig();
    const transport = nodemailer.createTransport({ host: c.smtpHost, port: c.smtpPort, secure: c.smtpPort === 465, auth: { user: c.user, pass: c.pass }, connectionTimeout: 15_000 });
    try { await transport.verify(); } catch (e) { throw classifySmtpError(e); } finally { transport.close(); }
  },

  async withImap<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const c = mailConfig();
    const client = new ImapFlow({ host: c.imapHost, port: c.imapPort, secure: true, auth: { user: c.user, pass: c.pass }, logger: false });
    try {
      await client.connect();
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/auth|credentials|login/i.test(msg) || (e as { authenticationFailed?: boolean }).authenticationFailed)
        throw new MailConfigError("The mailbox rejected the IMAP login. Check MAIL_USER / MAIL_PASSWORD (app password) and that IMAP is enabled.");
      throw new MailError(`IMAP connection failed: ${msg.slice(0, 200)}`, true);
    }
    try { return await fn(client); } finally { await client.logout().catch(() => {}); }
  },

  /** Crash recovery: did a message with this Message-ID already reach the Sent folder? */
  async existsInSent(messageId: string): Promise<boolean> {
    return mailbox.withImap(async (client) => {
      const boxes = await client.list();
      const sent = boxes.find((b) => b.specialUse === "\\Sent")?.path ?? "[Gmail]/Sent Mail";
      const lock = await client.getMailboxLock(sent);
      try {
        const hits = await client.search({ header: { "message-id": messageId } }, { uid: true });
        return Array.isArray(hits) && hits.length > 0;
      } finally { lock.release(); }
    });
  },

  /**
   * Reads new INBOX messages after the UID checkpoint. First run (or a UIDVALIDITY change) starts from the last 24h.
   * Returns at most `max` messages, oldest first, plus the new checkpoint.
   */
  async fetchInbox(cursor: { uidValidity: string | null; lastUid: number | null }, max = 40): Promise<{ uidValidity: string; lastUid: number; messages: InboundMail[] }> {
    return mailbox.withImap(async (client) => {
      const lock = await client.getMailboxLock("INBOX");
      try {
        const mb = client.mailbox as unknown as { uidValidity: bigint; uidNext: number };
        const uidValidity = String(mb.uidValidity);
        let uids: number[];
        if (!cursor.uidValidity || cursor.uidValidity !== uidValidity || cursor.lastUid === null) {
          const r = await client.search({ since: new Date(Date.now() - 24 * 3600_000) }, { uid: true });
          uids = Array.isArray(r) ? r : [];
        } else {
          const r = await client.search({ uid: `${cursor.lastUid + 1}:*` }, { uid: true });
          uids = (Array.isArray(r) ? r : []).filter((u) => u > cursor.lastUid!);
        }
        uids.sort((a, b) => a - b);
        const batch = uids.slice(0, max);
        const messages: InboundMail[] = [];
        if (batch.length) {
          for await (const msg of client.fetch(batch.join(","), { uid: true, source: true }, { uid: true })) {
            if (!msg.source) continue;
            messages.push(await parseRawMail(msg.source, `imap:${uidValidity}:${msg.uid}`, msg.uid));
          }
        }
        messages.sort((a, b) => a.uid - b.uid);
        const lastUid = batch.length ? batch[batch.length - 1] : cursor.uidValidity === uidValidity && cursor.lastUid !== null ? cursor.lastUid : Math.max(mb.uidNext - 1, 0);
        return { uidValidity, lastUid, messages };
      } finally { lock.release(); }
    });
  },
};

export interface InboundMail {
  key: string;         // stable unique id, e.g. imap:<uidvalidity>:<uid>
  uid: number;
  from: string | null;
  to: string[];        // To + Cc + Delivered-To + X-Original-To
  subject: string;
  text: string;
  html: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  headers: Record<string, string>;
  date: Date;
}

const addrs = (a: AddressObject | AddressObject[] | undefined): string[] =>
  (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value.map((v) => (v.address ?? "").toLowerCase())).filter(Boolean);

/** Parses a raw RFC 822 message into the fields the engine needs. Pure (unit tested). */
export async function parseRawMail(raw: Buffer | string, key: string, uid = 0): Promise<InboundMail> {
  const p = await simpleParser(raw);
  const headers: Record<string, string> = {};
  for (const line of p.headerLines ?? []) {
    const k = line.key.toLowerCase();
    const v = line.line.slice(line.line.indexOf(":") + 1).trim();
    headers[k] = headers[k] ? `${headers[k]} ${v}` : v;
  }
  const extra = [headers["delivered-to"], headers["x-original-to"]].filter(Boolean).flatMap((v) => v.split(/[,\s]+/)).map((v) => v.replace(/[<>]/g, "").toLowerCase()).filter((v) => v.includes("@"));
  const refs = Array.isArray(p.references) ? p.references.join(" ") : p.references ?? null;
  return {
    key, uid,
    from: addrs(p.from)[0] ?? null,
    to: [...new Set([...addrs(p.to), ...addrs(p.cc), ...extra])],
    subject: p.subject ?? "",
    text: (p.text ?? "").trim(),
    html: typeof p.html === "string" ? p.html : null,
    messageId: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    references: refs,
    headers,
    date: p.date ?? new Date(),
  };
}
