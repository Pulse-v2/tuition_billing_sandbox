# Tuition Billing Sandbox

A billing platform for private schools, built to show how money-moving software stays correct when things go wrong.
It covers families, students, fee plans, discounts, invoices, recurring card payments (Stripe test mode), a
double-entry ledger, staff tools, a parent portal, invoice PDFs and email/SMS notifications.

Its showcase is the **System Monitor**: a live view of webhooks, the job queue, retries and the ledger's balance. Next
to it, a **Chaos panel** breaks things on purpose (declined cards, duplicate webhooks, a worker killed mid-charge, an
email provider outage) so you can watch the system recover without charging anyone twice or losing a cent.

**Live demo:** `https://<your-vercel-url>/demo`: one click signs you in as an admin, accountant or parent. The data
is shared and resets every night at 03:00 UTC. A 3-minute walkthrough is in [docs/demo-script.md](docs/demo-script.md).

![Chaos demo: a declined card retries, a duplicate webhook is absorbed, a killed worker's job is reclaimed](docs/media/chaos-demo.gif)

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Staff UI / Parent portal / Monitor]
  end
  subgraph Vercel["Vercel: apps/web (Next.js)"]
    RH[Route handlers<br/>zod + role/scope checks]
    WH["/api/webhooks/stripe<br/>signature check → inbox"]
    HC["/api/health"]
  end
  subgraph Supabase
    PG[(Postgres<br/>RLS · ledger · jobs · inbox · outbox)]
    AU[Auth]
    RT[Realtime]
    ST[(Storage<br/>private PDFs)]
  end
  subgraph Fly["Fly.io: apps/worker (Node 22, 256 MB)"]
    W[Queue consumer<br/>SKIP LOCKED leases]
    S[Scheduler<br/>billing · nightly demo reset]
  end
  Stripe[(Stripe<br/>test mode)]

  UI -- session --> RH
  UI -- sign in --> AU
  UI -- live updates --> RT
  RH -- one transaction:<br/>change + ledger + jobs --> PG
  Stripe -- webhooks --> WH --> PG
  W -- claim / complete --> PG
  S --> PG
  W -- PaymentIntents<br/>idempotency keys --> Stripe
  W -- upload PDFs --> ST
  RH -- 60 s signed URL --> ST
  PG -- changes --> RT
```

| Path | What it is |
|---|---|
| `apps/web` | Next.js (App Router, Tailwind): staff UI, parent portal, Monitor, REST route handlers, Stripe webhook endpoint |
| `apps/worker` | Node 22 long-running worker: job queue consumer and scheduler. One Fly.io machine, no HTTP service |
| `packages/core` | Pure domain logic: money, discounts, invoices, statements, backoff, templates. No I/O |
| `packages/db` | postgres.js client, typed SQL, ledger posting, the queue (enqueue, claim, complete, fail) |
| `packages/payments` | Stripe (test mode): charges, webhook intake, event processing, a built-in fake Stripe |
| `packages/documents` | PDF rendering (pdf-lib) and a small Supabase Storage client |
| `supabase/` | Migrations, seed, pgTAP tests |

## Key design decisions

- **Money is integer cents** (`bigint` in SQL, safe integers in TypeScript) and always USD. No floats anywhere.
- **Double-entry, append-only ledger.** Every invoice, payment, adjustment and refund posts a journal entry whose
  lines must sum to zero. A deferred constraint trigger in Postgres enforces it, and UPDATE and DELETE are blocked by
  triggers. Corrections are new reversing entries. `ledger_health` must always read $0.00.
- **Transactional outbox.** A state change, its ledger posting and the jobs it causes (charge the card, render the
  PDF, send the email) commit in **one** transaction. There is never a "write, then enqueue" gap where a crash loses
  work.
- **Webhook inbox.** The Stripe endpoint only verifies the signature, stores the event (unique event id) and enqueues
  its processing in one transaction, then answers 200. Redeliveries count as duplicates. Processing is idempotent and
  safe when events arrive out of order.
- **Postgres job queue with leases.** Workers claim with `FOR UPDATE SKIP LOCKED` in a materialized CTE (exactly one
  batch per claim) and hold a lease that their heartbeat extends. A dead worker's jobs are reclaimed when the lease
  expires. Completion is fenced on (worker, attempt), so a zombie can't overwrite its successor. Retries use
  exponential backoff with jitter, and a provider's `Retry-After` is honoured.
- **Idempotency keys everywhere,** enforced by unique constraints, never by "check then insert":
  `charge:{invoice}:{attempt}` at Stripe, `billing:{school}:{period}`, `notify:{template}:{event}:{channel}` and the
  ledger entry keys.
- **Authorization twice:** every route handler checks role and school/family scope, **and** Postgres RLS enforces the
  same rules on every browser read. Staff mutations are written to an audit log (actor, before/after).
- **Time is injected.** Handlers take a clock, and `DEMO_TIME_SCALE` shrinks real retry delays (a 3-day dunning wait
  becomes 26 seconds), so tests and demos control time.

## Tests

| Suite | Command | What it covers |
|---|---|---|
| Unit (Vitest) | `pnpm test:unit` | Pure logic: money, discounts, invoices, statements, backoff, templates, config |
| Integration (Vitest) | `pnpm test:integration` | Against local Supabase: queue, ledger, billing, payments, webhooks, documents, route handlers |
| pgTAP | `pnpm test:db` | Schema, RLS for every role, append-only rules, ledger balance, demo reset |
| End-to-end (Playwright) | `pnpm test:e2e` | Real browser, web server and worker: billing, payments, chaos recovery, portal, documents, demo sign-in |
| Smoke | `SMOKE_BASE_URL=… pnpm test:smoke` | A deployed site: health, worker heartbeat under 30 s, sign-in, Monitor |
| Stripe live | `pnpm test:stripe` | Real Stripe test mode (needs `STRIPE_SECRET_KEY`; not in CI) |

CI (GitHub Actions) runs lint, format, typecheck, unit, integration, pgTAP and e2e on every push and pull request. It
runs the smoke tests after every production deploy.

## Running costs

| Service | Plan | Cost |
|---|---|---|
| Supabase | Free (500 MB database, 1 GB Storage) | $0. The nightly reset keeps the data small |
| Vercel | Hobby | $0 |
| Fly.io | One `shared-cpu-1x` 256 MB machine, always on | About $2/month. The worker idles at about 40 MB and peaks near 60 MB during a billing run |
| Stripe | Test mode | $0 |

Deploying it yourself: [docs/deploy.md](docs/deploy.md). Project rules: [CLAUDE.md](CLAUDE.md). Build plan:
[docs/PLAN.md](docs/PLAN.md). Who can see and change what: [docs/roles.md](docs/roles.md).

## Local setup

### Prerequisites

- Node 22 (`nvm use` reads `.nvmrc`)
- pnpm 12 (`corepack enable` picks the version from `package.json`)
- Docker (running) and the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started)

### First run

```bash
pnpm install
cp .env.example .env.local        # repo root; paste ANON_KEY from `supabase start` into both *_ANON_KEY lines
supabase start                    # local Postgres, Auth, Realtime, Storage, Studio
supabase db reset                 # apply migrations + seed
pnpm --filter @tbs/web exec playwright install chromium   # once, for e2e tests
```

The local stack uses Supabase's default ports (API 54321, Postgres 54322, Studio http://localhost:54323). Only one
local Supabase project can use them at a time — run `supabase stop` in any other project first.

On Windows, if `supabase start` fails with "bind: An attempt was made to access a socket in a way forbidden by its
access permissions", Windows has reserved the port range (check with
`netsh int ipv4 show excludedportrange protocol=tcp`). In an Administrator PowerShell run `net stop winnat` then
`net start winnat`, then start Supabase again.

### Everyday commands

| Command | What it does |
|---|---|
| `pnpm dev` | Web app on http://localhost:3000 and the worker (logs `worker started`) |
| `pnpm lint` / `pnpm typecheck` | ESLint / TypeScript across all workspaces |
| `pnpm test` | All Vitest tests: unit + integration (needs `supabase start`) |
| `pnpm test:unit` | Unit tests only (no database) |
| `pnpm test:integration` | DB integration tests against local Supabase |
| `pnpm test:db` | pgTAP tests in `supabase/tests` |
| `pnpm test:e2e` | Playwright tests (starts the web dev server and a worker itself) |
| `pnpm test:stripe` | Live tests against Stripe test mode (skipped unless `STRIPE_SECRET_KEY` is set; not in CI) |
| `pnpm stripe:seed` | Create a Stripe test customer + saved card for every family (needs `STRIPE_SECRET_KEY`) |
| `pnpm test:smoke` | Smoke tests against `SMOKE_BASE_URL` (default http://localhost:3000; start web and worker first) |
| `pnpm demo:reset --yes` | Wipe **all** data in `DATABASE_URL` and seed the demo again (`--fake` for fake cards) |
| `pnpm format` | Prettier |
| `pnpm db:types` | Regenerate `packages/db/src/types.ts` from the local database (run after changing migrations) |

### Environment variables

See [.env.example](.env.example). `DATABASE_URL` defaults to the local Supabase database in tests.
`DEMO_TIME_SCALE` multiplies retry delays (`0.001` turns hours into seconds for demos).

## Billing and the ledger

Sign in at http://localhost:3000/login as `accountant@maple.test` / `Password123!` and open **Billing**. Pick a month
and click **Run billing**. This queues a `billing.run` job; the worker creates one invoice per active family, with
sibling and scholarship discounts applied, and the page shows the summary when the job finishes. Running the same
month again creates nothing (every family is "skipped"), even if several runs race.

The worker's scheduler also enqueues `billing.run` for the current month automatically, once per school and month
(idempotency key `billing:{school}:{period}`), from the school's `billing_day` (default 1) in its time zone. So
starting `pnpm dev` bills the current month for the seeded schools. Set `SCHEDULER_ENABLED=false` to turn it off.

Each invoice posts a double-entry journal entry (debit accounts receivable and discounts given, credit tuition
revenue) in the same transaction. The database rejects any entry whose lines don't sum to zero, and ledger rows can't
be updated or deleted. Check it any time in Studio:

```sql
select * from ledger_health;     -- total_cents and imbalanced_entries must be 0
select * from family_balances;   -- what each family owes
```

Calculation rules (discount order, rounding, sibling ranking) live in `packages/core` and are documented in
[packages/core/src/discounts.ts](packages/core/src/discounts.ts) and
[packages/core/src/invoice.ts](packages/core/src/invoice.ts).

## Job queue, worker and Monitor

Background work runs through a Postgres-backed queue (`public.jobs`) consumed by `apps/worker`:

- **Enqueue** inside the same transaction as the business change (transactional outbox), optionally with an
  idempotency key: the same key twice gives one job.
- **Claim** with `FOR UPDATE SKIP LOCKED`, so concurrent workers never take the same job. Each claim gives a
  **lease** (`locked_until`, 30 s by default) that the worker's heartbeat extends while the job runs. If the worker
  dies, the lease expires and another worker reclaims the job.
- **Fencing:** completing or failing a job checks `locked_by` and `attempts`, so a worker that lost its lease can't
  overwrite the result of the worker that took over.
- **Retries:** a failed attempt goes back to `queued` with exponential backoff and full jitter (1 s, 2 s, 4 s …
  capped at 1 h, times `DEMO_TIME_SCALE`). After `max_attempts` the job is `dead`. Invalid payloads, unknown types and
  `PermanentJobError` mark it `failed` with no retry.
- **Shutdown:** SIGTERM or Ctrl+C stops claiming, waits for running jobs (up to 20 s) and records `stopped_at`. A
  second Ctrl+C exits at once.

Handlers live in [apps/worker/src/handlers](apps/worker/src/handlers): `billing.run`, `invoice.charge`,
`stripe.event.process`, `notify.past_due`, `notify.reminder`, `notify.send`, `document.invoice_pdf`,
`document.statement_pdf`, `chaos.set_card`, `demo.reset`, `demo.sleep` and `demo.flaky`.
Every handler must be idempotent, because a job can run again after a lost lease.

Worker settings (all optional): `WORKER_CONCURRENCY` (4), `WORKER_POLL_MS` (500), `WORKER_LEASE_MS` (30000),
`WORKER_HEARTBEAT_MS` (5000), `WORKER_SHUTDOWN_TIMEOUT_MS` (20000), `WORKER_ID` (hostname-pid), `SCHEDULER_ENABLED`
(true) and `SCHEDULER_INTERVAL_MS` (60000).

### Monitor

Open http://localhost:3000/monitor as staff. Its panels and the Chaos panel are described in
[System Monitor and Chaos panel](#system-monitor-and-chaos-panel) below. The heartbeat indicator is green when a
worker beat in the last 15 s, grey when it stopped cleanly, red when it went silent.

To try the crash demo, run web and worker in **separate terminals**, so that stopping the worker leaves the web app
running:

```bash
pnpm --filter @tbs/web dev
pnpm --filter @tbs/worker dev
```

1. Click **Enqueue 50 demo.sleep**. Rows go queued → running → succeeded live.
2. Kill the worker mid-run: press Ctrl+C twice, or end the process. The heartbeat turns red after 15 s and the
   running rows stay `running`.
3. Start the worker again. Once the 30 s lease expires the stuck jobs are reclaimed (attempts 2/5) and finish.
4. Click **Enqueue 20 demo.flaky**. Each attempt fails with probability 0.6, so you see retries with "Next run in …"
   countdowns, and a few jobs end `dead` after 4 attempts.

## Payments (Stripe test mode)

Invoices are charged automatically to each family's saved test card. The flow:

1. **Billing run** creates the invoice and, in the same transaction, an `invoice.charge` job (attempt 1).
2. **`invoice.charge`** (worker) creates an off-session PaymentIntent with the Stripe idempotency key
   `charge:{invoice_id}:{attempt_no}` and records a `pending` payment. If the job crashes after Stripe charged, the
   retry sends the same key and Stripe returns the same PaymentIntent, so a card is never charged twice. A declined
   card is a normal outcome here, not a job failure.
3. **Stripe sends a webhook** to `POST /api/webhooks/stripe`. The route verifies the signature (bad → 400, nothing
   stored), inserts the event into the `webhook_events` inbox and enqueues `stripe.event.process`, all in one
   transaction, then answers 200. A redelivered event id only increments `duplicate_count`.
4. **`stripe.event.process`** (worker) applies the event in one transaction:
   - `payment_intent.succeeded` → payment `succeeded`, invoice `paid`, ledger entry (debit `cash_stripe`, credit the
     family's AR) with idempotency key `pi:{id}:succeeded`.
   - `payment_intent.payment_failed` → payment `failed`, then a retry `invoice.charge` after 1 h, 1 day and 3 days
     (× `DEMO_TIME_SCALE`). After the 4th failed attempt the invoice is `past_due` and a `notify.past_due` job is
     enqueued; it sends the `past_due` email and SMS.
   - Out-of-order safe: a `payment_failed` that arrives after the payment succeeded or the invoice was paid changes
     nothing (rules in [packages/core/src/payments.ts](packages/core/src/payments.ts)).
   - Other event types, and PaymentIntents this app did not create, are stored and marked `ignored`.

Without `STRIPE_SECRET_KEY` (and without `STRIPE_FAKE=true`, below) the worker does not handle `invoice.charge`: those
jobs stay queued (visible on the Monitor) until a worker with Stripe runs. Only test keys (`sk_test_…`) are accepted.

### Running it against Stripe

You need a Stripe account (test mode) and the [Stripe CLI](https://docs.stripe.com/stripe-cli)
(`winget install Stripe.StripeCLI`, then `stripe login`).

1. Put your test secret key in `.env.local`: `STRIPE_SECRET_KEY=sk_test_…`.
2. Forward webhooks and copy the printed `whsec_…` into `.env.local` as `STRIPE_WEBHOOK_SECRET`:
   ```bash
   stripe listen --forward-to localhost:3000/api/webhooks/stripe
   ```
3. `pnpm stripe:seed`. Every family gets a customer with `pm_card_visa`, except the **Carter** family (Maple) and
   the **Jensen** family (Riverside), who get `pm_card_chargeCustomerFail`: their cards attach but every charge is
   declined.
4. For a quick dunning demo set `DEMO_TIME_SCALE=0.0001` (1 h → 0.4 s, 1 day → 9 s, 3 days → 26 s).
5. `pnpm dev`, sign in as `accountant@maple.test` and run billing for a month (or let the scheduler do it).

On `/monitor` you see `invoice.charge` jobs, then webhook events arriving, and invoices become `paid`. Carter's
charges fail and retry with growing delays, then the invoice goes `past_due`. Resend an event with
`stripe events resend evt_…`: it shows as a duplicate (×2) and the ledger does not change.

### Without a Stripe account: the built-in fake

Set `STRIPE_FAKE=true` (and any `STRIPE_WEBHOOK_SECRET`, e.g. `whsec_local_fake`) and leave `STRIPE_SECRET_KEY`
empty. The worker then talks to a fake Stripe built into
[packages/payments/src/fake-stripe.ts](packages/payments/src/fake-stripe.ts): the real SDK, with a fake network layer.

- `pm_card_chargeCustomerFail` is declined, any other card succeeds.
- PaymentIntent ids come from the idempotency key, so a retry gets the same PaymentIntent, as with Stripe.
- After each charge it POSTs a signed `payment_intent.*` event to `FAKE_STRIPE_WEBHOOK_URL` (default
  `http://localhost:3000/api/webhooks/stripe`), retrying if the web app is down. Everything from the webhook route on
  is the production path.

Give families cards with `pnpm stripe:seed --fake` (same cards as above, no network). A real key always wins over
the fake. CI and the e2e tests use the fake.

## System Monitor and Chaos panel

`/monitor` (staff) is the demo screen. One Supabase Realtime channel (RLS: own school only) carries `jobs`,
`worker_heartbeats`, `webhook_events`, `journal_entries`, `invoices`, `ops_actions` and `chaos_flags`. Exact numbers
come from `GET /api/monitor/state`, computed in SQL ([packages/db/src/monitor.ts](packages/db/src/monitor.ts)). The
page refetches it when Realtime joins, at most once a second after events, and every 10 s.

| Panel | Shows |
|---|---|
| Workers | heartbeat cards: online / not responding / stopped, jobs processed, uptime |
| Ledger health | sum of all journal lines (must be $0.00), imbalanced entries (must be 0), accounts receivable, card payments collected today |
| Stripe webhooks | processed (+ ignored), waiting, duplicates (redeliveries), failed |
| Job queue | counts by status |
| Event timeline | jobs, webhooks, ledger entries, invoices and ⚡ chaos/ops actions, newest first, filterable |
| Throughput | jobs finished per minute over the last 10 minutes (succeeded vs failed/dead) |
| Scheduled retries | queued retries, card (dunning) retries, held webhooks and jobs of a dead worker, with live countdowns |
| Dead letters | dead and failed jobs with a **Retry** button (re-queued with fresh attempts; logged and audited) |

### Chaos panel

For admins, when **both** the web app and the worker run with `CHAOS_ENABLED=true` (on for the public demo; never on a deployment with real data). Every
action writes an `ops_actions` row (audited, ⚡ on the timeline). Flags live in `chaos_flags`, per school, and switch
themselves off after 15 minutes.

| Action | What happens |
|---|---|
| Decline card / Restore card | a `chaos.set_card` job gives the family the always-declining test card (or Visa back). Charges fail, retry, then the invoice goes `past_due`. |
| Send duplicate webhook | re-signs the latest processed event and delivers it again through the real inbox: duplicates +1, nothing applied twice |
| Delay webhooks N s | the worker holds `stripe.event.process` until N s after each event arrived, without using up an attempt |
| Kill next charge | one-shot: the next `invoice.charge` exits the worker process inside its payment transaction, before commit. Nothing is written. The lease expires, the restarted worker reclaims the job, and Stripe's idempotency key returns the same PaymentIntent, so the card is charged once. |
| Email provider outage | the fake email provider answers "503, retry after 15 s": emails wait in the Outbox, then all go out once the outage ends |

Run the worker under the restart loop so a kill is recoverable, like Fly.io's restart policy:

```bash
pnpm worker:supervised     # restarts the worker after any non-zero exit
```

Walkthrough with talking points: [docs/demo-script.md](docs/demo-script.md).

## Staff tools and parent portal

Sign in and you land on the right place for your role: staff on **Families**, parents on **My account** (`/portal`).

**Staff (admin, accountant)**

- `/families`: search by family name, billing email or student name, filter by status, balance > 0 or past due, sort
  by name, balance or date added. Pages use keyset (cursor) pagination on (sort key, id), so pages never overlap or
  skip rows, even when many families share a balance. Select families and **Send reminder** to queue one
  `notify.reminder` job per family per day; it emails families that owe money.
- `/families/{id}`: guardians, students and enrollments, discounts, invoices with their lines, payments, the
  **ledger statement** with a running balance, and the audit history.
  - Actions: manual adjustment (credit, write-off or extra charge, reason required), apply or remove a discount, and
    retry a charge now.
  - Admin-only actions: add a student, change fee plan.
- `/settings/fee-plans`, `/settings/discounts`: admins create, edit and deactivate. Plans and discounts are never
  deleted, because invoices refer to them. Accountants get a read-only view.

**Parents** (`/portal`): balance due, open invoices, payment history and students.

- **Pay now** charges a past-due invoice, or moves a scheduled retry to now.
- **Update card**: with a real Stripe test account this is a SetupIntent with the Stripe Payment Element (set
  `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`). In fake mode it is a sandbox form that accepts `4242 4242 4242 4242` (and
  `4000 0000 0000 0341` to simulate declines).

Every action goes through a route handler with zod validation and a role and scope check, writes its audit row, and
shows up on `/monitor` as jobs, webhooks and ledger entries. The API table is in [docs/roles.md](docs/roles.md).

## PDF documents and notifications

**Documents.** Billing enqueues a `document.invoice_pdf` job per invoice, in the same transaction as the invoice. The
worker renders the PDF with `pdf-lib`, uploads it to the private Supabase Storage bucket `documents` and records it in
`documents`. **Generate statement** (family page and portal) enqueues `document.statement_pdf` for a month. The
statement math (opening balance, movements, totals per kind, closing balance) is `buildStatement` in `packages/core`.
The job key includes how many ledger lines the month has, so asking again with nothing new reuses the same job. New
activity writes the next version (`…/statements/2026-09-v2.pdf`), and older versions stay in Storage.

```
documents/{school_id}/{family_id}/invoices/{period}-{invoice_id}.pdf
documents/{school_id}/{family_id}/statements/{period}-v{n}.pdf
```

The bucket has no Storage policies, so browsers cannot read it. Download links point at
`GET /api/documents/{id}/download`. That route checks that the caller is staff of the document's school or a parent of
its family (anyone else gets 404), then redirects to a signed URL that expires after 60 seconds.

**Notifications.** Each money event queues its messages in the same transaction (transactional outbox):

| Event | Template | Channels |
|---|---|---|
| Billing run | `invoice_issued` | email |
| Payment succeeded | `payment_succeeded` | email |
| Payment failed, retry left | `payment_failed` (with the retry time in the school's time zone) | email + SMS |
| All retries failed | `past_due` (from the `notify.past_due` job) | email + SMS |
| Staff "Send reminder" | `balance_reminder` (only if the family owes money) | email |

`queueNotification` stores the rendered message in `notifications` under a unique key
(`notify:{template}:{event}:{channel}`) and enqueues `notify.send` only when it inserted the row. A duplicate webhook or
a billing re-run therefore sends nothing twice. Email goes to the family's billing email. SMS goes to the primary
guardian's phone and is skipped if there is none. Templates live in `packages/core/src/notifications.ts`; an SMS must
fit in 160 characters.

**Providers.** By default the fake email and SMS providers "deliver" into the `mailbox` table, one row per
notification, so a retried send never delivers twice. **Monitor → Mailbox** (`/monitor/mailbox`) lists what was
delivered and an **Outbox** of messages still pending, retrying or failed, live over Realtime. `EMAIL_PROVIDER=resend`
sends real email instead.

**Email provider outage** (Chaos panel). While the outage is on, a worker with `CHAOS_ENABLED=true` gets a
503-style `Retry-After: 15 s` from the fake email provider. The send is retried no sooner than that delay, even at a
tiny `DEMO_TIME_SCALE`, because it is the provider's real-time instruction. A send gets 30 attempts (about 7.5 minutes);
after that the job lands in Dead letters, where **Retry** sends it. When the outage ends, the outbox empties into the
mailbox.

Background work runs at a lower queue priority (`priority` 200 instead of 100). After a billing run, charges,
webhooks and statements someone just asked for go first. The Monitor's job list has a **Type** filter.

## Seed data and test users

`supabase db reset` loads [supabase/seed.sql](supabase/seed.sql), which calls `private.seed_demo()` (migration
`0012_demo.sql`): two schools, each with an admin, an accountant,
9 families (14 students, some siblings), 3 fee plans, a 10% sibling discount and a 25% scholarship. Ids are
deterministic, so they are the same after every reset.

All seeded users share the password **`Password123!`** (local and demo only).

| School | Admin | Accountant | Parents (one per family) |
|---|---|---|---|
| Maple Grove Academy | `admin@maple.test` | `accountant@maple.test` | `parent1@maple.test` … `parent9@maple.test` |
| Riverside Montessori | `admin@riverside.test` | `accountant@riverside.test` | `parent1@riverside.test` … `parent9@riverside.test` |

`parentN` is the primary guardian of the school's N-th family (e.g. `parent3@maple.test` → Carter family, 3 children).

### Query as a specific user in Studio

Studio's SQL editor (http://localhost:54323) runs as the superuser, which bypasses RLS. To see what a user sees,
impersonate them inside a transaction:

```sql
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', id, 'role', 'authenticated')::text, true)
from auth.users where email = 'parent3@maple.test';
set local role authenticated;

select name, status from public.families;   -- only "Carter family"
select first_name, grade from public.students; -- only the Carter children
rollback;
```

## CI

GitHub Actions runs two jobs on every push to `main` and every pull request:

1. **checks** — lint, format check, typecheck, unit tests.
2. **db** — starts Supabase in the runner, then runs the integration tests, pgTAP and the Playwright e2e tests.
3. **smoke** ([.github/workflows/smoke.yml](.github/workflows/smoke.yml)) — after each successful Vercel production
   deployment, or by hand with `gh workflow run smoke.yml -f base_url=https://…`.

## Public demo mode

`DEMO_MODE=true` turns a deployment into the public demo:

- **Web:** `/demo` ("Try the demo", also linked from the home and login pages) signs visitors in with one click as
  Maple's accountant (lands on Families), admin (Monitor and Chaos panel) or the Anderson family's parent (portal).
  Without `DEMO_MODE` the page is a 404.
- **Worker:** the scheduler enqueues `demo.reset` once a day from 03:00 UTC (key `demo.reset:{day}`). The job calls
  `private.demo_reset()`, which truncates every tenant table (the ledger included: the only place it is ever wiped)
  and runs `private.seed_demo()`, all in one transaction. It then gives the families their test cards again and deletes
  the old PDFs from Storage. The seed upserts schools and users, so names, billing days and passwords come back even
  if a visitor changed them. A pgTAP test fails if a new table is missing from the reset.

`GET /api/health` is public: `{"status":"ok","db":"ok","worker":{"lastSeenAt":…,"ageMs":…},"commit":…}`, or 503 when
the database is unreachable. It names no workers or hosts. Uptime checks and the smoke tests use it.

## Deployment

Supabase (database, Auth, Storage, Realtime), Vercel (`apps/web`), Fly.io (`apps/worker`:
[Dockerfile](apps/worker/Dockerfile) and [fly.toml](apps/worker/fly.toml): one 256 MB machine, no HTTP service,
restart policy `always`) and a Stripe test-mode webhook. Step-by-step commands and dashboard settings:
[docs/deploy.md](docs/deploy.md).

The worker image is a single bundled file on `node:22-slim` (no `node_modules`). To build it locally:

```bash
docker build -f apps/worker/Dockerfile -t tbs-worker .
```
