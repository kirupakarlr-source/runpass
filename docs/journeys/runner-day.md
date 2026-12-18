# Journey: runner day (`/me`)

**Actors:** registered runner. **Entry:** `/login` (username + 5-digit password from registration,
or Forgot Password with phone + DOB → new credentials; old sessions are invalidated).

## Timeline on `/me`

1. **Before check-in:** personal QR code with the runner's name on it, registration message below
   the QR. **Save QR picture** downloads name → QR → `RUN-…-SWADESHI` code (all black-on-white),
   filename `<Name>-<code>.png`.
2. **First scratch card** (below the steps bar): foil reveal by finger/mouse/stylus; ≥45% scratched
   persists the reveal. Revealed card shows the prize image/message + vendor products with
   Cash-on-Delivery ordering (see vendor-scratch).
3. **Check-in (volunteer scans QR):** bib number appears (unless Admin turned bib display off in
   Reg form), check-in message below the bib picture, live via the revision feed / SSE (local).
4. **Check-out (volunteer scans QR):** certificate picture appears (designed in Printer, name in
   cursive), check-out message below it. Downloadable full-size.
5. **Finish scratch card:** a second card becomes available after check-out; same reveal rules.
6. **Notifications:** check-in/check-out messages also arrive as in-page notifications and
   optional Web Push; templates come from Admin → Messages (per-language, sized by the
   message-text-size setting).

## Rules & edge cases

- Blocked runners cannot log in; a password reset signs out older sessions (`sessionVersion`).
- 5 wrong login attempts lock the account for 15 minutes (per username/phone submitted).
- Duplicate-message templates also appear in Admin → Messages' list (placements are fixed:
  registration below QR, check-in below bib, check-out below certificate).
- Language picker (EN/TA/HI) persists per device, applies before first paint (no English flash),
  and re-renders messages in the chosen language; missing translations are auto-generated server-side.

## Key code

`src/pages/RunnerHome.tsx`, `server/runner.ts` (`/api/runner/me`, pictures, scratch, push, SSE),
`server/barcodeImage.ts` (saved QR), `src/components/ScratchCardView.tsx`, `src/components/QrCode.tsx`.
