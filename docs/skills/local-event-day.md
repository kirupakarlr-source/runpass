# Skill: local event-day run (Mac mode)

Use when running the marathon from the organiser's Mac instead of / alongside the hosted site.

## Before the event

1. `git pull && npm install && npm run build` on the event Mac; confirm `.env` has a strong
   `JWT_SECRET` and your real admin account (seeded accounts disabled/replaced).
2. Back up `data/` (skills/backup-restore.md) — this folder *is* the database locally.
3. Charge/AC-power the Mac, disable sleep/screensaver lockout, join the venue Wi-Fi, note the
   printed phone-link URLs from startup (or `<mac-name>.local:5443`).
4. Connect printers in Admin → Printer (agent runs under the supervisor); send test prints for
   bib and certificate; confirm the certificate design + cursive name preview matches.
5. Create volunteer/vendor accounts; brief volunteers with the scan-colour meanings
   (green done / amber already / red problem) — every scan must flash before they move on.

## Running

```bash
node scripts/app.mjs     # supervisor: API :4000, phone HTTPS :5443, printer agent, restarts children
```

- Phones join the same Wi-Fi and open the printed HTTPS link (accept the cert warning once).
- **Stop the whole supervisor** before hand-editing `data/db.json`; a running API will
  overwrite manual edits on its next save.
- If the API dies, the supervisor restarts it; journal replay recovers registrations/scans.
  If the Mac itself dies, restart the supervisor — data resumes from `db.json` + journals.

## After the event

1. Stop the supervisor cleanly (it flushes on SIGINT/SIGTERM).
2. Export registrations (Admin → CSV) and copy the whole `data/` folder to the backup drive/cloud.
3. Optionally sync data to hosted: the print/agent keys and templates under `data/` are
   machine-local — hosted designs are managed in Admin → Printer (see skills/backup-restore.md).
