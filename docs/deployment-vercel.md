# Hosted deployment (Vercel + Supabase + Blob) — from scratch

The hosted stack: **Vercel** serves the static frontend and runs the API as a serverless
function (`api/index.ts` → the same Express app as local mode); **Supabase Postgres** stores the
application state (single-row JSONB document — see architecture.md); **Vercel Blob (private)**
stores uploaded images. This guide builds it from zero. For quotas and whether the free tiers
suffice, see [capacity.md](capacity.md).

> Rule for these docs: settings are named, never valued. Real values live only in each
> platform's dashboard / the local `.env` (both gitignored).

## 1. Create the Supabase project (database)

1. Create a Supabase project (pick the region nearest the event; keep the database password safe).
2. In the project dashboard open **Connect** and copy the **Transaction pooler** connection
   string (host like `…pooler.supabase.com`, port `6543`, `pgbouncer=true`). Serverless
   functions must use the pooler — many short-lived connections would exhaust a direct
   connection limit.
3. No schema setup is required: the app creates its `runpass_state` table on first boot
   (`CREATE TABLE IF NOT EXISTS …`). The pooler URL is the only database input.
4. **Free-plan warning:** free projects pause after 1 week without activity. Unpause the
   project on the morning of the event (dashboard → project → restore). First request after
   unpause/create can take ~30–60s while compute starts.

## 2. Create the Vercel Blob store (images)

1. In the Vercel project (after step 3, or via Storage) create a **Blob** store.
2. Connect it to the project — this injects `BLOB_READ_WRITE_TOKEN` into the project's
   environment. Private stores are the default and are what RunPass expects: browsers receive
   short-lived presigned GET redirects, never raw private URLs.

## 3. Import the repo into Vercel

1. Push `runpass/` contents to the GitHub repo (root layout — see AGENTS.md sync rules).
2. Vercel → **Add New → Project** → import that repository. Framework: **Vite** (auto-detected);
   build command `npm run build`; output `dist`. `vercel.json` already carries the SPA/API
   rewrites and function settings (60s max duration, bundled fonts) — no dashboard overrides
   needed.
3. Root directory: the repo root (the repository *is* the app).

## 4. Environment variables (Vercel → Project → Settings → Environment Variables)

Set for **Production** (and Preview too, if you use preview deployments — note previews get
their **own** Supabase project/DB via the integration when connected that way, so preview data
never appears on Production).

| Variable | Where the value comes from | Required |
|---|---|---|
| `DATABASE_URL` | Supabase pooler string from step 1 | Yes — without it the API fails closed (500) instead of using an ephemeral file DB |
| `BLOB_READ_WRITE_TOKEN` | Injected when the Blob store is connected (step 2) | Yes for hosted images (ads/scratch/products/print designs) |
| `JWT_SECRET` | A long random string you generate | Recommended — if unset, the signing key is derived from the Postgres connection string (stable per deployment) |
| `ADMIN_USERNAME` + `ADMIN_PASSWORD` (aliases `ADMIN_USER`, `ADMIN_PASS`, `ADMIN_PWD`) | The first admin account to bootstrap | First boot only; safe to remove afterwards (never overwrites an existing password) |
| `PUBLIC_BASE_URL` | Your production domain, if you pin one | Optional — otherwise the deployment/request host is used for generated links |
| `POSTGRES_CHECK_TTL_MS` | See capacity.md | Optional tuning (default 4000; event-day recommendation 30000) |

The Supabase-first URL resolution (`server/postgresDb.ts`) picks the Supabase-hosted URL by
hostname even if stale legacy `DB_CONN_*` variables from a previous provider still exist.
Full variable list: `TECH_SPECS.md` §12 and `.env.vercel.example`.

## 5. Deploy and verify

1. Deploy (Vercel builds on push to `main`).
2. Open the deployment URL and run the smoke checklist:
   - Admin → Registration form: date, time, place and map link of the run; `/` shows them.
   - `/register` loads, event name/form render, posters appear below the form.
   - Register a throwaway runner → credentials shown → log in → `/me` shows the QR.
   - Admin → Volunteers → create an account (a hosted site starts without any desk accounts) → Volunteer login → scan
     the throwaway code (typed in) → green; scan again → amber.
   - Issue certificate at the certificate point → runner `/me` shows the certificate picture.
   - Admin login → dashboard totals move; open Printer → certificate preview renders the design.
   - Admin → Scratch cards: card + product previews load; Ads list thumbnails load.
3. First boot also runs the one-time legacy-image sweep (base64 inside the document → Blob);
   it is idempotent.

## 6. Day-to-day operations

- **Updates:** commit → push to `main` → Vercel auto-deploys. Rollback: Vercel dashboard →
  Deployments → promote the previous deployment.
- **Logs:** Vercel → Project → Logs (function logs). Startup lines identify the DB provider and
  the env var that won (`[postgres] provider=… source=…`), and errors append `[db: …]` context.
- **Accounts:** after the first admin exists, manage everyone in Admin → Volunteers / Vendors /
  Admin Reg. Portal sessions are per-portal cookies, so one browser can hold admin + volunteer +
  vendor sign-ins simultaneously (see architecture.md).
- **Backups:** free Supabase has no automatic backups — export before the event
  (skills/backup-restore.md).

## 7. Machine-contact details

- API entrypoint: `api/index.ts` (warm instance caches app + DB; `beginRequest()` refreshes the
  document version before each request).
- Image delivery: presigned redirects (10 min) with authenticated streaming fallback.
- SSE is disabled on hosted (serverless can't hold it); clients poll the ETag'd revision feed.
  See `TECH_SPECS.md` §2 for the full hosting model and `capacity.md` for quota maths.
