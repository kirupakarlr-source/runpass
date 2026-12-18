# RunPass — Technical Specifications

> **Living document.** Architecture, storage, networking, and deployment facts for the whole project.
> **Update rule:** every change that touches routes, storage, env vars, external services, deployment,
> or data flow must update this file in the same commit (see `AGENTS.md`).
> Last updated: 18 Dec 2026.

---

## 1. What RunPass is

An event-day registration and runner-tracking app (built for the SWADESHI RUN, Salem):

- Public registration form → runner gets a QR code + username + 5-digit password
- Runner personal page (`/me`): Race Pass QR code, bib number after check-in, certificate after check-out
- Volunteers scan QR codes (camera, multi-read, or bulk list) at scan points; results are live
- Admin console: registrations, reg-form builder, messages, ads, scratch cards, vendors/volunteers,
  scan points, share link, printing (bib labels + certificates), census, CSV/Sheet backup
- Scratch cards on the runner page with product images and Cash-on-Delivery orders to linked vendors

It is a **single-node, local-first** system: a React frontend served by a Node/Express backend on one
machine (typically the organiser’s Mac), with the database as JSON files on that machine’s disk.

## 2. Why registration 404s on Vercel (exact diagnosis)

`https://swadeshisalemrunpass.vercel.app/register` loads the frontend, but submitting the form fails
with **404 NOT_FOUND** from Vercel. Verified 13 Dec 2026:

| Request | localhost:4000 | swadeshisalemrunpass.vercel.app |
|---|---|---|
| `GET /api/event` | 200 JSON (form config) | **404 NOT_FOUND** |
| `POST /api/register` | 201/409 JSON | **404 NOT_FOUND** |

**Cause:** the Vercel deployment is **frontend-only** (static Vite `dist/`). The frontend
(`src/data/MockDataService.ts`) calls relative `/api/*` URLs on whatever origin serves it. On Vercel
there is no backend at that origin — no serverless functions, no Express — so Vercel itself returns
404 before any application code or database is involved. It is **not** a database error; the request
never reaches a database.

`vercel.json` rewrites page routes to `index.html` (so `/register` loads on refresh) and deliberately
excludes `/api/*` from the rewrite.

**To make a hosted deployment fully work**, the backend must run somewhere persistent and the
frontend must reach it, e.g.:

1. Keep the Mac + Cloudflare tunnel model (see §7) — this is the supported event-day setup, or
2. Deploy `server/` to a Node host with persistent disk (VPS / Render / Railway / Fly), set env
   secrets, and point the frontend at it (today’s frontend uses same-origin `/api`, so either serve
   `dist/` from the backend as localhost does, or add a proxy/rewrite from the Vercel domain to the
   backend origin), or
3. Migrate storage off the local JSON file before using serverless functions (serverless filesystems
   are ephemeral — `data/db.json` would be lost).

## 3. Architecture at a glance

```
                         ┌─────────────────────────────────────────────────────────────┐
  Phones / browsers ───▶ │  Public ingress                                           │
                         │  • LAN Wi-Fi:  https://<mac-ip>:5443  (Vite, LAN mode)      │
                         │  • Internet:   https://<tunnel>      (Cloudflare Tunnel)   │
                         │  • This Mac:   http://localhost:4000 (Express + dist/)     │
                         └──────────────┬──────────────────────────────────────────────┘
                                        │  /api/*  (same-origin, cookies)
                         ┌──────────────▼──────────────────────────────────────────────┐
                         │  RunPass supervisor  scripts/app.mjs                        │
                         │  ├─ api:     tsx server/index.ts      :4000  (auto-restart) │
                         │  ├─ phone:   vite LAN (HTTPS)         :5443                 │
                         │  ├─ printer: print-agent/agent.mjs    (polls for jobs)      │
                                                  └──────────────┬──────────────────────────────────────────────┘
                                        │
              ┌─────────────────────────┼──────────────────────────┐
              ▼                         ▼                          ▼
     Express API (server/)     JSON database (data/)      External services
     REST + SSE streams        db.json + journal files    Cloudflare Tunnel
     JWT cookie auth           templates/, keys, logs     Google Sheet webhook
                                                      Web Push · Translators · CUPS printers

  Vercel (swadeshisalemrunpass.vercel.app): static frontend only (dist/) — no API, no DB.
```

### Run modes

| Mode | Command | What runs |
|---|---|---|
| Installed app (event day) | `/Applications/Kannula Kadhal Camera.app` (AppleScript applet; bundle/display name “Kannula Kadhal Camera”, id `com.kannulakadhalcamera.launcher`) or `./runpass` | Builds `dist/`, then `scripts/app.mjs` supervises API `:4000` (serves API **and** built frontend), phone Vite HTTPS `:5443`, printer agent, Auto-restarts crashed children. The launcher only rebrands the RunPass service in `runpass/` — that directory keeps its name. |
| Dev | `npm run dev` | API `:4000` (`tsx watch`), Vite `:5173` (proxies `/api` → `:4000`), phone link, printer agent (concurrently). |
| Tests | `npx playwright test` | Isolated DB (`data/e2e.json`) on API `:4100` + Vite `:5180`; fake cloudflared; auto-translate pointed at a local fake endpoint. |

The AppleScript launcher source is `mac/Kannula Kadhal Camera.applescript` (bundle
`mac/Kannula Kadhal Camera.app`, icon `mac/KannulaKadhalCamera.icns` from `mac/make-icon.mjs`);
it hard-codes the install directory (`/Users/kirupakar/Desktop/QR/runpass`) and runs
`node scripts/app.mjs`.

## 4. Repository layout

```
runpass/                     ← GitHub repo root (kirupakarlr-source/runpass)
├── src/                     React 19 + Vite + Tailwind 4 frontend
│   ├── pages/               Register, RunnerLogin/Forgot/Home, Pass, Volunteer*, Vendor*,
│   │                        Admin* (console tabs), Poster
│   ├── components/          Scanner (zxing-wasm), AdvertisementBar, ScratchCardView,
│   │                        LoginForm, ui.tsx (design system), runner.tsx (shell/credentials)
│   ├── data/                DataService interface; MockDataService = real Express API client;
│   │                        FirebaseDataService = stub (not connected)
│   ├── i18n.tsx / i18nRuntime.ts   Language picker + dictionary translator
│   ├── theme.tsx            System Light/Dark only (no in-app toggle)
│   └── index.css            Liquid-glass design tokens/components, dark remap layer
├── server/                  Express 5 API (TypeScript, run with tsx)
│   ├── index.ts             App wiring, public/auth/scan routes, admin router, static dist
│   ├── runner.ts            Runner auth + /me, bib/QR/certificate images, push, SSE
│   ├── vendor.ts            Vendor orders (wa.me reply text)
│   ├── logic.ts             Validation, registration, scan, scratch, messages, backfill
│   ├── db.ts                JSON file DB + journal (see §7)
│   ├── auth.ts              Staff JWT cookie sessions
│   ├── share.ts             Cloudflare Tunnel management (see §8)
│   ├── translate.ts         Auto-translation (MyMemory → Google fallback)
│   ├── print.ts / printLayout.ts / pictureCache.ts   Print jobs, label/certificate rendering
│   ├── runnerImages.ts / barcodeImage.ts             Bib/certificate/QR pictures
│   ├── hashPool.ts / webpush.ts / sheetBackup.ts     Password hashing (worker threads), Web Push, Sheet webhook
│   └── fonts/               Noto Sans subset TTFs (bib/certificate rendering, SIL OFL)
├── shared/                  Code shared by frontend+backend: types.ts, messages.ts, print.ts
├── public/                  PWA manifests, icons, sw.js, i18n dictionaries (ta.json, hi.json)
├── print-agent/             Standalone agent (can run on the printer PC): polls server, prints via CUPS/USB
├── scripts/                 app.mjs (supervisor), phone.mjs (LAN HTTPS Vite)
├── mac/                     Kannula Kadhal Camera.app launcher source (Kannula Kadhal Camera.applescript) + icon tooling
├── tests/                   Playwright e2e (own DB/ports; see playwright.config.ts)
├── vercel.json              Static-host SPA rewrite (frontend-only; /api excluded)
└── data/                    RUNTIME DATA — gitignored, never commit (see §7)
```

## 5. Frontend

- **Stack:** React 19, Vite 8, Tailwind CSS 4, TypeScript. Entry `src/main.tsx` → `src/App.tsx` routes.
- **Backend calls:** all data goes through `src/data/index.ts`. Default (`VITE_BACKEND=mock`) is
  `MockDataService`, which calls **same-origin relative `/api/...`** with cookies
  (`credentials: 'include'`) and sends the chosen UI language as `x-runpass-lang` on every request.
  Safe methods (GET/PUT/DELETE) auto-retry dropped connections/server restarts; POSTs are never
  auto-retried. `FirebaseDataService` is an unconnected stub.
- **Live updates:** runner page subscribes to SSE (`/api/runner/stream`); admin lists poll/subscribe.
- **Languages:** 🌐 picker on every user-facing page; English/Tamil/Hindi. UI strings are translated
  client-side from `public/i18n/<code>.json`; backend-generated messages are rendered server-side in
  the chosen language and re-fetched on switch (see §9).
- **Theme:** follows the phone OS Light/Dark automatically (pre-paint boot script + CSS variables);
  there is intentionally no in-app theme toggle. Poster/print output is forced light.
- **QR codes:** every runner code is generated and printed as a **QR code** encoding the same
  `RUN-…` code string as before (DB field/API/`{barcode}` placeholder names are retained for
  compatibility; manual typing and bulk-paste of the code string still work).
- **Scanner:** official `zxing-wasm` (zxing-cpp) in a Web Worker — QRCode primary (legacy Code128
  passes still read during the changeover), multi-read per
  frame, works on iOS Safari (canvas-pixel fallback for its `createImageBitmap` bug). Results go to
  `POST /api/scan/:point` or batched `POST /api/scan/batch` (cap 100,000, sequential order).
  Camera access requires a secure context: localhost, the LAN HTTPS phone link, or the tunnel.
- **PWA:** separate manifests for runner pages (installable, needed for iOS push) and staff pages;
  service worker in `public/sw.js` handles Web Push display.

## 6. Backend API

Express 5 on Node (run via `tsx`, no compile step for the server). `server/index.ts` wires:

- **Public:** `POST /api/register`, `GET /api/event` (form config), `GET /api/pass/:barcode`,
  `GET /api/ads` + binary ad images, scratch-card images (`/api/scratch/.../image`).
- **Staff auth:** `POST /api/auth/login|logout`, `GET /api/auth/me`,
  `POST /api/auth/password`. Staff (admin/volunteer/vendor) sessions are JWTs in the httpOnly
  `runpass_session` cookie (12 h, `JWT_SECRET` env). `requireRole(...)` guards routes.
- **Scanning (volunteer):** `POST /api/scan/:point`, `POST /api/scan/batch`, `GET /api/scan-points`.
  Scans are never rate-limited; everything else is (`RATE_LIMIT_FORM`, login limits).
- **Runner:** `POST /api/runner/login|logout|forgot`, `GET /api/runner/me` (QR/bib/certificate
  state, notifications re-rendered in the viewer’s language, scratch assignment, ad slot),
  bib/QR/certificate picture endpoints (`/api/runner/qr.png`, legacy alias `/api/runner/barcode.png`), scratch reveal + product orders, push subscribe,
  SSE stream for live updates. Runner login uses its own JWT cookie + per-runner `sessionVersion`.
- **Vendor:** `GET /api/vendor/orders` — orders for their linked items, oldest first, with a
  server-rendered WhatsApp reply text (`wa.me` link; no WhatsApp API sending).
- **Admin (`/api/admin/...`):** participants, duplicates, reg-form questions, runner-page settings,
  messages, ads, scratch cards, vendors, volunteers, scan points, share link, sheet backup,
  printing (mounted from `server/print.ts`), census data. Passwords are bcrypt-hashed in a worker
  thread pool (`hashPool.ts`); runner passwords are generated 5-digit and only the hash is stored.
- **Main file:** `data/db.json` (`DB_FILE` env), loaded fully into memory at startup.
  Schema (`Schema` in `db.ts`): `participants`, `users`, `duplicates`, `advertisements`, `messages`,
  `settings` (labels, barcode prefix/suffix, scan points, runner-page settings, message text size,
  sheet backup, scratch cards, reg-form questions, VAPID keys), `orders`, `transactions`
  (append-only scan log), `print` settings/templates/jobs/log, `journalSeq`.
- **Fast journal:** registrations/check-ins append one small JSON line to
  `data/db.json.journal.N` (~1 ms) instead of rewriting the file; the whole file is saved in the
  background (`writeSoon`, throttled by file size) in pieces with an atomic rename. On startup,
  journal entries newer than the file are replayed — crash/power-loss safe. SIGINT/SIGTERM flush first.
- **Images inside the DB:** ad posters, scratch-card images, and product photos are stored as base64
  data URLs in `db.json` and served as binary via the image endpoints (versioned by content hash,
  `ETag`/immutable caching). The DB file is therefore several MB with photos.
- **Files beside the DB (`data/`, all gitignored):** uploaded print label/certificate designs
  (`data/templates/`, `PRINT_TEMPLATE_DIR`), printer-agent key (`data/agent.key`), share-link state
  (`data/share.json`) and its secret tunnel token (`data/share-config.json` — never sent to browsers),
  pid files, logs, and manual backups (`backup-*.json` copies made by tooling).
- **No SQL, Redis, or object storage.** The API process is the single writer; scale target is
  hundreds of thousands of in-memory participant records on one machine.
- **Backups:** CSV/Excel export + optional automatic Google Sheet copy of each registration
  (Apps Script webhook, `server/sheetBackup.ts`). Copying `data/` is a full backup.

## 8. Where Cloudflare is used

Cloudflare is **only the public tunnel** for the Admin → Share link feature (`server/share.ts`):

- A bundled `cloudflared` binary (`bin/cloudflared`, gitignored — must be placed there or set
  `CLOUDFLARED_BIN`) runs as its own process on the organiser’s Mac and forwards
  `https://<tunnel-host>` → `http://localhost:4000`.
- **Temporary mode (default):** free Quick Tunnel — random `*.trycloudflare.com` address, no account.
  A watchdog (`share.watch`, every 10 s) keeps it alive across restarts/network drops until the
  admin presses Stop.
- **Permanent mode:** the admin’s own Cloudflare tunnel token + hostname (e.g. `run.example.com`),
  stored only in `data/share-config.json`.
- Cloudflare does **not** host the app, database, or DNS in the default setup, and Vercel is a
  separate, frontend-only deployment (§2).

Same-Wi-Fi phone access does **not** use Cloudflare: `scripts/phone.mjs` runs Vite in LAN mode on
`:5443` with a self-signed HTTPS cert (camera access), proxying `/api` to `:4000`.

## 9. Messages, languages, and auto-translation

- Templates live in Admin → Messages, per language (`shared/messages.ts`): registration, check-in,
  check-out, duplicate, vendor reply. Placeholders (`{name}`, `{barcode}`, `{bib}`, …) are filled
  per runner; the values are snapshotted onto each notification at send time (`tpl`), so texts
  re-render in the viewer’s language with frozen values. Missing milestone messages are backfilled
  lazily on first `/me` visit.
- **Auto-translation:** a blank Tamil/Hindi variant is translated from English server-side —
  once, then stored back into the template. Provider chain: MyMemory (no key) → Google Translate
  unofficial endpoint (`server/translate.ts`), with placeholder/URL protection, chunking, timeouts,
  and a 60 s negative cache. `RUNPASS_AUTO_TRANSLATE=off` disables it; `RUNPASS_MT_BASE_URL` /
  `RUNPASS_MT_EMAIL` override the provider (tests use a local fake).
- Message text size (Admin → Messages) is stored in `settings.messagesTextSize` and applied to
  message bodies on `/me` and the registration success screen.
- Display placement: registration message below the QR code, check-in below the bib card,
  check-out below the certificate; duplicate messages appear in the Messages list. Live toast +
  Web Push remain (push body is plain text).

## 10. Printing

- Admin → Printer designs bib-label and certificate templates (uploaded backgrounds stored in
  `data/templates/`; name/field placement in DB print settings). Bib numbers are assigned in
  check-in order from the configured range.
- `print-agent/agent.mjs` (runs on this Mac via the supervisor, or standalone on a printer PC)
  long-polls the server with a shared key (`data/agent.key`), claims jobs, renders raster server-side,
  and prints via CUPS (`lp`), raw USB, or serial printers. The server is the source of truth for jobs.
- Label codes (entry label code, optional exit-label code, template QR field) are drawn as **QR codes**
  snapped to printer dots (`server/printLayout.ts`); settings keys still say “barcode” for compatibility
  with saved settings/templates.

## 11. External services summary

| Service | Used for | Required? |
|---|---|---|
| Cloudflare Tunnel (`cloudflared`) | Public share link (any-network access) | Only for Share link feature |
| Vercel | Static frontend hosting (`swadeshisalemrunpass.vercel.app`) | No — frontend only; cannot serve registrations alone |
| Google Apps Script webhook | Optional Sheet backup of registrations | Optional (Admin → Reg form) |
| MyMemory / Google Translate | Server-side message auto-translation | Optional (`RUNPASS_AUTO_TRANSLATE=off` disables) |
| Browser Web Push (VAPID in DB) | Phone notifications to runners | Optional per runner |
| CUPS / USB printers | Bib labels & certificates via print agent | Optional |

No WhatsApp API sending exists: the vendor “Respond” is a plain `wa.me` link with template text.

## 12. Configuration (env)

Loaded by `server/env.ts` from `.env` (real env vars win). Defaults shown.

| Variable | Default | Purpose |
|---|---|---|
| `API_PORT` | `4000` | Express API + built frontend |
| `WEB_PORT` | `5173` | Vite dev server |
| `PHONE_PORT` | `5443` | LAN HTTPS phone link |
| `DB_FILE` | `data/db.json` | Database file |
| `JWT_SECRET` | *(dev default — must set)* | Staff/runner session signing |
| `RATE_LIMIT_FORM` / login limits | `300`/min etc. | Abuse throttling (scans exempt) |
| `CLOUDFLARED_BIN` | `bin/cloudflared` | Tunnel binary path |
| `SHARE_STATE_FILE` | `data/share.json` | Share-link state |
| `PRINT_TEMPLATE_DIR`, `PRINT_AGENT_KEY_FILE`, `PRINT_LEASE_MS`, `PRINT_AGENT_STALE_MS` | `data/templates`, `data/agent.key`, … | Printing |
| `RUNPASS_AUTO_TRANSLATE` | on | `off` disables message auto-translation |
| `RUNPASS_MT_BASE_URL`, `RUNPASS_MT_EMAIL` | MyMemory default | Translation provider override |
| `VITE_BACKEND` | `mock` | `mock` = Express API; `firebase` = unconnected stub |
| `LAN=1` | off | Vite LAN/HTTPS mode (phone link) |

## 13. Security & repo hygiene

- Never commit: `.env`, `data/*` (DB, keys, share token, logs, templates), `node_modules/`, `dist/`,
  `bin/` (the cloudflared binary), `screenshots/`, `test-results/`. Enforced by `runpass/.gitignore`.
- Secrets live only in `.env` / `data/share-config.json` / `data/agent.key` on the event machine.
- GitHub repo `kirupakarlr-source/runpass` contains the `runpass/` folder contents at its root.
  The QR monorepo (`/Users/kirupakar/Desktop/QR`) keeps the same code under `runpass/`; sync by
  committing there and pushing the subtree (archive/clone method) — see `AGENTS.md`.

## 14. Known limitations

- Single-machine, single-writer file DB: horizontal scaling and serverless hosting require a
  storage migration first.
- Vercel deployment is a static frontend preview; registration and all `/api` calls need the
  Node backend (§2).
- Public internet access depends on the organiser’s Mac being awake, online, and running the app
  (or a permanently configured Cloudflare tunnel).
- The `cloudflared` binary is not in git; a fresh clone must place it in `bin/` (or set
  `CLOUDFLARED_BIN`) for Share link to work.


## 15. Keeping this document current

Any change to: routes/APIs, storage schema or files, env vars, external services, deployment,
auth, printing, i18n/message rendering, or process/port wiring **must** update this file in the
same commit. `AGENTS.md` (repo root) carries the standing instruction for humans and AI agents.
