# Journey: admin operations

**Actors:** admin. **Entry:** `/admin`. Tabs: Registrations, Duplicates, Reg form, Messages,
Printer, Scan points, Volunteers, Vendors, Admin reg, Share link, Scratch cards, Advertisements.

## Dashboard & lists

- Totals tiles (Registered + one per scan point) and the Registrations/Duplicates lists refresh
  automatically every 5 seconds with ETag-conditional fetches (304 = free) plus instant
  revision-driven updates; manual **Refresh** forces a full fetch. Row badges (T-shirt/
  certificate/scan points) flip optimistically after hand-actions and reconcile on refresh.
- Registrations: search/filter (incl. per-scan-point lists), row menu for hand check-in/out,
  block/unblock, remove (confirmed), new login credentials. Blocked runners can't log in or scan.
- Duplicates: rejected re-registrations with remove/clear.
- Exports: CSV/Excel of registrations; optional automatic Google Sheet backup per registration.

## Accounts

Volunteers / Vendors / Admins tabs manage staff accounts (create, disable, remove; guards stop
locking out the last admin or yourself). Sessions are per-portal cookies — an admin can also be
signed in as volunteer/vendor in other tabs of the same browser simultaneously.

## Content & configuration

- **Advertisements:** rotating banner (in-flow in the registration form and on runner/volunteer
  pages), per-ad destination link + duration; previews/thumbnails via the image endpoints.
- **Reg form:** event name/headings, dynamic questions (built-in blood group is editable/
  hideable/reorderable like any question), bib-number visibility toggle, message text size,
  certificate logo, Sheet-backup settings.
- **Messages:** registration / check-in / check-out / duplicate / vendor-reply templates in
  EN/TA/HI with `{placeholders}`; missing languages are auto-translated server-side (once,
  stored); rendered per runner at send time and snapshotted onto notifications.
- **Scan points:** add/remove/rename/reorder points and "only after" rules (max 100).
- **Share link:** stable public URLs + QR posters for Registration/Volunteer/Admin from the
  deployment domain (no tunnel; unlimited lifetime until the event ends).
- **Scratch cards:** see vendor-scratch journey.

## Key code

`src/pages/Admin.tsx` (+ per-tab pages), `server/index.ts` (admin router, accounts, ads,
scratch admin), `server/logic.ts` (settings/questions/messages), `server/sheetBackup.ts`.
