# Deploying the public demo

Three hosted pieces, all on free or near-free plans:

| Piece | Where | What runs |
|---|---|---|
| Database, Auth, Storage, Realtime | Supabase (Free) | Postgres with migrations `0001`–`0012`, the private `documents` bucket, Realtime publication |
| Web app | Vercel (Hobby) | `apps/web`: staff UI, parent portal, Monitor, REST routes, Stripe webhook, `/api/health`, `/demo` |
| Worker | Fly.io | `apps/worker`: one `shared-cpu-1x` 256 MB machine, no HTTP service, restart policy `always` |
| Payments | Stripe (test mode) | A webhook endpoint pointing at Vercel |

Everything below is done once, in this order. `<ref>`, `<password>`, `<region>`, `<app>` and `<vercel-url>` are
your values. Commands run from the repo root.

## 0. What you need

- Accounts: Supabase, Vercel, Fly.io (a card on file is required), Stripe (test mode is enough), GitHub.
- CLIs: `supabase` (2.113+), `fly` (flyctl), `gh` (optional), plus `pnpm` and Node 22 as for local development.
- Pick **one region** for everything: Supabase `us-east-1`, Vercel `iad1` (set in `apps/web/vercel.json`), Fly `iad`
  (set in `apps/worker/fly.toml`). If you choose another, change both files to match.

## 1. Supabase

1. Dashboard → **New project** in `us-east-1`. Save the database password.
2. Link the repo and push the migrations (this creates every table, RLS policy, the private `documents` bucket and
   the Realtime publication):

   ```bash
   supabase login
   supabase link --project-ref <ref>
   supabase db push
   ```

3. Seed the demo data (the same code the worker runs every night). Use the **session pooler** URL from
   Project → Connect (port 5432):

   ```bash
   # PowerShell: $env:DATABASE_URL="…"; $env:STRIPE_SECRET_KEY="sk_test_…"; pnpm demo:reset --yes
   DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require" \
   STRIPE_SECRET_KEY="sk_test_…" \
   pnpm demo:reset --yes
   ```

   With `STRIPE_SECRET_KEY` every family gets a real test-mode customer and card (Carter and Jensen get the
   always-declining card). Without a Stripe account, use `--fake` instead and see "Without a Stripe account" below.

4. Dashboard settings (by hand):
   - **Authentication → Sign In / Providers → Email:** turn **off** "Allow new users to sign up". Demo users come
     from the seed; nobody else needs an account.
   - **Authentication → URL Configuration:** Site URL = `https://<vercel-url>`.
   - **Storage:** check that the `documents` bucket exists and is **not** public.
   - **Database → Publications → supabase_realtime:** check that `jobs`, `worker_heartbeats`, `webhook_events`, `mailbox`,
     `notifications` and `documents` are listed.
5. Copy for the next steps (Project Settings → API Keys): the **anon** (or publishable) key and the
   **service_role** (or `sb_secret_…`) key.

## 2. Vercel (web)

1. **Add New → Project →** import the GitHub repo.
   - Root Directory: `apps/web`. Framework: Next.js (detected). Install and build commands: leave the defaults
     (pnpm is detected from the root lockfile; workspace packages outside `apps/web` are included).
2. **Environment variables** (Production), then **Deploy**:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | Transaction pooler, port **6543**: `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres?sslmode=require` |
   | `NEXT_PUBLIC_SUPABASE_URL` | `https://<ref>.supabase.co` |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon / publishable key |
   | `SUPABASE_URL` | `https://<ref>.supabase.co` |
   | `SUPABASE_SERVICE_ROLE_KEY` | service_role / `sb_secret_…` key (server only) |
   | `STRIPE_SECRET_KEY` | `sk_test_…` |
   | `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_test_…` |
   | `STRIPE_WEBHOOK_SECRET` | from step 4 (set a placeholder first, then redeploy) |
   | `DEMO_MODE` | `true` |
   | `CHAOS_ENABLED` | `true` |
   | `ENABLE_EXPERIMENTAL_COREPACK` | `1` (use the exact pnpm version from `package.json`) |

3. Check: `curl https://<vercel-url>/api/health` gives `{"status":"ok","db":"ok",…}`. `worker` stays `null` until
   step 3.

## 3. Fly.io (worker)

1. Edit `apps/worker/fly.toml`: set `app = "<app>"` (globally unique).
2. Create the app without deploying, then set the secrets:

   ```bash
   fly auth login
   fly launch --no-deploy --copy-config --config apps/worker/fly.toml --name <app> --region iad
   fly secrets set -a <app> \
     DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require" \
     SUPABASE_URL="https://<ref>.supabase.co" \
     SUPABASE_SERVICE_ROLE_KEY="<service_role or sb_secret key>" \
     STRIPE_SECRET_KEY="sk_test_…"
   ```

   The worker holds connections open, so it uses the **session** pooler (port 5432), not the transaction pooler.
3. Deploy from the repo root (the image bundles the workspace packages, so the build context is the whole repo):

   ```bash
   fly deploy . --config apps/worker/fly.toml --dockerfile apps/worker/Dockerfile --ha=false
   ```

   `--ha=false` keeps it to **one** machine. There is no `[http_service]`, so Fly allocates no public IP.
4. Check:

   ```bash
   fly status -a <app>          # one machine, state "started"
   fly logs -a <app>            # "worker started" with stripe: "stripe", demo: true, storage: true
   fly machine status -a <app>  # memory: about 50–60 MB in use during a billing run (limit 256 MB)
   ```

   `/api/health` now shows `worker.ageMs` under 5000. If a billing run ever pushes memory near the limit, scale with
   `fly scale memory 512 -a <app>` (still within Fly's free allowance for one machine).

## 4. Stripe (test mode)

1. Dashboard (test mode) → **Developers → Webhooks → Add endpoint**:
   - URL: `https://<vercel-url>/api/webhooks/stripe`
   - Events: `payment_intent.succeeded`, `payment_intent.payment_failed`
2. Reveal the endpoint's signing secret (`whsec_…`), set it as `STRIPE_WEBHOOK_SECRET` in Vercel and **Redeploy**.
3. Test: on the endpoint page, **Send test webhook** → `payment_intent.succeeded`. It should be answered 200. It
   appears on the Monitor's "Latest Stripe events" and is ignored by the processor (it matches no invoice).

## 5. GitHub: smoke tests after each deploy

- Install the Vercel GitHub integration (it comes with importing the repo). Vercel then reports deployment statuses
  to GitHub, and `.github/workflows/smoke.yml` runs `pnpm test:smoke` against every successful **Production**
  deployment.
- Run it by hand at any time:

  ```bash
  gh workflow run smoke.yml -f base_url=https://<vercel-url>
  # or locally:
  SMOKE_BASE_URL=https://<vercel-url> pnpm test:smoke
  ```

The smoke tests check that `/api/health` is ok, that the worker heartbeat is under 30 s old, that the demo
accountant can sign in, and that `/monitor` loads.

## Day 2

| Task | How |
|---|---|
| Reset the demo now | `DATABASE_URL=<session pooler> STRIPE_SECRET_KEY=sk_test_… pnpm demo:reset --yes` (it happens anyway every night at 03:00 UTC) |
| New migration | `supabase db push`, then redeploy web and worker |
| Worker logs | `fly logs -a <app>` |
| Restart the worker | `fly machine restart -a <app>` |
| Turn the demo off | Vercel: `DEMO_MODE=false`; Fly: `fly secrets set DEMO_MODE=false` (or edit `[env]` and redeploy) |
| Usage | Supabase → Usage (database under 500 MB), Vercel → Usage, Fly → Billing (one 256 MB machine ≈ $2/month) |

## Without a Stripe account

Use the built-in fake on the worker instead of `STRIPE_SECRET_KEY`. It simulates charges and POSTs signed webhooks to
the web app:

```bash
fly secrets set -a <app> STRIPE_FAKE=true STRIPE_WEBHOOK_SECRET=whsec_any_long_random_value \
  FAKE_STRIPE_WEBHOOK_URL=https://<vercel-url>/api/webhooks/stripe
fly secrets unset -a <app> STRIPE_SECRET_KEY
```

On Vercel set the same `STRIPE_WEBHOOK_SECRET`, `STRIPE_FAKE=true`, and leave `STRIPE_SECRET_KEY` and the
publishable key empty (the portal then shows the sandbox card form). Seed with `pnpm demo:reset --yes --fake`.

## Security notes for a public demo

- The demo users' password (`Password123!`) is public by design. The nightly reset puts it back if a visitor changes
  it through the Auth API, and it restores every school setting and all data.
- `DEMO_MODE` and `CHAOS_ENABLED` must never be set on a deployment that holds real data: the reset wipes every
  tenant table, the ledger included. That is the only place the append-only ledger is ever truncated.
- The service role key lives only in Vercel and Fly secrets (server side). The browser gets the anon key, and RLS
  applies to everything it reads.
