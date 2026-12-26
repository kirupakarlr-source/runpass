# Local deployment (organiser's Mac) — from scratch

Local mode is the event-day fallback and the development setup: one Mac runs the API, the
frontend, the phone link and the printer agent. No cloud accounts or secrets are needed.
For the hosted deployment see [deployment-vercel.md](deployment-vercel.md).

## 1. Prerequisites

- macOS, Windows or Linux. (`npm start` / `npm run dev` work on all three; the double-click launcher in `mac/` and
  automatic label printing through CUPS are macOS-specific.)
- Node.js (current LTS or newer; developed on Node 24) and npm.
- Optional for printing: a printer reachable from the Mac (see the printing journey).

## 2. Get the code and install

```bash
git clone <the RunPass repo> runpass
cd runpass
npm install
```

## 3. Configure environment (local)

```bash
cp .env.example .env
```

Edit `.env` (names only here — set real values locally, never commit `.env`):

| Variable | Purpose | Notes |
|---|---|---|
| `JWT_SECRET` | Signs staff/runner sessions | Set a long random string before any real event |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` (aliases `ADMIN_USER`, `ADMIN_PASS`, `ADMIN_PWD`) | First-run admin bootstrap | The account is created on first boot if missing; never overwrites an existing password |
| `PUBLIC_BASE_URL` | Base URL used in generated links/QR posters | Optional locally; defaults to the local address |

Everything else has defaults suitable for local use (see `TECH_SPECS.md` §12 for the full list).

## 4. Data on this Mac (no database server needed)

Local mode uses **files under `data/`** (gitignored — back them up, see skills/backup-restore.md):

| File/dir | What it is |
|---|---|
| `data/db.json` | The whole application state (document model — see architecture.md) |
| `data/db.json.journal.*` | Fast append-only journal; replayed on startup, folded into `db.json` by background saves |
| `data/templates/` | Uploaded print-template (bib/certificate) design images; `cert-*`: logos and signatures on the certificate |
| `data/agent.key` | Print-agent key (created once) |
| `data/share.json`, `data/share-config.json` | Share-link state/secret — never expose the config file |

Seeding a demo database (destructive — it wipes `data/db.json`):

```bash
npm run seed   # sample accounts + participants for trying the flows by hand
```

Seeded account passwords are development defaults defined in `server/seed.ts`; replace or
disable seeded accounts before a real event (see `docs/memory.md`).

## 5. Run it

Development (hot reload, four processes via `concurrently`):

```bash
npm run dev
```

| Process | Port | Notes |
|---|---|---|
| API (`tsx watch server/index.ts`) | 4000 | `http://localhost:4000` |
| Web (Vite) | 5173 | Open this in the browser; proxies `/api` to the API |
| Phone link (HTTPS, same Wi-Fi) | 5443 | Printed at startup — phones must accept the self-signed cert once |
| Print agent | — | Connects to the API; configure printers in Admin → Printer |

URLs: registration `/register`, runner login `/login`, then `/me`; volunteer `/volunteer/login`;
admin `/admin`.

Production-style local run (built frontend served by the API process):

```bash
npm run build
npm run start:api   # API on :4000 serving dist/ + /api
```

## 6. Event-day supervisor (recommended for the marathon)

`scripts/app.mjs` (also wrapped by the macOS app in `mac/`) supervises the API, phone link and
printer agent, restarts crashed children, and serves the built frontend:

```bash
npm run build
node scripts/app.mjs        # or launch the bundled mac app
```

- Stop the whole supervisor before hand-editing `data/db.json`.
- Logs land in `data/app.log` (and per-process logs under `data/`).
- The built app icon/launcher hard-codes the checkout path — fix the path in
  `mac/Kannula Kadhal Camera.applescript` if the folder moved, then rebuild with
  `osacompile` (commands in README.md).

## 7. Updating

```bash
git pull
npm install
npm run build
# restart the supervisor/dev server
```

Schema changes are forward-compatible in place (missing fields are default-filled at load);
still take a `data/` backup first — see skills/backup-restore.md.

## 8. Tests (isolated, never touch real data)

```bash
npx playwright install chromium   # first time only
npm test                          # uses data/e2e.json on ports 4100/5180
```

## Troubleshooting

See [skills/troubleshooting.md](skills/troubleshooting.md) and TECH_SPECS.md §14.
