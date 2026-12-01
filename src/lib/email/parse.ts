/** Inbound email parsing helpers. Pure functions (unit tested). */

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

export function isBounceSender(fromEmail: string | null): boolean {
  return /^(mailer-daemon|postmaster)@/i.test(fromEmail ?? "");
}

export function parseInviteCode(subject: string): string | null {
  const m = subject.match(/\[([A-Za-z0-9][A-Za-z0-9_-]{0,40})\]/);
  return m ? m[1] : null;
}
