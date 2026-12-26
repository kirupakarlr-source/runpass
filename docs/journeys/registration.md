# Journey: public registration

**Actors:** visitor (runner), system. **Entry:** `/register` (share link / QR poster).

## Flow

1. Visitor opens the form (or the start page `/` first). Titles, distances, date and place come from Admin → Registration
   form. Text size (A+) and language are at the top of every page.
2. Four short steps, each checked before the next: **about you** (name, date of birth as day / month / year, gender),
   **how to reach you** (phone, emergency contact if switched on), **T-shirt and details** (size, blood group and any
   question the admin added), **check your details** (everything once more, each with *Change*). The phone's Back button
   goes one step back; a reload keeps what was typed.
3. `POST /api/register` creates the participant (`server/logic.ts: register`):
   - unique QR code `RUN-XXXXXX-SWADESHI` generated (the payload the scanner resolves);
   - runner username derived from the name + `_swadeshi`; random 5-digit password;
   - the emergency-contact phone must not belong to another registered participant — if it
     does, registration is rejected with guidance to use Forgot Password instead;
   - duplicate phone/barcode attempts are rejected and recorded in the Duplicates list;
   - the registration message (Admin → Messages template, in the visitor's language, auto-translated
     if a language is missing) is rendered for the success screen.
4. The confirmation shows the **race pass itself** (save, share, open), then the **login** to keep, then the registration
   message. The phone is signed in and keeps the pass, so it opens with one tap – also without internet (`src/offlinePass.ts`). *Register someone else* signs out and starts afresh.

## Rules & edge cases

- Duplicate checks: same phone (or emergency-phone collision) → 409-style rejection + Duplicates entry.
  Two servers taking the same number within seconds: the one saved first stands, the other becomes a duplicate.
- Rate-limited (`RATE_LIMIT_FORM`) to slow abuse; scans are never rate-limited.
- Sheet backup (if enabled) is kicked off asynchronously after registration.
- Registration never issues anything physical — check-in does (see volunteer-scanning).

## Key code

`src/pages/Register.tsx`, `server/logic.ts` (`register`, `issueLogin`), `server/index.ts`
(`POST /api/register`, `GET /api/event`), `shared/types.ts` (Participant).
