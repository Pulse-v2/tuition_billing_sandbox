# Tuition Billing Sandbox

A billing platform for private schools: families, students, fee plans, discounts, invoices, recurring card payments
(Stripe test mode) and a double-entry ledger. Its showcase is a live **System Monitor** and a **Chaos panel** that
breaks things on purpose so you can watch the system recover.

Status: **Phase 0** — tooling, tests and CI are wired; features arrive phase by phase (see [docs/PLAN.md](docs/PLAN.md)).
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
cp .env.example .env.local        # then paste the keys printed by `supabase start`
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

### Environment variables

See [.env.example](.env.example). `DATABASE_URL` defaults to the local Supabase database in tests.
`DEMO_TIME_SCALE` multiplies retry delays (`0.001` turns hours into seconds for demos).

## CI

GitHub Actions runs two jobs on every push to `main` and every pull request:

1. **checks** — lint, format check, typecheck, unit tests, Playwright e2e.
2. **db** — starts Supabase in the runner, then runs the integration tests and pgTAP.
