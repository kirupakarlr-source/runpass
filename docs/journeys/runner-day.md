# Journey: runner day (`/me`)

**Actors:** registered runner. **Entry:** the start page `/` → *Show my race pass*, or `/login` (phone number or username +
5-digit password from registration; Forgot Password with phone + DOB → new credentials; old sessions are invalidated).

## Timeline on `/me` (what is needed next always comes first)

1. **Before check-in:** the pass – name, QR code, `RUN-…` code – with *Save picture* and *Share*, the registration message
   below it. The pass is also kept on the phone and opens without internet.
2. **First scratch card** (below the pass): foil reveal by finger/mouse/stylus (≥45%) or *Open it for me*; the reveal
   persists. Revealed card shows the prize image/message + vendor products with Cash-on-Delivery ordering (see vendor-scratch).
3. **Check-in (volunteer scans QR):** the bib number in large figures (unless Admin turned bib display off in the
   Registration form page), check-in message below it, the QR code for the finish next – live via the revision feed / SSE (local).
4. **Check-out (volunteer scans QR):** the certificate comes first (picture and PDF), check-out message below it; bib number
   and pass fold away under *My bib number and race pass*.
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
