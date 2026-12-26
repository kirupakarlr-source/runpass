# Journey: volunteer scanning (check-in / check-out / scan points)

**Actors:** volunteer (portal login), runners. **Entry:** `/volunteer` → pick a scan point.

## Flow

1. Volunteer signs in (own per-portal session cookie — simultaneous admin/vendor sessions in the
   same browser are unaffected) and picks a scan point: the built-ins **Issue T-Shirt** (check-in)
   and **Issue Certificate** (check-out), plus any admin-added points (auto-refresh every 5s).
2. **Camera mode:** zxing-WASM reads many QRs per frame (legacy Code-128 passes also decode).
   Codes queue into batched `POST /api/scan/batch` requests — the camera never pauses. The same
   code held in view is de-duplicated for 4s.
3. **By hand:** type the code, the bib number or the runner's full **phone number** – for someone without their phone or QR code.
4. **List of codes** (*Scan a list of codes instead*): paste/upload up to 100,000 codes; scanned server-side in order, in chunks,
   with a progress bar and a problems list. The batch persists with **one** coalesced write
   (see capacity.md).
5. Every scan ends in a banner + beep/vibration:
   - 🟢 **Green** — done: check-in assigns the bib number in check-in order and prints the bib
     (if printing is on); check-out issues the certificate and prints it. Banner shows time,
     runner name, and (check-in) T-shirt size.
   - 🟠 **Amber** — already done here (shows when it was issued).
   - 🔴 **Red** — not saved (no connection: scan again – held in front of the camera it is tried again by itself; if the
     first try did count, the volunteer then sees its green, not amber), blocked runner, wrong order ("Entry Not Made" / "X not done yet"), removed
     point, or invalid QR (also: server returned no result for a code → "scan again" prompt).
6. If the session dies mid-scan (401/403), scanning stops with a persistent
   **"Session ended — sign in again"** banner instead of silently discarding scans; queued
   codes can simply be re-scanned after sign-in.

## Scan points & order rules

Admin defines points and optional "only after" rules (built-in check-out defaults to after
check-in). The server enforces order, duplicates, blocked state and bib assignment atomically
in `scanAt`/`scanBatch` (`server/logic.ts`); simultaneous scans of one code issue exactly once.
Scans are never rate-limited. Bib-number QR codes print the number as scannable code, so a bib
can be scanned at check-out.

## Key code

`src/pages/Volunteer.tsx`, `VolunteerScan.tsx`, `components/Scanner.tsx`,
`server/logic.ts` (`scanAt`, `scanBatch`, `issueTshirt`, `issueCertificate`),
`server/index.ts` (`/api/scan/:point`, `/api/scan/batch`, `/api/scan-points`).
