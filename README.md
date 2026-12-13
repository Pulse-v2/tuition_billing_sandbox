# Tuition Billing Sandbox

A billing platform for private schools: families, students, fee plans, discounts, invoices, recurring card payments
(Stripe test mode) and a double-entry ledger. Its showcase is a live **System Monitor** and a **Chaos panel** that
breaks things on purpose so you can watch the system recover.

Status: **Phase 2** — ledger and invoicing on top of the data model, roles, RLS and audit log; features arrive phase
by phase (see
[docs/PLAN.md](docs/PLAN.md)). Who can see and change what: [docs/roles.md](docs/roles.md).
Project rules and architecture: [CLAUDE.md](CLAUDE.md).

## Repository layout

```
apps/web       Next.js (App Router, Tailwind) — staff UI, parent portal, Monitor, API routes
apps/worker    Node 22 worker — job queue consumer and scheduler
packages/core  pure domain logic (no I/O)
packages/db    Postgres client (postgres.js), transactions, queue and ledger helpers
supabase/      migrations, seed, pgTAP tests
```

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

### Everyday commands

| Command | What it does |
|---|---|
| `pnpm dev` | Web app on http://localhost:3000 and the worker (logs `worker started`) |
| `pnpm lint` / `pnpm typecheck` | ESLint / TypeScript across all workspaces |
| `pnpm test` | All Vitest tests: unit + integration (needs `supabase start`) |
| `pnpm test:unit` | Unit tests only (no database) |
| `pnpm test:integration` | DB integration tests against local Supabase |
| `pnpm test:db` | pgTAP tests in `supabase/tests` |
| `pnpm test:e2e` | Playwright tests (starts the web dev server itself) |
| `pnpm format` | Prettier |
| `pnpm db:types` | Regenerate `packages/db/src/types.ts` from the local database (run after changing migrations) |

### Environment variables

See [.env.example](.env.example). `DATABASE_URL` defaults to the local Supabase database in tests.
`DEMO_TIME_SCALE` multiplies retry delays (`0.001` turns hours into seconds for demos).

## Billing and the ledger

Sign in at http://localhost:3000/login as `accountant@maple.test` / `Password123!` and open **Billing**. Pick a month
and click **Run billing**: one invoice per active family, with sibling and scholarship discounts applied. Running the
same month again creates nothing (every family is "skipped"), even if several runs race.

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

## Seed data and test users

`supabase db reset` loads [supabase/seed.sql](supabase/seed.sql): two schools, each with an admin, an accountant,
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
