# Journey: admin operations

**Actors:** admin. **Entry:** `/admin`. Side menu (a *Menu* button on phones): Runners (Registrations, Duplicates), Set up
(Registration form, Certificate, Messages, Printer, Scan points), People (Volunteers, Vendors, Admins), Share (Share links, Scratch cards,
Advertisements), and *Change my password*.

## Dashboard & lists

- Totals tiles (Registered + one per scan point) and the Registrations/Duplicates lists refresh
  automatically every 5 seconds with ETag-conditional fetches (304 = free) plus instant
  revision-driven updates; manual **Refresh** forces a full fetch. Row badges (T-shirt/
  certificate/scan points) flip optimistically after hand-actions and reconcile on refresh.
- Registrations: size · age · gender, birthday, when they registered, got the T-shirt and finished (with the volunteer), and
  the run time. A tap on a heading sorts the list; **Still running** shows who has not come back yet. Search/filter (incl.
  per-scan-point lists), row menu for hand check-in/out, block/unblock, remove (confirmed), new login credentials. Blocked
  runners can't log in or scan.
- Duplicates: rejected re-registrations with remove/clear.
- Exports: CSV/Excel of registrations; optional automatic Google Sheet backup per registration.

## Accounts

Volunteers / Vendors / Admins manage staff accounts (create, *New password* for a forgotten one, disable, remove; guards stop
locking out the last admin or yourself). Sessions are per-portal cookies — an admin can also be
signed in as volunteer/vendor in other tabs of the same browser simultaneously.

## Content & configuration

- **Advertisements:** rotating poster, always shown whole (below the registration form, on the start and login pages and on the
  runner's page, below the pass), per-ad destination link + duration; previews/thumbnails via the image endpoints.
- **Registration form:** date, start time, place and map link of the run (shown to runners once filled in), event name/headings, dynamic questions (built-in blood group is editable/
  hideable/reorderable like any question), bib-number visibility toggle, message text size,
  Sheet-backup settings. The start time also starts the clock for the run times.
- **Certificate:** choose one of six samples, the design made earlier in Printer, white paper, or an own picture; then click
  anything on it to change words, letters, colours, size and place, add logos, signatures, drawings and lines, choose the
  paper. *Try it with* a long or a Tamil name, *Sample PDF* shows the real thing. After **Save** runners get it at once – also
  those who have already finished. Details: TECH_SPECS §5.2.
- **Messages:** registration / check-in / check-out / duplicate / vendor-reply templates in
  EN/TA/HI with `{placeholders}`; missing languages are auto-translated server-side (once,
  stored); rendered per runner at send time and snapshotted onto notifications.
- **Scan points:** add/remove/rename/reorder points and "only after" rules (max 100).
- **Share link:** stable public URLs + QR posters for Registration/Volunteer/Admin from the
  deployment domain (no tunnel; unlimited lifetime until the event ends).
- **Scratch cards:** see vendor-scratch journey.

## Key code

`src/pages/Admin.tsx` (+ per-tab pages, e.g. `AdminCertificate.tsx`), `server/index.ts` (admin router, accounts, ads,
scratch admin), `server/logic.ts` (settings/questions/messages), `server/sheetBackup.ts`.
