# Glowleaf Studio — Creator Desk

An AI-run creator outreach and fee negotiation desk for Glowleaf, a Mumbai D2C skincare brand.

The brand manager uploads one Excel workbook, reviews the validation preview, and launches. Each invitation then gets its own email agent. The agent sends the invitation **from the brand manager's own mailbox** (SMTP, e.g. Gmail with an app password) to the **exact** address in the roster. It reads the creator's real replies from that mailbox's inbox (IMAP), interprets them with **Google Gemini**, applies deterministic fee rules, and replies in the same thread. It continues until every invitation is `CONFIRMED`, `DECLINED`, `NO_RESPONSE` or `ESCALATED`. The manager gets a separate `ESCALATION [INV-xxx]` email for each decision only they can make, and exactly one `Creator outreach summary` email at the end.

> **Nothing is simulated in the application.** There are no hardcoded or dummy recipients and no fake inbound messages. An email is marked sent only when the mail server accepts it over SMTP, and a creator is marked as having replied only when a real email has been read from the inbox over IMAP. Test doubles exist **only** under `tests/` and are never imported by the app.

---

## 1. How it works

```mermaid
flowchart LR
  subgraph Trigger
    M[Brand manager<br/>uploads .xlsx]
    CR[Creator replies<br/>by email]
    CRON[Supabase Cron<br/>every minute]
  end
  subgraph Input
    V[Workbook parser +<br/>validator]
    G[IMAP inbox sync<br/>every minute]
  end
  subgraph Context
    DB[(Postgres: roster, brief,<br/>fees, thread, history,<br/>do-not-contact)]
  end
  subgraph Processing
    MATCH[Match reply → invitation<br/>reply token / Message-ID / INV + sender]
    RULES[Deterministic rules engine<br/>fee cap, 1 counter, 1 clarification,<br/>opt-out, escalation]
    GUARD[Send guards: status, DNC,<br/>exact recipient, draft validator]
  end
  subgraph AI
    CLS[Gemini: classify reply<br/>structured JSON]
    DRAFT[Gemini: draft reply<br/>for the decided action]
  end
  subgraph Output
    SEND[SMTP send from your mailbox<br/>same thread]
    ESC[ESCALATION INV-xxx<br/>to manager]
    SUM[Creator outreach summary<br/>exactly once]
    HUMAN{{Manager decision<br/>human review gate}}
  end
  M --> V --> DB --> SEND
  CR --> G --> MATCH --> CLS --> RULES --> DRAFT --> GUARD --> SEND
  RULES --> ESC --> HUMAN --> SEND
  CRON --> G
  CRON --> RULES
  RULES --> SUM
```

**The AI interprets; the application decides.** Gemini returns a structured classification (`intent`, `requested_fee`, `agreed_fee`, `explicit_fee_acceptance`, …). From there, `src/lib/negotiation/engine.ts` alone chooses the action and the fee, and the database enforces the cap again with `CHECK` constraints and a state-machine trigger. AI drafts can only state the fee the engine allows: `validateDraft()` rejects any other amount, any rights or exclusivity language, or any mention of internal limits, and falls back to a fixed template.

### Negotiation rules (enforced in code and in the database)

| Situation | Action | Outcome |
|---|---|---|
| Opening offer | Always the creator's standard fee | `CONTACTED` |
| Clear "yes" to the fee on the table | Confirmation email | `CONFIRMED` at that fee |
| Asks for a fee ≤ max, as a soft ask ("could you do 13k?") | Agree, then ask them to confirm that exact fee | `AWAITING_RESPONSE`, then `CONFIRMED` |
| Commits to a fee ≤ max ("I'll do it for 13,000") | Confirmation email | `CONFIRMED` at that fee |
| Asks for more than the max (first time) | One counteroffer at exactly the max | `NEGOTIATING` |
| Still above the max after the counter | Polite no | `DECLINED` |
| "Interested", "sounds good", "let me think", anything unclear | One clarification question | `CLARIFICATION` |
| Still unclear after the clarification | Polite close | `DECLINED` |
| Exclusivity, paid-ad or usage rights, any term not in the brief | Pause; neutral "passed to manager" note; `ESCALATION [INV-xxx]` email | `ESCALATED` |
| "Don't contact me" or unsubscribe (beats every other rule) | No reply; reminders cancelled; address added to the do-not-contact list across all campaigns | `DECLINED` |
| No reply 30 min after the invite | One reminder | — |
| No reply to our latest message at the 2 h cutoff | — | `NO_RESPONSE` |
| Out-of-office auto-reply | Ignored; doesn't count as a reply | — |
| Same email sent twice | Second copy ignored | — |
| Reply after the invitation is closed | Recorded only (opt-outs still honoured) | unchanged |
| Invite can't be delivered (bounce, permanent send failure) | Manager escalation | `ESCALATED` |
| AI can't interpret a reply after retries | Manager escalation, never a guess | `ESCALATED` |

The fee a creator "agreed to" must appear in their own words, or be the fee already on the table. The model can't put a number in their mouth, and instructions embedded in a creator's email are treated as data.

---

## 2. Architecture

| Layer | Implementation |
|---|---|
| UI | Next.js 15 App Router, React 19, TypeScript, Tailwind, hand-written shadcn-style components, Lucide icons |
| Engine | Server-side TypeScript in `src/lib/engine/*`, run from Next.js route handlers on Vercel |
| Scheduler | **Supabase Cron** (pg_cron + pg_net) POSTs `/api/cron/tick` every minute. The tick reads new inbox mail, runs due jobs and recovers stranded work |
| Inbound | **IMAP** sync of the mailbox INBOX after a UID checkpoint (UIDVALIDITY-aware). Only mail that matches an invitation is stored, so unrelated personal mail never enters the database |
| Queue | `scheduled_jobs` table: `FOR UPDATE SKIP LOCKED` claiming, dedupe keys, exponential backoff, stale-lock reclaim |
| Concurrency | Per-invitation lease, so the agent turn, the send and the cutoff for one invitation never overlap. Different invitations run in parallel |
| Data | Supabase Postgres via `DATABASE_URL` (transaction pooler), with RLS on every table. API keys exist only in server env |
| Storage | Original workbooks go to a private Supabase Storage bucket, `workbooks` |
| Email | **SMTP** from the user's own mailbox (nodemailer; Gmail by default, any provider via `MAIL_SMTP_HOST`). Each email has a stable Message-ID: after a crash, the Sent folder is checked over IMAP before any resend, so duplicates can't happen. `In-Reply-To`/`References` threading and a per-invitation `Reply-To` plus-address |
| AI | Gemini REST API (`gemini-3.8-flash` by default, low thinking level). Structured JSON output via `responseSchema`, re-validated server-side with zod |

**Why route handlers rather than Edge Functions?** The engine is one TypeScript codebase, shared by the UI's "launch" and "check inbox" actions, the cron tick and the admin setup endpoint. Running it in Node route handlers avoids keeping two copies of the business rules in Node and Deno. Supabase still drives it (Cron), and all state is in Postgres, so nothing depends on a developer machine or an open browser. A restart loses nothing.

### Threading and matching

- Every creator email uses the same subject, `[INV-001] Glowleaf Creator Collaboration: <campaign>`, so it always starts with the invite ID. Follow-ups set `In-Reply-To` to the creator's latest Message-ID, plus a `References` chain, so mail clients thread the conversation.
- Each invitation has a unique **reply address** using plus-addressing on your own mailbox, `you+<16-hex-token>@yourdomain`, set as `Reply-To`. Plus-addresses arrive in the same inbox. When a creator hits Reply, the recipient address alone identifies the invitation, even when the same creator is in several campaigns.
- Matching order for an inbound email: the reply token in a recipient address, then `In-Reply-To`/`References` against Message-IDs we sent, then the `[INV-xxx]` in the subject combined with the **exact sender address** within live campaigns. It is never matched by name.
- Mail from anyone other than the roster address is never acted on. Duplicates are de-duplicated by the IMAP message key (unique) and by a hash of the message body.

### Delivery states

Outbound: `QUEUED → SENDING → ACCEPTED` (the SMTP server accepted it) / `FAILED` (retried with backoff) / `BOUNCED` (a mailer-daemon bounce arrived in the thread, which escalates the invitation) / `CANCELLED` (a guard blocked it at send time). Before every send the engine re-checks the invitation status, the do-not-contact list, the campaign state, whether a reminder still applies, and that the recipient **equals the roster address**.

---

## 3. Setup

### Prerequisites
Node 20+, a Supabase project, a mailbox with SMTP/IMAP access (e.g. Gmail with an app password), a Gemini API key, and a Vercel account.

### 3.1 Supabase
1. Create a project. Copy the **Project URL**, **anon key** and **service role key** (Settings → API), and the **Transaction pooler** connection string (Connect → port 6543). That string is your `DATABASE_URL`.
2. Enable the extensions **pg_cron** and **pg_net** (Database → Extensions).
3. In the SQL editor, store the app URL and cron secret in Vault:
   ```sql
   select vault.create_secret('https://YOUR-APP.vercel.app', 'app_url');
   select vault.create_secret('YOUR_CRON_SECRET', 'cron_secret');
   ```
4. Apply the migrations, either with `supabase db push` or:
   ```bash
   DATABASE_URL="postgres://..." npm run db:migrate
   ```
   This creates the schema, the RLS policies, the every-minute cron job and the private `workbooks` bucket. If you ran it before enabling pg_cron, rerun `supabase/migrations/20261201000100_cron.sql` in the SQL editor.
5. Optional: if you want a sign-in gate, enable Email (magic link) auth and set `REQUIRE_AUTH=true`. It is off by default, so the evaluation link opens without a login wall.

### 3.2 Mailbox (email)
The app sends from, and reads replies in, one real mailbox. For Gmail or Google Workspace (including school accounts):
1. Turn on **2-Step Verification** for the account.
2. Create an **app password** at https://myaccount.google.com/apppasswords. It's 16 letters; spaces don't matter.
3. Make sure IMAP is allowed. It's on by default for Gmail; Workspace admins can disable it.
4. Set `MAIL_USER` (the address) and `MAIL_PASSWORD` (the app password).

For other providers, also set `MAIL_SMTP_HOST`/`MAIL_SMTP_PORT` and `MAIL_IMAP_HOST`/`MAIL_IMAP_PORT`. Launching is refused, and nothing is sent, until the SMTP login works.

### 3.3 Gemini (AI)
Create a key in Google AI Studio and set `GEMINI_API_KEY`. The default model is `gemini-3.8-flash` (`gemini-2.5-flash` is no longer available to new keys). Change it with `GEMINI_MODEL`.

### 3.4 Environment
Copy `.env.example` to `.env.local` and fill it in. Generate `CRON_SECRET` with:
```bash
openssl rand -base64 32
```

### 3.5 Run locally
```bash
npm install
npm run dev
```
Open http://localhost:3000. **Settings** shows the mailbox login, inbox sync health and the AI model.

If your machine reaches the internet through a proxy, Node's built-in `fetch` ignores it unless you run with `NODE_USE_ENV_PROXY=1`.

### 3.6 Deploy to Vercel
1. Push this repo to GitHub and import it in Vercel (framework: Next.js).
2. Add every variable from `.env.example` to the project's environment variables, with `APP_URL` set to the production URL.
3. Deploy, then run the one-click database setup, which applies the migrations and stores the scheduler's Vault secrets:
   ```bash
   curl -X POST https://YOUR-APP.vercel.app/api/admin/setup -H "Authorization: Bearer $CRON_SECRET"
   ```
4. Open `/api/health`. It should report `database: ok`, `mailbox: configured (...)`, `ai: gemini (...)` and `cron: configured`.

---

## 4. Using it

1. **Campaigns → New campaign**: upload the `.xlsx`/`.xls` file. Validation runs first. On any error nothing is created or sent, and each problem is listed with its sheet, row and field.
2. Review the preview: creator count, campaigns, standard and maximum budget, and every recipient address exactly as uploaded. Any do-not-contact matches are flagged.
3. **Launch campaign**. The invites go out straight away, the reminder fires at +30 min, and the cutoff at +120 min (both configurable in Settings).
4. Watch the **invitation tracker**, open any invitation to see the full thread with the AI interpretation and rules decision for each reply, and handle **Escalations**.
5. When every invitation is accounted for, the summary is sent once to every distinct manager email in the sheet:
   ```
   INV-001 | CONFIRMED | 12000
   INV-002 | DECLINED | -
   INV-003 | NO_RESPONSE | -
   INV-004 | ESCALATED | -
   ```

### HTTP API (for automated runs)
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/campaigns` | multipart `file` (.xlsx/.xls). Returns `201` with the preview, or `422` with `errors[]` (sheet, row, field, message). Add the field or query `launch=true` to launch immediately when the workbook is valid |
| `POST` | `/api/campaigns/:id/launch` | Launch a validated campaign (`409` if invalid, already launched, or the mailbox login fails) |
| `GET` | `/api/campaigns/:id` | Campaign, invitations with status and fees, and the summary |
| `GET` | `/api/campaigns/:id/summary` | `text/plain` summary lines (`X-Summary-Final: true` once sent) |
| `POST` | `/api/escalations/:id/decision` | `{decision: APPROVE_TERMS \| REJECT_TERMS_CONTINUE \| CLOSE_DECLINED \| HANDLED_OFFLINE, notes}` |
| `POST` | `/api/cron/tick` | Engine tick (requires `Authorization: Bearer $CRON_SECRET`) |
| `POST` | `/api/admin/setup` | One-click database setup: migrations, Vault secrets, status report (requires `Authorization: Bearer $CRON_SECRET`) |
| `GET` | `/api/health` | Configuration and connectivity status |

---

## 5. Testing

```bash
npm test
```
This runs the unit tests: validator, rules engine, templates and draft guardrails, MIME. To also run the integration tests on Postgres:
```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/scratch npm test
```
**Warning:** the integration tests drop and recreate the `public` schema, so point them at a throwaway database.

The integration tests run the **real engine and schema** on PostgreSQL 16. Only the SMTP/IMAP mailbox and the Gemini call are replaced, by an in-memory mailbox and a deterministic classifier (`tests/support/*`). Raw-email parsing is unit-tested with the real `mailparser`.

**Live AI test, no mocks.** This sends the spec scenarios to the real Gemini API and checks the rules-engine outcome:
```bash
GEMINI_API_KEY=... npx vitest run tests/live
``` That lets the full multi-turn loop be asserted without real inboxes. Coverage against the required cases:

| # | Case | Where |
|---|---|---|
| 1–6 | Valid workbook (including the provided template), missing sheet, missing creator email, missing manager email, unknown creator, duplicate invite ID; plus bad fees, max < standard, bad dates, `.xls`, alternate headers | `tests/unit/workbook.test.ts` |
| 7–11 | Scenarios A–E (accept standard, in-range, above max, accept counter, insist) | unit + integration |
| 12–13 | Exclusivity / paid-ad rights → escalation + `ESCALATION [INV-xxx]` email | unit + integration |
| 14–15 | Ambiguous → one clarification → declined | unit + integration |
| 16 | No reply → one reminder → `NO_RESPONSE` at cutoff | integration |
| 17 | Opt-out: no reply sent, DNC, enforced in the next campaign | integration |
| 18, 22 | Duplicate email / duplicate notification (history replay) | integration |
| 19 | Late reply after close: recorded, no response | integration |
| 20 | Simultaneous replies; three workers ticking at once (no double send or process) | integration |
| 21 | Mail server outage → nothing marked sent → resumes when it recovers; launch refused while the mailbox login fails | integration |
| 23 | Crash recovery: stale `RUNNING` job reclaimed, `SENDING` message reconciled | integration |
| 24–25 | Summary sent exactly once, one line per invitation, to every manager | integration |
| — | Reply matching without the reply address (In-Reply-To, then INV + exact sender); stranger quoting an invite ID ignored and not stored; mailer-daemon bounce → escalation; IMAP replay de-duplicated | integration + unit |
| — | Cutoff vs. in-flight send race; AI outage → escalation; manager approve → creator confirms; DB rejects fee above cap / illegal transitions; prompt injection can't lift the cap; 5,000 randomised decisions never exceed max | unit + integration |

### Live email acceptance test (real email, nothing mocked)
1. Deploy, set `MAIL_USER`/`MAIL_PASSWORD`, run `/api/admin/setup`, and confirm `/api/health`.
2. Build a workbook whose creator emails are **inboxes you control** (2–3 first, then 12–15).
3. Run:
   ```bash
   node scripts/live-test.mjs https://YOUR-APP.vercel.app workbook.xlsx --launch
   ```
   Or use the UI.
4. Reply from each creator inbox **to the invitation email** (Reply goes to its `you+…@yourdomain` plus-address, which lands in your inbox). Try: accept; "could you do 13k?" then "yes"; "my rate is 18k" then "ok 15k" or "need 18k"; "interested"; exclusivity; "please don't email me again"; and leave one unanswered.
5. Watch the script or the tracker. Check each creator's thread, the `ESCALATION [INV-xxx]` emails at the manager address, and the single `Creator outreach summary`.

---

## 6. Status

| Area | Implemented | Verified | Notes |
|---|---|---|---|
| Schema, RLS, constraints, state-machine trigger, migrations | ✅ | ✅ applied to Postgres 16; constraint tests | Supabase-only parts (pg_cron, Vault, Storage bucket) are skipped on plain Postgres and **not yet run on the live Supabase project** |
| Workbook parsing and validation | ✅ | ✅ unit + HTTP (`curl`) | Accepts the provided template unchanged |
| Rules engine and AI guardrails | ✅ | ✅ unit + integration | |
| Engine: queue, reminders, cutoff, escalations, summary, recovery | ✅ | ✅ integration on Postgres (mailbox and Gemini replaced by test doubles) | |
| Gemini classification and drafting | ✅ | ✅ **live**: 13/13 scenario tests against the real API (A–E, vague, exclusivity, ad rights, opt-out, decline, prompt injection; AI drafts pass the guardrails) | Latency varies 3–37 s per call on Google's side; processing runs in retried background jobs |
| Mailbox sending (SMTP) and reading (IMAP) | ✅ | ⚠️ Raw-email parsing unit-tested; engine integration-tested with a mailbox stand-in. **Not yet run against the real mailbox** (needs the app password in the deployment) | Run the live acceptance test after setting `MAIL_PASSWORD` |
| UI (Overview, Campaigns, Escalations, Settings) | ✅ | ✅ production build + screenshots; renders safely with no backend | |
| Supabase Auth sign-in | ✅ optional | ⚠️ not exercised | Off by default (`REQUIRE_AUTH`) |
| Vercel deployment | — | ⚠️ not deployed yet | Follow §3.6 |

### Security notes
- All credentials are server-side environment variables. The browser never sees the database URL, the mailbox app password or the Gemini key.
- The cron and admin-setup endpoints require a bearer secret. Database errors are never echoed on public pages.
- Creator email content is untrusted. It is isolated in tags for the model, its classification is schema-validated server-side, fees are checked against the creator's own text, and drafts are validated before sending.
- The dashboard is public by default (a requirement for the evaluation link). Set `REQUIRE_AUTH=true` after evaluation.
