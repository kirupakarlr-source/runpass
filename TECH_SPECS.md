# RunPass — Technical Specifications

> **Living document.** Architecture, storage, networking, and deployment facts for the whole project.
> **Update rule:** every change that touches routes, storage, env vars, external services, deployment,
> or data flow must update this file in the same commit (see `AGENTS.md`).
> Last updated: 26 Dec 2026 (UI rebuilt for all ages – see §5.1; hosted merge keeps every scan; sign-up speed; desk-account and staff-login hardening; runs on Windows).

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

## 2. Hosted deployment (Vercel + Supabase + Blob) — and the old 404

**Why registration used to 404 on Vercel:** the deployment was frontend-only (static `dist/`).
The frontend calls same-origin `/api/*`; with no backend at that origin, Vercel returned
404 NOT_FOUND itself — no app code or database was ever reached. Fixed by serving the API as a
Vercel serverless function (`api/index.ts` → `server/index.ts` via `createApp`) backed by Supabase Postgres.

> **Provider history:** hosted storage ran on Neon until 18 Dec 2026, when its Free quota
> (100 CU-hours / 5 GB egress per project) suspended the compute (HTTP 402 on every query).
> The runtime now uses **Supabase Postgres** (`server/postgresDb.ts`, `pg` pooler); the one-time
> copy lives in `server/migrate-neon-to-supabase.ts` (source Neon → target Supabase, same
> `runpass_state` document, counts verified). `server/neonDb.ts` is retained only as that
> migration's source reader.

| Piece | Hosted (Vercel) | Local (Mac) |
|---|---|---|
| Frontend | Vercel static + SPA rewrite (`vercel.json`) | Express serves `dist/` on `:4000` (or Vite dev/proxy) |
| API | `api/index.ts` (Node serverless, 60 s) | `server/index.ts` listen on `:4000` |
| Database | **Supabase Postgres** (pooler URL, `pg` driver) | `data/db.json` + journal files |
| Images (ads, scratch, products, print designs) | **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`) | base64 in DB / `data/templates/` files |
| Public links | Deployment domain (`PUBLIC_BASE_URL` or the request host) | `PUBLIC_BASE_URL` or `localhost:<port>` |

**Backend selection:** Supabase-first by **hostname** (`*.supabase.com` / `*.pooler.supabase.*`
wins over any legacy Neon `DB_CONN_*` vars still present in env). `resolvePostgresUrl()` logs
`provider=… source=<ENV_KEY>` at startup; error responses append `[db: <provider> via <KEY>]`
so Vercel Logs identify the winning connection at a glance. Otherwise the local JSON store.
Both expose the same in-memory `Db` contract (`server/postgresDb.ts` vs `server/db.ts`).

**Supabase concurrency:** the whole schema is one version-checked JSON document (`runpass_state`).
Saves are compare-and-swap on `version`; on conflict the writer reloads, merges (every list record by
record and field by field against the common base, settings blocks three-way) and tries again – up to 20
times with short random pauses, because in a rush the same save can lose several times in a row. The Vercel
entrypoint calls `beginRequest()` before each request to refresh a stale warm instance.
**Deletions use tombstones** (`tombstones: {users, advertisements, participants, duplicates}`):
every remove records the id, and merges strip tombstoned ids from all lists — so a stale warm
instance can never resurrect a deleted vendor/volunteer/admin/ad/participant (regression-tested
in `tests/crud-live.spec.ts`). Removed-account rows also disappear optimistically in Admin.

**Env (Vercel → Settings → Environment Variables):** `DATABASE_URL`, `BLOB_READ_WRITE_TOKEN`,
`JWT_SECRET` required; `PUBLIC_BASE_URL` optional (see `.env.vercel.example`). Without
`DATABASE_URL` the serverless entrypoint fails closed (500) rather than silently using an
ephemeral file DB.

**Cloudflare was removed:** no `cloudflared`, no tunnels, no `share.ts` process management.
Admin → Share link now renders the stable domain links + QR posters directly.

**Dec 2026 fix pass (blank certificate, broken thumbnails, random Forbidden, scanner feedback):**

- **Certificate rendered blank on Vercel** — three compounding causes, all fixed:
  1. The uploaded design was passed to resvg as `<image href="https://…private.blob…">`, which
     resvg cannot fetch (private URL → 403) → the design's bytes are now fetched server-side
     (presigned GET) and **embedded as a data URL** (`design()` in `server/print.ts` is async).
  2. Vercel containers have **no system fonts**, so with `loadSystemFonts:false` and no matching
     files, resvg drew no text at all. Fonts are now **bundled** in `server/fonts/` (Great Vibes
     cursive + Noto Sans Tamil/Devanagari) and force-included in the function bundle via
     `includeFiles: server/fonts/**` in `vercel.json`. System fonts are still preferred locally.
  3. A saved field `widthMm` larger than the paper (663 mm on A4) collapsed shrink-to-fit.
     Widths are clamped to the paper at render and the shrink floor is 6 pt.
- **Certificate name is cursive:** the exit-label name (template or plain layout) is always set
  in bundled **Great Vibes** (`FONT.cursive` in `server/printLayout.ts`); `cursive` is also a
  selectable layout font. The one-time design migration is `npm run migrate-designs`
  (`scripts/migrate-print-designs.mjs`): uploads the local bib/certificate designs to Blob via
  the admin API, copies both paper layouts, and copies field placements clamped to the paper.
- **Ad/scratch thumbnails 403'd:** private Blob URLs were returned raw to browsers in a few
  places (`scratchFor`, vendor order views, Admin ads preview). Private-blob values now always
  route through the `/api/…/image` endpoints (presigned redirect); only public URLs are served direct.
- **"Forbidden" / streaming errors:** (a) the runner page opened an SSE `EventSource` to
  `/api/runner/stream` even on Vercel, where serverless functions cannot hold streams —
  hosted pages now skip SSE entirely (`hostedPage()` in `src/data/MockDataService.ts`, revision
  polling drives updates) and the server answers `204` on Vercel as a backstop.
  (b) The session signing key was derived from a different env-var order than the DB layer
  used, so env reshuffles silently invalidated sessions — it now derives from the **same
  resolved Postgres URL** (`resolvePostgresUrl()`, sslmode-stripped) on every instance.
  Role mismatches (403) now say which portal to sign in as.
- **Scanner feedback for every scan:** audio is unlocked on first gesture and resumed per beep
  (camera scans have no gesture, so beeps were silently suspended); every `ScanResult` carries
  the runner's `name` (green/amber/red); a code the server doesn't answer still shows a red
  "No result from server" outcome (and can't stay silently queued); an expired session mid-scan
  now shows a persistent **“Session ended — sign in again”** banner instead of a silent redirect.
- **QR download filename** is `<RegisteredName>-<code>.png` (client `downloadQrPng` and the
  server `?download=1` attachment name), so downloaded QRs are recognisable by person.
- **Template-image delete bug:** removing a local design file was skipped whenever the other
  design had no hosted URL (`undefined !== undefined` guard) — files leaked on disk. Fixed with
  an explicit shared-image check. Regression tests: `tests/cert-download-stream.spec.ts`.

**Later that day — update speed, auto-refresh, remaining thumbnails, black QR name:**

- **Why updates felt slow:** hosted, every scan journalled with a **whole-document CAS persist**
  (a 1,000-code bulk batch = 1,000 full DB writes), and the Admin list re-downloaded in full on
  every Refresh (the client never sent the ETag the server already supported). Fixes:
  - `scanBatch` now defers persistence (`journal(…, { defer: true })` — a no-op locally, where
    journal appends are ~1 ms) and ends with **one** `flushNow()`: one document write per batch.
    Single scans still persist before responding. The bib-number `db.write()` shortcut in
    `recordScan` is likewise deferred inside batches.
  - The participants list cache keys on the **Postgres document version** (`docVersion`, unique
    across instances) instead of the per-instance rev counter, rebuilds **once** per change
    (not up to 3× under a scan flood), and `beginRequest` reloads now bump `rev` so other
    instances' writes invalidate local caches. `/duplicates` gained the same ETag/304.
  - **Indexes don't apply** to the single-JSONB-document model (and aren't needed at marathon
    scale with the above); the normalised-table migration is the documented scale-out path if
    runner counts grow far beyond ~10⁵. Reads already version-check (4 s TTL) instead of
    pulling the document per request.
- **Auto-refresh every 5 s:** Admin Registrations/Duplicates (conditional ETag fetch — unchanged
  lists cost a 304; manual Refresh forces), vendor orders (5 s interval, was 10 s), and volunteer
  scan points (5 s + revision feed). Hand-scans in Admin flip their badge **optimistically**
  (overlay, reconciled by the next refresh). Regression tests: `tests/admin-updates.spec.ts`.
- **Admin → Scratch cards previews** (`scratch-image-preview`, `scratch-product-preview`) used the
  raw stored values — private Blob URLs 403 in an `<img>`. They now route through
  `/api/scratch/:id/image` / `…/products/:i/image` like every other view (data URLs and public
  URLs still load directly).
- **QR pictures:** the name (and code text) on saved QR PNGs is now **pure black** (`#000000`)
  in both the client download canvas and the server picture (`INK`), on screen too. The server
  picture's Latin shaping also gained the bundled **Inter** fallback (`barcodeImage.ts` +
  `printLayout.ts`): on Vercel's font-less containers the name previously rendered invisibly
  (the same system-font root cause as the blank certificate, in the QR path).
- **Registration eyebrow line** (the small line at the very top of `/register`, e.g.
  "SWADESHI RUN · REGISTRATION"): fully editable in Admin → Reg form (`regEyebrow` text +
  `regEyebrowSize` px 10–36 with A−/slider/A+ controls; empty/0 falls back to
  "<regHeading> · Registration" at the default eyebrow size). Served via `GET /api/event`.
- **Scratch-card attention:** while unscratched, the foil gets a shimmer sweep, sparkles, a
  shaking + glowing card, and a hint; after reveal the shake moves to Display Products until first
  tapped (all off under `prefers-reduced-motion`). Since 26 Dec it wiggles briefly and rests (no glow), and
  “Open it for me” reveals it without scratching (keyboard, shaky hands).
- **Certificate cursive font:** stack is `'Cattalague', 'Great Vibes', cursive` —
  `server/fonts/Cattalague.ttf` (Basnistudio, via 1001Fonts; bundled with its EULA as
  `Cattalague-EULA.txt` — free for personal/non-commercial use incl. charity/non-profit event
  prints; commercial/paid-admission use needs the author's written permission) is the
  certificate handwriting; Great Vibes remains the fallback.
- **Certificate/bib editing reliability** (drag/resize/fine-tune felt broken):
  - Client resize/size clamps now match the server's `TEMPLATE_LIMITS` (font ≤300pt, QR
    width ≤1000mm, height ≤500mm). Previously the client allowed 400pt while the server
    rejected >300pt, so one generous resize of the 82pt certificate name failed the whole
    save and the field snapped back with no visible reason.
  - The Printer dashboard's 2-second overview poll now carries a monotonic `rev`
    (local rev / hosted document version) and stale snapshots are ignored, so a slow poll
    response can no longer overwrite a fresher save.
  - A failed drag-save now reloads the server's boxes (handle returns to the true position)
    and fine-tune save failures show a local message.
  - Screen previews rasterise at a capped resolution for big sheets (A3) instead of full
    300dpi — printing itself is unchanged. Regression test in `tests/printing.spec.ts`
    ("certificate editing: an oversized resize clamps…").
  - **Single-writer editing:** while a label's Fine-tune editor is open, that label's inline
    canvas/toggles/paper controls are read-only — two live editors saving the same fields made
    values jump and overwrite each other. Canvas drags commit only past ~3mm of movement
    (taps/scroll attempts don't move fields), and a cancelled pointer (touch scroll takeover)
    never commits.
  - **Hosted settings merge is three-way** (`mergeSchemas` in `postgresDb.ts`): scalar blocks
    (`print`, `settings`, `messages`) merge per-key against the common base — a stale instance's
    incidental write (lease expiry every 5s, login timestamps) no longer clobbers newer settings
    saved elsewhere. Regression tests: `tests/merge-schemas.spec.ts`.
  - **Document identity is stable** (`adopt()` in `postgresDb.ts`): reloads/merges mutate the
    existing `data` object in place instead of rebinding it. `print.ts` captures `db.data` once
    at startup; rebinding orphaned it on a stale snapshot forever — its writes went to the orphan
    while persists serialized the new object, so instances diverged at the same version and
    certificate paper oscillated landscape↔portrait across reads. This was the actual
    "landscape reverts to portrait" root cause. Reloads also compare the row's `updated_at`
    (any content change bumps it), so even a same-version divergence heals on the next check.
  - **Fields survive paper changes:** rendering clamps every field's anchor onto the sheet
    (an off-paper field renders at the edge instead of vanishing), and paper preset/orientation/
    custom-size changes in both editors scale the label's fields proportionally onto the new
    sheet (`scaleElementsToPaper` in `shared/print.ts`) — the "name toggle on but no name
    anywhere" bug was a field stranded at X=227mm on a 210mm sheet.
- **Saved QR picture layout:** `barcodePicture` now draws the code text (`RUN-…-SWADESHI`)
  under the QR (bwip-js ignores `includetext` for QR codes), so the download matches the
  on-screen name → QR → code exactly.
- **Shared-cookie portal flips:** admin/volunteer/vendor initially shared one session cookie per
  browser, so signing into another portal in another tab flipped it mid-flight (background
  refreshes plastered raw 403s over still-working pages, and each login logged the others out).
  **Sessions are now per-portal cookies** (`runpass_admin` / `runpass_volunteer` /
  `runpass_vendor` in `server/auth.ts`): one browser can hold all three sign-ins at once.
  `loadUser` picks the identity matching the path's portal (falling back to any signed-in
  portal so wrong-portal callers still get a precise 403); `/api/auth/me?portal=` is
  portal-scoped and returns only that portal's session (null when signed out of it);
  logout clears only the given portal's cookie. The legacy `runpass_session` cookie is still
  honoured as a fallback and cleared on sign-in/out, so existing sign-ins migrate seamlessly.
  (Two accounts of the *same* portal in one browser still share that portal's cookie — use a
  separate browser profile/incognito for that.) Regression tests: `tests/multi-login.spec.ts`,
  `tests/admin-updates.spec.ts`.

**26 Dec 2026 — reliability fixes found while rebuilding the UI** (each has a regression test in
`tests/server-rules.spec.ts` / `tests/merge-schemas.spec.ts` / `tests/simple-ui.spec.ts`):

- **Hosted: simultaneous scans lost check-ins.** When two server instances saved at the same moment, the merge took
  the *other* instance's copy of every record both had – so a check-in made on ours vanished although the volunteer
  saw green (same for disabling an account, switching an ad off, print-job status). Lists are now merged record by
  record and field by field against the common base (`mergeList` / `mergeRecord` in `server/postgresDb.ts`). A runner
  scanned at two desks at once: the scan saved first counts. Two runners given the **same next bib number** by two
  desks: the second one moves to the next free number (page, message and waiting label follow).
- **Hosted: a save no longer gives up after 4 lost races.** Simulated rush with 5 servers and 10 desks: 18 % of the scans
  ran out of tries before, none now (numbers in docs/capacity.md §5b). If a scan still cannot be saved, the desk hears it
  (503 “Not saved – please scan again”) – it is never shown as done.
- **Hosted: texts Postgres cannot store.** A long text cut at its limit can end in half an emoji; Postgres (`jsonb`) refuses
  a document with one in it. Such characters are left out before saving (`storable` in `server/postgresDb.ts`).
- **Hosted: the order of fields is not a change.** Postgres hands objects back with their fields in another order, so comparing
  their JSON text was wrong: a print job an admin had removed could come back, and two servers gave one certificate two picture
  versions. `jsonEq` and `pictureKey` ignore the order; the test database in `tests/server-rules.spec.ts` does what Postgres does.
- **Weak signal at the desk:** when a scan counted but its answer got lost, scanning again said “Already issued” – about a
  runner with nothing in their hands. The phone now tells the server which codes it got no answer for, and the volunteer
  who made that scan gets its green (`unanswered` in `scanBatch`; same volunteer, two minutes at most).
- **Hosted: sign-ups on two servers within the same seconds** could give two runners one username, or one phone number two
  passes. The one saved first stands (`settleSignUps`): a taken username moves to the next number *before* the runner is
  told, a repeated phone number becomes a duplicate attempt. Same idea for a double-tapped order (`settleOrders`).
- **Hosted: `/api/revision` uses the document version** (`docVersion`), not the per-instance counter, so open pages
  neither miss changes nor reload for nothing.
- **Sign-up time no longer grows with the number of runners.** Each new password was compared with every runner’s hash
  (5 s per sign-up at 2 000 runners, and endless once all 90 000 numbers were used). Passwords are simply random now;
  a login is always username/phone + password with the 5-tries lock.
- **Double sign-ups:** the phone check and the save run in one step again (a message translation could slip in between:
  same phone twice, same username for several runners).
- **A slow translator no longer holds up a sign-up:** with an edited English registration message and no Tamil/Hindi text yet,
  a runner waited up to 18 s while the translation services were down. Now 2.5 s at most, then English until it is there.
- **Default desk accounts** (`volunteer1/2`, `vendor1`) are created only together with the first admin of a *local*
  setup, never on a hosted site, and an account an admin removed stays removed. Admin → Share links lists accounts that
  still have a default password.
- **Staff sign-in is throttled:** 8 wrong passwords in a row for one account from one address → 5 minutes’ wait there
  (429), plus the per-minute login limit. Counted per address, so nobody can lock an admin out from elsewhere.
- **Default-password check** (Share links) runs on the hashing threads; it used to stop the whole server for a moment.
- **Phone numbers:** a pasted `+91 98400 12345` became `9198400123` in the form (valid-looking, wrong). The rules live in
  `shared/phone.ts`, used by browser and server.
- **Windows:** the API exited silently (path check with `/` only) and the launchers called `npx`/`open`; all start now.
- **Admin → Scan points:** the list is fetched again every few seconds, and each time a number that was just being typed in
  “How many scan points?” was wiped (and changes made elsewhere were never followed). Now an unchanged list touches nothing.
- **Log out on a shared phone:** news that arrived in the same moment put the saved pass back on the phone. A pass asked for
  before the log-out is no longer written after it (`src/offlinePass.ts`, `leaving` in `RunnerHome.tsx`).
- **Hosted: the name was in the wrong place on the certificate a runner sees on their page.** Without drawing threads
  (Vercel) `renderPool.ts` answered with the size of the cut-out strip instead of the whole sheet, and the page places
  the strip by that size. Downloads and prints were right. Test: `tests/certificate.spec.ts` ("hosted: …").
- **Many tabs open on the computer running RunPass:** from about the sixth tab on, the next page never loaded: every tab,
  also those in the background, held one or two of the browser’s six connections. Now only the tab on screen does (§5).
- **Phone taken out of the pocket:** the page checks for news at once; the bib number could take up to 30 s to appear.
- **Language files** are revalidated (`no-cache`, cached copy only when offline): `force-cache` kept old dictionaries.

## 3. Architecture at a glance

```
                         ┌─────────────────────────────────────────────────────────────┐
  Phones / browsers ───▶ │  Public ingress                                           │
                         │  • LAN Wi-Fi:  https://<mac-ip>:5443  (Vite, LAN mode)      │
                         │  • Internet:   https://<vercel-domain> (Vercel + Supabase) │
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
     REST + SSE streams        Supabase / JSON files      (none — see §8)
     JWT cookie auth           templates/, keys, logs     Google Sheet webhook
                                                      Web Push · Translators · CUPS printers

  Vercel (swadeshisalemrunpass.vercel.app): static frontend only (dist/) — no API, no DB.
```

### Run modes

| Mode | Command | What runs |
|---|---|---|
| Installed app (event day) | `/Applications/Kannula Kadhal Camera.app` (AppleScript applet; bundle/display name “Kannula Kadhal Camera”, id `com.kannulakadhalcamera.launcher`) or `./runpass` | Builds `dist/`, then `scripts/app.mjs` supervises API `:4000` (serves API **and** built frontend), phone Vite HTTPS `:5443`, printer agent, Auto-restarts crashed children. The launcher only rebrands the RunPass service in `runpass/` — that directory keeps its name. |
| Dev | `npm run dev` | API `:4000` (`tsx watch`), Vite `:5173` (proxies `/api` → `:4000`), phone link, printer agent (concurrently). |
| Tests | `npx playwright test` | Isolated DB (`data/e2e.json`) on API `:4100` + Vite `:5180`; auto-translate pointed at a local fake endpoint. |

The AppleScript launcher source is `mac/Kannula Kadhal Camera.applescript` (bundle
`mac/Kannula Kadhal Camera.app`, icon `mac/KannulaKadhalCamera.icns` from `mac/make-icon.mjs`);
it hard-codes the install directory (the RunPass checkout path on the organiser's Mac) and runs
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
│   ├── textSize.tsx         “A+” text size button (normal / large / largest, kept per device)
│   ├── certificateEngine.ts The certificate’s text engine in the browser (editor only)
│   ├── offlinePass.ts       The runner’s own pass kept on their phone (Cache Storage, served by sw.js offline)
│   └── index.css            Design tokens + components (bib, cloth, stitch, buttons, fields; light/dark) – see §5.1
├── server/                  Express 5 API (TypeScript, run with tsx)
│   ├── index.ts             App wiring, public/auth/scan routes, admin router, static dist
│   ├── runner.ts            Runner auth + /me, bib/QR/certificate images, push, SSE
│   ├── vendor.ts            Vendor orders (wa.me reply text)
│   ├── logic.ts             Validation, registration, scan, scratch, messages, backfill
│   ├── db.ts                JSON file DB + journal (see §7)
│   ├── auth.ts              Staff JWT cookie sessions
│   ├── postgresDb.ts / blobImages.ts  Supabase store + Blob image storage (§2, §7)
│   ├── neonDb.ts / migrate-neon-to-supabase.ts  Legacy Neon reader + one-time migration
│   ├── translate.ts         Auto-translation (MyMemory → Google fallback)
│   ├── print.ts / printLayout.ts / pictureCache.ts   Print jobs, label/certificate rendering
│   ├── certificate.ts       Certificate: a runner’s details, pictures on it, routes (§5.2)
│   ├── runnerImages.ts / barcodeImage.ts             Bib/certificate/QR pictures
│   ├── hashPool.ts / webpush.ts / sheetBackup.ts     Password hashing (worker threads), Web Push, Sheet webhook
│   └── fonts/               Noto Sans subset TTFs (bib/certificate rendering, SIL OFL); certificate/ = its letters
├── shared/                  Code shared by frontend+backend: types.ts, messages.ts, print.ts, phone.ts, runTime.ts,
│                            certificate.ts (model, drawing, checks), certText.ts, certDrawings.ts, certSamples.ts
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
- **Quota discipline (hosted Postgres):** `beginRequest` does a *version-only* SELECT (cached
  `NEON_CHECK_TTL_MS`, default 4 s) instead of pulling the full multi-MB document per request;
  the client revision poller runs at 5 s steady-state hosted with exponential backoff to 30 s on
  errors. Provider quota errors (HTTP 402) surface as a clear **503** instead of
  opaque 500s. Images in Blob (not base64 in the document) keep the hosted document small.
- **Storage & secrets hardening (hosted):** session signing key = `JWT_SECRET` if set, else
  **derived from the Postgres connection string** (SHA-256) — the connection string is already a
  high-entropy secret, so hosted deployments need no extra var by default. Browsers only ever hold
  httpOnly signed-token cookies; secrets never leave the server. Cookie `Secure` on hosted
  (`COOKIE_SECURE=1` forces locally). Ad links normalized to absolute `https://` on save/serve.
- **Admin bootstrap:** `ADMIN_USERNAME`/`ADMIN_PASS` (aliases `ADMIN_USER`, `ADMIN_PASSWORD`, `ADMIN_PWD`;
  values trimmed) create the named admin on first boot in both hosted and local modes, plus
  – on a local setup only – `volunteer1/2` + `vendor1` defaults once; existing passwords are never overwritten. Hosted
  (`api/index.ts`) re-runs it idempotently per request until the admin exists, so a stale warm
  instance can’t lose the account. Presence-only `[bootstrap] env check` logging (no values).
- **Registrations list:** refreshes by itself (every 5 s and on every change, ETag-conditional); block / remove / hand-scan
  show at once and are reconciled. Columns: name with size · age · gender and birthday, phone, QR code, login, registered at,
  one column for each of the two main scans (time, day, volunteer), other scan points together, run time. A tap on a
  heading sorts (quickest first; people without a value last); **Still running** shows who was checked in but has not
  finished. **Run time** (`shared/runTime.ts`, also on the certificate and in the export): from the start of the run
  (`eventDate` + `eventTime` in the event's time zone, `startsAt` in `GET /api/event`) to the certificate; from the
  T-shirt when that was later or no start time is set; whole minutes, because a scan at a desk is not a finish line; no
  value 12 h after the start without a finish. The export writes times as `2026-12-26 07:30:11` (this computer's clock),
  which Excel can calculate with.
- **Live updates (dynamic across pages):** every data write bumps `db.rev`. The server exposes it via
  `GET /api/revision` (ETag'd) and, locally, SSE `GET /api/events`. `MockDataService` maintains one
  shared revision feed (`subscribeEventConfig` / `subscribePublicChanges` / `subscribeVendorOrders`):
  instant over SSE on the computer running RunPass; on Vercel (serverless cannot hold SSE) it polls
  `/api/revision` every 10 s (30 s while the tab is in the background) and fires only on change. A tab
  holds its SSE lines only while it is on screen (`liveLine()`): browsers allow six connections to one
  address, so with a handful of tabs open the next page used to hang. A tab or phone that comes back on
  screen, or back online, checks at once instead of finishing the long wait. Register
  (heading/descriptions/questions/message size — typed answers preserved), RunnerHome (incl. language re-render), ads, scan points, Vendor orders and Admin
  header/activity all refresh from this feed; Admin participants/duplicates also keep their 3 s poll.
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

### 5.1 Design rules (UI for all ages)

Used outdoors, by children and by people over 70, in three languages. Keep these when adding screens:

- **One thing to do per screen**, the next step first. `/me`: QR code before check-in, bib number + QR code during the
  run, certificate after it (bib and pass fold away). Advertisements and scratch cards always come *below* that.
- **Registration** (`/register`) is four short steps – about you, phone, T-shirt and details, check – built from Admin’s
  questions (`CORE_STEP` in `Register.tsx`; added questions go to step 3). Back works like the phone’s Back button
  (`?step=`), typed answers survive a reload (sessionStorage, cleared once sent). Date of birth is day / month / year,
  not a calendar. The confirmation shows the pass itself and signs the phone in.
- **`/`** is a start page (register / show my pass / how it works), no longer a redirect to the form.
- **Colour has one job each:** indigo = press, green = done, amber = already done, red = stop. Use the tokens
  (`text-ink`, `bg-paper`, `text-ok` …), never raw Tailwind colours: they carry light and dark. `.bib-paper` stays
  white in dark mode so codes scan.
- **Sizes:** nothing under 13 px, body 17 px, things to press ≥ 44 px (56 px for the main action). Everything in `rem`:
  the text-size button scales the root (`html[data-text]`). Check new screens at “largest” on a 360 px phone.
- **Type:** Anek (Latin / Tamil / Devanagari, OFL) from npm, served by the app – no font CDN.
- **Text:** every user-facing string needs `public/i18n/ta.json` and `hi.json`. Put changing parts into *one* template
  string (`` {`Step ${n} of ${m}`} ``) so the pattern matches.
- **Advertisements** show whole (never cropped), one after the other, at full width; the space keeps the tallest
  poster’s shape so nothing jumps.
- **No internet at the venue:** the last pass opened on a phone is kept there (one small page) and `/me` opens it.

### 5.2 Certificate (Admin → Certificate)

- **Model** (`shared/certificate.ts`, saved as `print.template.certificate`): a sheet (mm), its own colours (`palette`) and a
  list of parts from bottom to top – words, drawings, pictures, lines. A colour is `#rrggbb` or `p0`…`p5` (one of the
  palette: change it once, everything in it follows). Words may hold details in braces (`{name}`, `{bib}`, `{runtime}`,
  `{finish}`, `{date}`, `{distance}`, `{event}`, `{place}`, `{age}`, `{gender}`); **words whose details are all unknown are left
  out** (no "Bib number" without a number). `parseCertificate` checks everything that comes in (known kinds only,
  numbers within limits, colours, own picture files) – the drawing code relies on that.
- **One drawing code for everything:** `certificateBody` makes the SVG in the editor, for the runner's page, the PNG/PDF
  download and the printer. All text is drawn as **outlines by HarfBuzz** (`shared/certText.ts`) from the same font files on
  both sides, so nothing depends on fonts of the computer and Tamil/Hindi are joined correctly. A test compares the
  editor with the download for every sample.
- **Two layers for a crowd:** `isPersonal` parts (with runner details) are always drawn on top; the rest is the same for everyone
  and drawn once (`shared` / `personal`, see `labelLayers`). Keep that rule when adding part kinds.
- **Samples** (`shared/certSamples.ts`) are ordinary designs built for A4, lying or standing, and moved to other papers by
  `onPaper`. **Drawings** (`shared/certDrawings.ts`) are functions of width, height and colours – no picture files. The motifs
  come from the event: woven veshti border and mangoes of Salem, spinning wheel, hills, kolam, runners of every age.
- **Fonts** (`server/fonts/certificate/`, plus Great Vibes): EB Garamond, Cinzel, Anek Latin/Tamil/Devanagari – all SIL OFL, served to
  the editor by `GET /api/admin/certificate/font`. The older `Cattalague` (free for personal use only) is not used here.
- **Routes** (admin): `GET|PUT /api/admin/certificate` (`design: null` removes it: the Printer template counts again), `POST …/picture`
  (PNG/JPEG; `data/templates/cert-*` or private Blob; unused local ones go after a day), `GET …/picture`, `POST …/sample` (PDF/PNG
  of a design that need not be saved). Before anything was set up, runners get the first sample.
- **Editor** (`AdminCertificate.tsx`, `CertificateCanvas.tsx`): one pull or one bout of typing is one undo step; unsaved work is kept in
  `sessionStorage`; a certificate from Printer → Bib & certificate can be taken over (`fromTemplate`).

## 6. Backend API

Express 5 on Node (run via `tsx`, no compile step for the server). `server/index.ts` wires:

- **Public:** `POST /api/register`, `GET /api/event` (form config), `GET /api/pass/:barcode`,
  `GET /api/ads` + binary ad images, scratch-card images (`/api/scratch/.../image`).
- **Staff auth:** `POST /api/auth/login|logout`, `GET /api/auth/me` (portal-scoped via
  `?portal=`), `POST /api/auth/password`. Staff sessions are JWTs in per-portal httpOnly cookies
  (`runpass_admin` / `runpass_volunteer` / `runpass_vendor`, 12 h, `JWT_SECRET` env) so one
  browser can hold all three portals at once; the legacy shared cookie is honoured as a fallback.
  Tokens carry a version claim checked against the user's `sessionVersion`: **logout and password
  change bump it (durably, awaited write), revoking every outstanding token for that account
  immediately** — clearing the cookie alone would leave a copied JWT valid until expiry. Runner
  logout revokes the same way via the runner `sessionVersion`.
  `requireRole(...)` guards routes.
- **Scanning (volunteer):** `POST /api/scan/:point`, `POST /api/scan/batch`, `GET /api/scan-points`. A code is the
  runner’s `RUN-…` code, their bib number (print numbers on) or their **full phone number** (no QR code at hand).
  Scans are never rate-limited; everything else is (`RATE_LIMIT_FORM`, login limits).
- **Runner:** `POST /api/runner/login|logout|forgot` (login takes the username *or* the phone number), `GET /api/runner/me` (QR/bib/certificate
  state, notifications re-rendered in the viewer’s language, scratch assignment, ad slot),
  bib/QR/certificate picture endpoints (`/api/runner/qr.png`, legacy alias `/api/runner/barcode.png`), scratch reveal + product orders (the card pulses a gentle vibration while unscratched, then for Display Products until first tapped; reduced-motion/hidden tabs respected), push subscribe,
  SSE stream for live updates. Runner login uses its own JWT cookie + per-runner `sessionVersion`.
- **Vendor:** `GET /api/vendor/orders` — orders for their linked items, oldest first, with a
  server-rendered WhatsApp reply text (`wa.me` link; no WhatsApp API sending). `PATCH /api/vendor/orders/:id`
  `{ done }` marks an own order as delivered (`doneAt`) or puts it back.
- **Admin (`/api/admin/...`):** participants, duplicates, reg-form questions, runner-page settings,
  messages, ads, scratch cards, vendors, volunteers, scan points, share link, sheet backup,
  printing (mounted from `server/print.ts`), census data. `PATCH /api/admin/{volunteers,vendors,admins}/:id`
  takes `{ disabled }` or `{ password }` (a forgotten one; ends that account’s sign-ins). `PUT /api/admin/runner-page`
  also takes `eventDate`, `eventTime`, `venue`, `mapUrl` (shown on `/`, `/register`, passes; served by `GET /api/event`). Passwords are bcrypt-hashed in a worker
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
- **Images:** locally, ad posters / scratch images / product photos are base64 data URLs in `db.json`,
  and print designs are files in `data/templates/`. Hosted (Blob token set), **all** image paths —
  ads, scratch cards, products, print templates — upload to **Vercel Blob private storage**
  (`server/blobImages.ts`, `access: 'private'` — the default for new stores) and only the private
  blob URL is stored in Postgres. Delivery: image endpoints redirect to short-lived **presigned
  GET URLs** (10 min; store→browser direct, no function bandwidth), falling back to authenticated
  streaming. Public stores still work (direct URLs). Legacy base64 inside the document keeps
  working, and a boot-time sweep (`migrateImagesToBlob`) moves it out to Blob (idempotent).
- **Files beside the DB (`data/`, all gitignored):** uploaded print label/certificate designs
  (`data/templates/`, `PRINT_TEMPLATE_DIR`), printer-agent key (`data/agent.key`), share-link state
  (`data/share.json`) and its secret tunnel token (`data/share-config.json` — never sent to browsers),
  pid files, logs, and manual backups (`backup-*.json` copies made by tooling).
- **Local mode is single-writer in-memory** (hundreds of thousands of records). Hosted mode uses
  Postgres CAS+merge, so multiple serverless instances stay consistent for document-shaped writes.
- **Backups:** CSV/Excel export + optional automatic Google Sheet copy of each registration
  (Apps Script webhook, `server/sheetBackup.ts`). Copying `data/` is a full backup.

## 8. Public links (Share link) — no Cloudflare

Admin → Share link renders stable QR links for Volunteers / Registration / Admin from the public
base URL: `PUBLIC_BASE_URL` env, else the request host (the Vercel deployment domain), else
`http://localhost:<API_PORT>`. There is no tunnel process, no start/stop lifecycle, and no expiry;
the password-change warning still applies. `GET /api/admin/share` returns
`{ state: 'live', mode: 'permanent', url, startedAt?, now, warnings }` (legacy fields retained).

Same-Wi-Fi phone access (local mode only): `scripts/phone.mjs` runs Vite in LAN mode on `:5443`
with a self-signed HTTPS cert (camera access), proxying `/api` to `:4000`.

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
  `data/templates/`; name/field placement in DB print settings). A certificate made in Admin → Certificate (§5.2) takes the
  place of that certificate template: it is printed as large as fits on the certificate paper chosen here, turned when
  the paper lies the other way. Bib numbers are assigned in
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
| Supabase Postgres (`DATABASE_URL`, pooler) | Hosted database (document store) | Yes, on Vercel |
| Vercel Blob (`BLOB_READ_WRITE_TOKEN`) | Hosted ad/scratch/product/print-template images | Yes, on Vercel |
| Vercel | Frontend + `api/index.ts` serverless API (`swadeshisalemrunpass.vercel.app`) | Yes, hosted mode |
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
| `DB_FILE` | `data/db.json` | Database file (local mode) |
| `DATABASE_URL` / `SUPABASE_DATABASE_URL` / `POSTGRES_URL` | — | Supabase pooler URL; set ⇒ Postgres backend (legacy `NEON_DATABASE_URL`/`DB_CONN_*` also accepted) |
| `BLOB_READ_WRITE_TOKEN` | — | Vercel Blob store token; set ⇒ hosted image uploads |
| `PUBLIC_BASE_URL` | request host / localhost | Base URL for generated public links/QR posters |
| `ADMIN_USERNAME` / `ADMIN_PASS` | — | First-run admin bootstrap (aliases `ADMIN_USER`, `ADMIN_PASSWORD`, `ADMIN_PWD`) |
| `JWT_SECRET` | *(derived from Postgres URL on Vercel; dev default locally)* | Staff/runner session signing — set explicitly to override/rotate |
| `COOKIE_SECURE` | auto (Vercel) | Force `Secure` session cookies (local https setups) |
| `POSTGRES_CHECK_TTL_MS` (alias `NEON_CHECK_TTL_MS`) | `4000` | How long a warm instance trusts its Postgres version check |
| `RATE_LIMIT_FORM` / login limits | `300`/min etc. | Abuse throttling (scans exempt) |
| `PRINT_TEMPLATE_DIR`, `PRINT_AGENT_KEY_FILE`, `PRINT_LEASE_MS`, `PRINT_AGENT_STALE_MS` | `data/templates`, `data/agent.key`, … | Printing |
| `RUNPASS_AUTO_TRANSLATE` | on | `off` disables message auto-translation |
| `RUNPASS_MT_BASE_URL`, `RUNPASS_MT_EMAIL` | MyMemory default | Translation provider override |
| `VITE_BACKEND` | `mock` | `mock` = Express API; `firebase` = unconnected stub |
| `LAN=1` | off | Vite LAN/HTTPS mode (phone link) |

## 13. Security & repo hygiene

- Never commit: `.env`, `data/*` (DB, keys, share token, logs, templates), `node_modules/`, `dist/`,
  `bin/`, `screenshots/`, `test-results/`. Enforced by `runpass/.gitignore`.
- Secrets live only in `.env` / `data/share-config.json` / `data/agent.key` on the event machine.
- GitHub repo `kirupakarlr-source/runpass` contains the `runpass/` folder contents at its root.
  The QR monorepo keeps the same code under `runpass/`; sync by committing there and pushing
  the subtree (archive/clone method) — see `AGENTS.md`.
- Operational guides (deployment from DB setup, journeys/flows, architecture & memory, skills,
  capacity analysis) live in `docs/` — start at `docs/README.md`. No secret values in any `.md`;
  reference settings by env-var name only.

## 14. Known limitations

- Single-machine, single-writer file DB: horizontal scaling and serverless hosting require a
  storage migration first.
- Vercel deployment is a static frontend preview; registration and all `/api` calls need the
  Node backend (§2).
- Hosted mode needs Supabase (`DATABASE_URL` pooler) + Blob (`BLOB_READ_WRITE_TOKEN`) env vars in
  Vercel; without them the serverless API fails closed (500) instead of falling back to ephemeral files.
- Preview deployments get their own Supabase branch/DB via the integration when so configured;
  registrations on a preview URL do **not** appear on Production (separate `runpass_state` document).
- Local mode still depends on the organiser’s Mac being awake/on the same network (or a public
  `PUBLIC_BASE_URL` tunnel of your own) — Cloudflare tunnels are no longer bundled.


## 15. Keeping this document current

Any change to: routes/APIs, storage schema or files, env vars, external services, deployment,
auth, printing, i18n/message rendering, or process/port wiring **must** update this file in the
same commit. `AGENTS.md` (repo root) carries the standing instruction for humans and AI agents.
