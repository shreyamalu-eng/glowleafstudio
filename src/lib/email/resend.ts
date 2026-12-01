import "server-only";
import { createHmac, timingSafeEqual } from "crypto";

/**
 * Resend REST client (https://resend.com/docs). Sending requires a verified domain; replies are received on the same
 * domain (MX → Resend) and delivered to /api/email/webhook, with GET /emails/receiving polling as a fallback.
 */
const BASE = "https://api.resend.com";

export class EmailApiError extends Error {
  constructor(message: string, public status: number, public retryable: boolean) { super(message); }
}
export class EmailConfigError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function apiKey(): string {
  const k = process.env.RESEND_API_KEY?.trim();
  if (!k) throw new EmailConfigError("RESEND_API_KEY is not configured.");
  return k;
}

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey()}`, "Content-Type": "application/json", "User-Agent": "glowleaf-creator-desk", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      if (attempt < 3) { await sleep(500 * 2 ** attempt); continue; }
      throw new EmailApiError(`Network error calling Resend: ${(e as Error).message}`, 0, true);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 10) * 1000 : 600 * 2 ** attempt);
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 400);
      try { msg = (JSON.parse(text) as { message?: string }).message ?? msg; } catch { /* keep raw */ }
      // 401/403 (bad key), 422 (invalid recipient/domain) are not retryable; 409 = idempotency conflict in flight.
      throw new EmailApiError(`Resend ${method} ${path} failed (${res.status}): ${msg}`, res.status, res.status === 429 || res.status >= 500 || res.status === 409);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
}

export interface SendInput {
  from: string;
  to: string[];
  subject: string;
  text: string;
  replyTo?: string;
  inReplyTo?: string | null;
  references?: string | null;
  headers?: Record<string, string>;
  idempotencyKey: string;
  tags?: { name: string; value: string }[];
}

const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

export const resend = {
  /** Returns Resend's email id once the API has accepted the message. Same idempotency key within 24h ⇒ same email, never a duplicate. */
  async send(m: SendInput): Promise<{ id: string }> {
    const headers: Record<string, string> = { ...(m.headers ?? {}) };
    if (m.inReplyTo) headers["In-Reply-To"] = clean(m.inReplyTo);
    if (m.references) headers["References"] = clean(m.references);
    return call<{ id: string }>("POST", "/emails", {
      from: clean(m.from), to: m.to.map(clean), subject: clean(m.subject), text: m.text,
      ...(m.replyTo ? { reply_to: clean(m.replyTo) } : {}),
      headers, tags: m.tags,
    }, { "Idempotency-Key": m.idempotencyKey.slice(0, 256) });
  },
  getSent: (id: string) => call<{ id: string; message_id?: string; last_event?: string; to: string[] }>("GET", `/emails/${encodeURIComponent(id)}`),
  getReceived: (id: string) => call<ReceivedEmail>("GET", `/emails/receiving/${encodeURIComponent(id)}`),
  listReceived: (params: { limit?: number; after?: string } = {}) => {
    const q = new URLSearchParams({ limit: String(params.limit ?? 100), ...(params.after ? { after: params.after } : {}) });
    return call<{ data: { id: string; created_at: string; from: string; to: string[]; subject: string; message_id?: string }[]; has_more: boolean }>("GET", `/emails/receiving?${q}`);
  },
  listDomains: () => call<{ data: { id: string; name: string; status: string; capabilities?: { sending?: string; receiving?: string } }[] }>("GET", "/domains"),
  listWebhooks: () => call<{ data: { id: string; endpoint: string; events: string[]; status?: string }[] }>("GET", "/webhooks"),
};

export interface ReceivedEmail {
  id: string;
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  text: string | null;
  html: string | null;
  headers: Record<string, string | string[]>;
  message_id: string | null;
  created_at: string;
  reply_to?: string[];
}

/** Verifies a Resend (Svix) webhook signature over the raw body. */
export function verifyWebhook(raw: string, h: { id: string | null; timestamp: string | null; signature: string | null }, secret: string, toleranceSec = 300): boolean {
  if (!h.id || !h.timestamp || !h.signature || !secret) return false;
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const expected = createHmac("sha256", key).update(`${h.id}.${h.timestamp}.${raw}`).digest();
  return h.signature.split(" ").some((part) => {
    const [ver, sig] = part.split(",");
    if (ver !== "v1" || !sig) return false;
    const got = Buffer.from(sig, "base64");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** Sender configuration. The domain must be verified in Resend for sending and receiving. */
export function senderConfig() {
  const from = process.env.EMAIL_FROM?.trim();
  if (!from || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from)) throw new EmailConfigError("EMAIL_FROM (e.g. partnerships@outreach.example.com) is not configured.");
  const [local, domain] = from.split("@");
  return { from, local: local.split("+")[0], domain: domain.toLowerCase() };
}

/** Per-invitation reply address, so every reply maps to exactly one invitation even across campaigns. */
export function replyAddressFor(replyToken: string): string {
  const { local, domain } = senderConfig();
  return `${local}+${replyToken}@${domain}`;
}

export function replyTokenFromAddresses(addrs: string[]): string | null {
  for (const a of addrs) {
    const m = a.toLowerCase().match(/^[^@+]+\+([a-z0-9]{8,32})@/);
    if (m) return m[1];
  }
  return null;
}
