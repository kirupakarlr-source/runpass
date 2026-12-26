# Project memory

Durable context for humans and AI agents working on RunPass: decisions already made, invariants
to preserve, and where things live. **No secret values in this file** — settings are referenced
by env-var name; real values exist only in the local `.env` and the Vercel/Supabase dashboards.

## What RunPass is

An event-day registration + scanning system for a run (Swadeshi Salem RunPass): public
registration with a personal QR code, volunteer check-in (T-shirt + bib number) and check-out
(certificate), scratch-card prizes with vendor Cash-on-Delivery ordering, printable bibs/
certificates, ads, and multi-language (EN/TA/HI) messaging. One codebase runs locally (Mac,
JSON+journal files) and hosted (Vercel serverless + Supabase Postgres + private Blob).

## Key decisions (and why)

- **QR only** (since the barcode→QR migration). Payload is the `RUN-…-SWADESHI` code; DB/API
  field names still say `barcode` for compatibility. The scanner accepts legacy Code-128
  passes as a fallback decode only.
- **One document store, two backends.** Local: `data/db.json` + journal. Hosted: Supabase
  Postgres single-row JSONB with CAS + merge + tombstones (`server/postgresDb.ts`). Same `Db`
  contract both sides; indexes are intentionally not used (see capacity.md for the scale-out path).
- **Private Blob images.** Hosted uploads go to private Vercel Blob; browsers get short-lived
  presigned GET redirects. Any place that returns a *stored* image value to a browser must route
  private blobs through the `/api/…/image` endpoints — raw private URLs 403 (this caused the
  blank certificate, broken scratch/product/ad thumbnails).
- **Fonts are bundled** (`server/fonts/`: Inter, Noto Sans Tamil/Devanagari, Great Vibes
  cursive) and force-included in the Vercel function (`includeFiles`). Hosted containers have no
  system fonts — relying on them silently renders text invisible (blank certificates, nameless
  saved QRs). On certificates from the Printer page the name is always set in Great Vibes cursive.
- **One drawing code for the certificate** (`shared/certificate.ts`): the editor, the runner's page, the download and the printer
  all use it, with text as HarfBuzz outlines from the same font files. Never add a second way to draw it – the editor
  would stop showing the truth. Only free fonts (SIL OFL): they are also sent to the browser.
- **Per-portal staff sessions.** Admin/volunteer/vendor each have their own cookie
  (`runpass_admin`/`runpass_volunteer`/`runpass_vendor`) so one browser can hold all three
  sign-ins at once. Legacy shared cookie accepted as fallback. Runner sessions use their own
  cookie + per-runner `sessionVersion`.
- **Signing-key derivation:** `JWT_SECRET` if set, else derived from the *resolved* Postgres URL
  (same resolution the DB layer uses) — stable across instances and env-var reshuffles.
- **Live updates without SSE on hosted:** local mode pushes revisions over SSE (held only by the tab
  on screen – six connections per address is the browser's limit); hosted polls the
  ETag'd `/api/revision` (10s visible / 30s hidden, and at once when the page is looked at again). Admin lists additionally auto-refresh every
  5s with ETag-conditional fetches (304 when unchanged) and optimistic row patches for hand-scans.
- **Write coalescing:** bulk scans defer persistence and flush once per batch (hosted: one
  whole-document CAS write per batch instead of per code). Single scans persist before responding.
- **Admin Registrations/Duplicates** are conditional-fetch lists (not blind polling): cheap 304s,
  full fetch only on change or manual Refresh.
- **No Cloudflare/tunnels.** Public links derive from `PUBLIC_BASE_URL` or the request host.

- **Made for all ages (Dec 2026).** The runner's next step comes first on every page – never an ad or a scratch card
  above the QR code. Design rules and tokens: TECH_SPECS §5.1.
- **No default desk accounts on hosted sites**, and none that come back after being removed: `server/seed.ts` is public.
- **Runner passwords are random, not unique.** Comparing with everyone's hash made sign-ups slower with every runner.

## Invariants / gotchas

- Two servers never see each other's last seconds: anything that must be unique (bib numbers, usernames, phone numbers,
  one order per item) is settled again in `mergeSchemas`, and the code that answers a person reads the stored outcome.
- Hosted merges work record by record, field by field against the common base (`mergeList`): never take one side's copy
  of a list whole – that lost check-ins made at the same moment.
- Postgres (`jsonb`) gives objects back with their fields in another order: never compare stored data by its JSON text (`jsonEq`
  and `pictureKey` ignore the order). It also refuses half an emoji; `storable` leaves such characters out before saving.
- In `register()` nothing may `await` between the phone check and `participants.push` (two sign-ups would both pass).

- Scans are never rate-limited and must always produce a visible outcome (green/amber/red flash
  + beep/vibration); a session dying mid-scan shows a persistent "Session ended" banner.
- Template/field limits (`TEMPLATE_LIMITS` in `shared/print.ts`) are a client↔server contract —
  keep editor clamps in sync, or saves fail silently and fields snap back.
- The Printer dashboard polls the overview every 2s; responses carry a monotonic `rev` and stale
  snapshots are ignored (a slow poll must never overwrite a fresher save).
- Deletions need tombstones (hosted merges would otherwise resurrect rows from stale instances).
- `beginRequest` reloads bump `rev` — caches keyed on rev/docVersion depend on it.
- Participant list payloads are slimmed server-side (no password hashes, push subs, or
  notifications) — keep it that way; the full records stay server-side.
- Tests run on isolated data (`data/e2e.json`, ports 4100/5180): never point them at live data.
- WSS/SSE, device-camera sharing, and TalkBack integrations were deliberately removed — don't
  reintroduce them without an explicit product decision.

## Where secrets/config live (names only)

- Local: `.env` (see `.env.example`), `data/agent.key`, `data/share-config.json`.
- Hosted: Vercel project env vars (`DATABASE_URL`, `BLOB_READ_WRITE_TOKEN`, `JWT_SECRET`,
  optional `ADMIN_*` bootstrap, `PUBLIC_BASE_URL`, tuning) — see deployment-vercel.md.
- Accounts: seeded defaults exist for local development only (defined in `server/seed.ts`);
  production accounts are created via Admin UI or the `ADMIN_*` bootstrap. Never document
  actual passwords/usernames-with-passwords in Markdown.

## Skills

Operational runbooks live in [skills/](skills/): deploy, local event-day, backup/restore,
troubleshooting. When a fix establishes a repeatable procedure, add it there.
