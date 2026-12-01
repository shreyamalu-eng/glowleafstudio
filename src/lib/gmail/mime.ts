/** RFC 5322 message building and Gmail payload parsing. Pure functions (unit tested). */

const noCrlf = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

function encodeHeaderValue(v: string): string {
  const clean = noCrlf(v);
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function formatAddress(email: string, name?: string): string {
  const e = noCrlf(email);
  if (!name) return e;
  const n = noCrlf(name).replace(/["\\]/g, "");
  return /^[\x20-\x7e]*$/.test(n) ? `"${n}" <${e}>` : `${encodeHeaderValue(n)} <${e}>`;
}

export interface BuildMessageInput {
  from: string; // already formatted
  to: string[];
  replyTo?: string;
  subject: string;
  body: string;
  messageId: string; // with angle brackets
  inReplyTo?: string | null;
  references?: string | null;
  extraHeaders?: Record<string, string>;
}

export function buildRawMessage(m: BuildMessageInput): string {
  const lines = [
    `From: ${noCrlf(m.from)}`,
    `To: ${m.to.map(noCrlf).join(", ")}`,
    ...(m.replyTo ? [`Reply-To: ${noCrlf(m.replyTo)}`] : []),
    `Subject: ${encodeHeaderValue(m.subject)}`,
    `Message-ID: ${noCrlf(m.messageId)}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${noCrlf(m.inReplyTo)}`] : []),
    ...(m.references ? [`References: ${noCrlf(m.references)}`] : []),
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    ...Object.entries(m.extraHeaders ?? {}).map(([k, v]) => `${k.replace(/[^A-Za-z0-9-]/g, "")}: ${noCrlf(v)}`),
  ];
  const b64 = Buffer.from(m.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  return Buffer.from(`${lines.join("\r\n")}\r\n\r\n${b64}`, "utf8").toString("base64url");
}

export function extractEmailAddress(header: string | undefined | null): string | null {
  if (!header) return null;
  const m = header.match(/<([^>]+)>/);
  const raw = (m ? m[1] : header).trim().replace(/^mailto:/i, "");
  return raw.includes("@") ? raw.toLowerCase() : null;
}

export function splitAddressList(header: string | undefined | null): string[] {
  if (!header) return [];
  return header.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(extractEmailAddress).filter((x): x is string => Boolean(x));
}

export interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

export function headerMap(p?: GmailPart): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of p?.headers ?? []) out[h.name.toLowerCase()] = h.value;
  return out;
}

const decode = (d?: string) => (d ? Buffer.from(d, "base64url").toString("utf8") : "");

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractBody(p?: GmailPart): string {
  if (!p) return "";
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (x: GmailPart) => {
    if (x.filename) return; // attachments
    if (x.mimeType === "text/plain" && x.body?.data) plain.push(decode(x.body.data));
    else if (x.mimeType === "text/html" && x.body?.data) html.push(decode(x.body.data));
    for (const c of x.parts ?? []) walk(c);
  };
  walk(p);
  if (plain.length) return plain.join("\n").trim();
  if (html.length) return htmlToText(html.join("\n"));
  return "";
}

/** Removes quoted history so only the creator's newest words are interpreted. */
export function stripQuoted(text: string): string {
  let t = text.replace(/\r\n/g, "\n");
  const cutPatterns = [
    /\n[^\n]*On [^\n]{0,250}(\n[^\n]{0,250})?wrote:\s*(\n|$)/i,
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\n_{5,}\s*\nFrom:/i,
    /\nFrom: [^\n]+\n(Sent|Date): /i,
    /\n-{2,}\s*Forwarded message/i,
  ];
  for (const re of cutPatterns) {
    const m = re.exec("\n" + t);
    if (m) t = ("\n" + t).slice(0, m.index).trim();
  }
  t = t.split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
  // drop a trailing "-- " signature block
  t = t.replace(/\n-- ?\n[\s\S]*$/, "");
  return t.trim();
}

export function isAutoReply(h: Record<string, string>, subject: string): boolean {
  const auto = (h["auto-submitted"] ?? "").toLowerCase();
  return (auto !== "" && auto !== "no") || Boolean(h["x-autoreply"]) || Boolean(h["x-autorespond"]) ||
    (h["precedence"] ?? "").toLowerCase() === "auto_reply" || /^(auto(matic)? ?reply|out of (the )?office)/i.test(subject);
}

export function isBounce(h: Record<string, string>, fromEmail: string | null, p?: GmailPart): boolean {
  const from = fromEmail ?? "";
  return /^(mailer-daemon|postmaster)@/i.test(from) || /multipart\/report/i.test(h["content-type"] ?? "") ||
    (p?.mimeType ?? "").includes("multipart/report") || Boolean(h["x-failed-recipients"]);
}

export function parseInviteCode(subject: string): string | null {
  const m = subject.match(/\[([A-Za-z0-9][A-Za-z0-9_-]{0,40})\]/);
  return m ? m[1] : null;
}

/** Per-invitation reply address via plus-addressing: name+token@domain is delivered to name@domain's inbox. */
export function replyAddressFor(sender: string, replyToken: string): string {
  const [local, domain] = sender.split("@");
  return `${local.split("+")[0]}+${replyToken}@${domain}`;
}

export function replyTokenFromAddresses(addrs: string[]): string | null {
  for (const a of addrs) {
    const m = a.toLowerCase().match(/^[^@+\s]+\+([a-f0-9]{16})@/);
    if (m) return m[1];
  }
  return null;
}
