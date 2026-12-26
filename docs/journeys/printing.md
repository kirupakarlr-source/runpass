# Journey: printing bibs & certificates

**Actors:** admin (setup), volunteers' scans (trigger), print agent + printer (output).

## Setup (Admin → Printer → Bib & certificate)

1. **Quick setup** (or manual): bib numbers on (range, issued in check-in order), entry code =
   the bib number as a scannable QR, exit label shows the name; automatic printing on for
   check-in and check-out. Papers are chosen per label (bib ≠ certificate sizes allowed).
2. **Designs:** upload one design image per label (bib / certificate). Hosted, designs live in
   private Blob; the server fetches and embeds the bytes when rendering (resvg cannot fetch
   private URLs itself). Locally they are files under `data/templates/`.
3. **Fields:** each label has placeable fields (name, QR/barcode, number, time, size, phone,
   email, reg ID, own text) edited by dragging on the preview, corner-resize, typed sizes,
   or the Fine-tune editor (exact mm/pt/colour/rotation/align, paper size + margins + shift).
   Client clamps match the server's `TEMPLATE_LIMITS` — values outside them are clamped, never
   silently rejected. The certificate name renders in bundled Great Vibes cursive.
   A certificate made in Admin → Certificate is used instead of these certificate fields; here only its paper is chosen.
4. **Preview = print:** the on-screen preview is rasterised by the same layout engine
   (`server/printLayout.ts`) — 1-bit dots for thermal printers, full colour for office drivers.

## Runtime flow

1. A successful scan (check-in → ENTRY job; check-out → EXIT job) enqueues a print job via the
   scan hooks in `server/print.ts`. Amber/red scans never print.
2. The **print agent** (`print-agent/agent.mjs`, authenticated with the agent key from
   Admin → Printer) claims jobs per configured printer (wifi/BT/USB, role entry/exit/both),
   streams the raster/page, and reports the result.
3. Outcomes: confirmed → `PRINTED` (never auto-reprinted); definitively not sent → back to
   queue with backoff; sent-but-unconfirmed → `FAILED` (manual retry/reprint/cancel in Admin).
   Paper-out/disconnect surfaces as a printer error state; pause stops claiming.
4. Runner-facing bib/certificate pictures (`/me`) are rendered from the same template/design,
   so what runners download matches what prints.

## Key code

`src/pages/AdminPrinter.tsx`, `AdminBib.tsx`, `AdminTemplate.tsx`,
`server/print.ts` (routes, queue, agent API), `server/printLayout.ts` (layout+raster),
`print-agent/agent.mjs`, `shared/print.ts` (model + limits).
