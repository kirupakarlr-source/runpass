# Architecture — components, controllers, database model

Companion to `TECH_SPECS.md` (the normative spec). This file is the map: what the pieces are,
who owns what, and how data is stored. Project memory/decisions live in [memory.md](memory.md);
user-visible flows in [journeys/](journeys/).

## Components

### Frontend (React 19 + Vite + Tailwind, `src/`)

| Area | Pieces |
|---|---|
| Shell/routing | `src/App.tsx` routes, `src/useSession.ts` (portal-scoped session hook), `src/i18n.tsx` + `i18nRuntime.ts` (EN/TA/HI, persisted per device), `src/scanPoints.ts` (cached scan-point list, 5s auto-refresh) |
| Public | `Home.tsx` (start page), `Register.tsx` (step-by-step form from Admin's questions), `Pass.tsx` (public pass view), `RunnerLogin.tsx`/`RunnerForgot.tsx` (runner auth), `NotFound.tsx` |
| Runner | `RunnerHome.tsx` (`/me`: QR, bib, certificate, scratch cards, notifications), `QrCode.tsx` (on-screen + downloadable QR picture) |
| Volunteer | `Volunteer.tsx` (portal home), `VolunteerScan.tsx` (camera/manual/bulk scanning), `Scanner.tsx` (zxing-WASM camera decoding) |
| Vendor | `Vendor.tsx` (Cash-on-Delivery orders, WhatsApp replies) |
| Admin | `Admin.tsx` (dashboard, Registrations/Duplicates, accounts), `AdminAdvertisements.tsx`, `AdminScratch.tsx`, `AdminPrinter.tsx` + `AdminBib.tsx` + `AdminTemplate.tsx` (printing), `AdminRegForm.tsx`, `AdminCertificate.tsx` + `components/CertificateCanvas.tsx` + `certificateEngine.ts` (certificate editor), `AdminShare.tsx`, `AdminMessages.tsx`… |
| Shared UI | `components/ui.tsx` (buttons, cards, bib, stitch), `components/fields.tsx` (accessible form fields), `components/icons.tsx`, `AdvertisementBar.tsx`, `ScratchCardView.tsx` (foil reveal), `LanguageButton`, `textSize.tsx`. Rules: TECH_SPECS §5.1 |
| Data layer | `data/MockDataService.ts` implements `data/DataService.ts` over the HTTP API (ETag-conditional list fetches, revision poll/SSE live feed); `data/FirebaseDataService.ts` is a stub |

### Backend (Express 5, `server/` unless noted) — "controllers"

| Module | Owns | Key routes |
|---|---|---|
| `api/index.ts` | Vercel serverless entrypoint (warm app, per-request DB refresh, admin bootstrap) | — (same app) |
| `server/index.ts` | App factory: middleware, public APIs, ads, scan endpoints, admin router, revision feed, account CRUD | `/api/register`, `/api/scan/*`, `/api/scan/batch`, `/api/admin/*`, `/api/revision`, `/api/events` (local SSE) |
| `server/logic.ts` | Domain rules (pure of HTTP): registration, credentials, duplicates, scan engine, scan points, bib numbers, messages rendering inputs, scratch assignment | (called by controllers) |
| `server/runner.ts` | Runner auth + `/me` surface: QR/bib/certificate pictures, notifications, push, scratch reveal/orders, runner SSE (local) | `/api/runner/*` |
| `server/print.ts` | Printing: templates, layouts, jobs queue, printer-agent API, previews | `/api/admin/print/*`, `/api/agent/*` |
| `server/printLayout.ts` | Label/certificate SVG layout + rasterisation (resvg), fonts (bundled Inter/Noto/Great Vibes) | — |
| `server/vendor.ts` | Vendor orders view + WhatsApp reply text | `/api/vendor/orders` |
| `server/auth.ts` | Staff sessions: per-portal cookies, signing key derivation/resolution, `requireRole` | `/api/auth/*` (wired in index.ts) |
| `server/postgresDb.ts` | Hosted store: Supabase document persistence (CAS + merge + tombstones), URL resolution | — |
| `server/db.ts` | Local store: JSON file + journal (`write/writeSoon/journal/flushNow`, `rev`), schema defaults | — |
| `server/blobImages.ts` | Hosted images: private Blob upload, presigned GETs, legacy sweep | — |
| `server/pictureCache.ts`, `renderPool.ts` | Picture caching + worker-thread rendering | — |
| `server/barcodeImage.ts` | Saved-QR picture (name + QR + code, HarfBuzz shaping for Indian scripts) | — |
| `server/certificate.ts` + `shared/cert*.ts` | Certificate from Admin → Certificate: model, checks, drawing (HarfBuzz outlines, also used by the editor), samples, pictures | `/api/admin/certificate*` |
| `server/runnerImages.ts` | Bib/certificate picture helpers (incl. PDF) | — |
| `server/hashPool.ts`, `webpush.ts`, `sheetBackup.ts`, `adminBootstrap.ts`, `env.ts` | Password hashing workers, Web Push (VAPID), Google Sheet backup webhook, first-admin bootstrap, env loading | — |

Cross-cutting (`shared/`): `types.ts` (Participant, ScanResult, …), `print.ts` (paper/layout/
template model + limits), `messages.ts` (templates/locales/rendering).

## Database model ("tables")

There are deliberately **no relational tables per entity**. Both deployments store one
application document behind the same `Db` contract (`data`, `write`, `writeSoon`, `journal`,
`flushNow`, `rev`):

### Hosted — Supabase Postgres (one table)

`runpass_state` — the only table the app creates:

| Column | Meaning |
|---|---|
| `id` (`'main'`) | The single application document |
| `version` (bigint) | CAS version, incremented per save — the cross-instance change key (ETags, cache invalidation) |
| `state` (jsonb) | The entire application state (entities below) |
| `updated_at` | Last save time |

Writes are compare-and-swap on `version` (retry with merge on conflict); deletes record
`tombstones` inside the document so stale instances can't resurrect rows. Warm instances keep
the document in memory and version-check it before requests (`beginRequest`, TTL-cached), so
steady-state reads/writes are small. See capacity.md for the cost model.

### The JSONB document's entities (the de-facto "tables")

| Entity (key in `state`) | Grain | Key fields |
|---|---|---|
| `participants[]` | One row per registration | `id`, `barcode` (the `RUN-…` code), `name`, `phone`, `email`, `tshirtSize`, `gender`, `dob/age`, `answers{}`, `username`, `passwordHash`, `printNumber`, `tshirtIssuedAt/By`, `certificateIssuedAt/By`, `stamps{pointId:{at,by}}`, `blockedAt`, `scratchCardId`, `scratchFinish…`, `notifications[]`, `pushSubs[]` |
| `users[]` | Staff accounts (admin/volunteer/vendor) | `id`, `username`, `passwordHash`, `role`, `disabled`, `lastLoginAt` |
| `duplicates[]` | Rejected duplicate-registration attempts | phone/barcode snapshot + when/why |
| `advertisements[]` | Ad posters | `id`, `imageUrl` (Blob URL hosted / data URL local), `linkUrl`, `duration`, `active` |
| `transactions[]` | Append-only scan log | `id`, `type` (ENTRY/EXIT/SCAN), `participantId`, `barcode`, `at`, `by`, `point?` |
| `orders[]` | Cash-on-Delivery orders | `id`, `participantId`, `cardId`, `product` (0–2), `vendor` (username), `name`, `phone`, `at` |
| `printJobs[]` / `printLog[]` | Print queue + log (last 200/100 kept) | job status lifecycle (see printing journey) |
| `settings` | Singleton config object | labels, scan points, scratch cards (`imageDataUrl`, `products[]`, `productVendors[]`), reg-form questions, runner-page settings, message templates per language, message text size, sheet backup, VAPID keys |
| `print` | Singleton print config | `settings` (layouts, numbering, auto…) + `template` (elements/exitElements, design image refs, `certificate`: sheet, palette, parts) |
| `tombstones` | Deleted ids per entity kind | prevents resurrection across instances |

### Local equivalents

Same document in `data/db.json` (+ journal files for fast durable appends; background saves fold
the journal in). Print designs are files in `data/templates/`; hosted they are private Blob
objects referenced by URL from the document (`storeImage`/`blobImages.ts`). The boot-time sweep
migrates any legacy base64 images inside a hosted document out to Blob.

### Indexes — what exists and why

- Hosted: the primary key on `runpass_state.id` is the only index needed; lookups inside the
  document are in-memory scans in the warm instance (fine to ~10⁵ participants).
- The scalable alternative (normalised `participants` table with indexed `barcode`/`phone`/
  `printNumber`) is documented as the future path in capacity.md — not needed at marathon scale.
