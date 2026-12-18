# Journey: public registration

**Actors:** visitor (runner), system. **Entry:** `/register` (share link / QR poster).

## Flow

1. Visitor opens the form (event name/headings from Admin → Reg form; ads banner rotates in-form).
2. Fills the dynamic question set (name, phone, DOB, gender — Male/Female only — T-shirt size,
   blood group and any admin-added questions, emergency contact). Answers validate client- and
   server-side; the form is fully responsive with the OS light/dark theme and EN/TA/HI picker.
3. `POST /api/register` creates the participant (`server/logic.ts: register`):
   - unique QR code `RUN-XXXXXX-SWADESHI` generated (the payload the scanner resolves);
   - runner username derived from the name + `_swadeshi`; unique random 5-digit password;
   - the emergency-contact phone must not belong to another registered participant — if it
     does, registration is rejected with guidance to use Forgot Password instead;
   - duplicate phone/barcode attempts are rejected and recorded in the Duplicates list;
   - the registration message (Admin → Messages template, in the visitor's language, auto-translated
     if a language is missing) is rendered for the success screen.
4. Success screen shows **credentials first, registration message below**. The runner logs in
   to view their personal QR/bib/certificate page (`/me`).

## Rules & edge cases

- Duplicate checks: same phone (or emergency-phone collision) → 409-style rejection + Duplicates entry.
- Rate-limited (`RATE_LIMIT_FORM`) to slow abuse; scans are never rate-limited.
- Sheet backup (if enabled) is kicked off asynchronously after registration.
- Registration never issues anything physical — check-in does (see volunteer-scanning).

## Key code

`src/pages/Register.tsx`, `server/logic.ts` (`register`, `issueLogin`), `server/index.ts`
(`POST /api/register`, `GET /api/event`), `shared/types.ts` (Participant).
