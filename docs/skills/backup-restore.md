# Skill: backup & restore

> Supabase **free** has no automatic backups/PITR. Local mode's backup is the `data/` folder.
> Take a backup before the event, before any schema-touching deploy, and after it.

## Local mode (Mac)

Backup = copy the folder (stop the supervisor first so files are settled):

```bash
# from the runpass/ checkout, supervisor stopped:
cp -R data data-backup-YYYYMMDD-HHMM
```

Restore: replace `data/` with the copy and start the supervisor. The API replays any
`db.json.journal.*` files newer than `db.json` on boot — keep them with the backup.

## Hosted mode (Supabase + Blob)

State lives in the `runpass_state` row (one JSONB document) + Blob objects.

1. **Document export:** Supabase dashboard → Table Editor → `runpass_state` → export the row
   as JSON/CSV (or SQL editor: `SELECT state FROM runpass_state WHERE id='main'`). Save with a
   timestamped filename outside the repo.
2. **App-level export:** Admin → Registrations → CSV/Excel export (participants) — a human-
   readable copy, not a full restore source.
3. **Blob images:** the Blob store contents (ads/scratch/products/print designs). For a full
   restore alongside the document, download the store's objects (Vercel dashboard) — the
   document references them by URL, so restore the store first, then the document.

Restore hosted: unpause project if needed → import the document row (Table Editor/SQL upsert
onto `runpass_state`, bumping nothing else — the app CAS-increments `version` from whatever it
finds) → redeploy/promote if code changed → smoke-check logins and one scan.

## What a backup does NOT include

- `.env` values (recreate from the dashboards), Vercel/Supabase account settings,
  printer-agent keypair pairing (regenerate in Admin → Printer if the agent machine changes),
  and push subscriptions (runner devices re-subscribe naturally).
