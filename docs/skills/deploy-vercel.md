# Skill: deploy / update / rollback on Vercel

Use for every hosted release. (First-time setup: [deployment-vercel.md](../deployment-vercel.md).)

## Update

1. In the QR monorepo: commit only `runpass/` paths; run `npm run typecheck`, `npm run build`,
   and the relevant Playwright suites.
2. Sync to the GitHub deploy repo (contents at its root): clone it to a temp dir, overlay
   `git archive HEAD runpass` stripped of the `runpass/` prefix, commit, push `main`.
   Never push monorepo history to the deploy repo (see AGENTS.md).
3. Vercel auto-builds on push. Watch the deployment; confirm the new commit is live.
4. Smoke-check on the production URL: `/register` loads; admin login; Registration list loads;
   Printer certificate preview renders; a volunteer scan works.

## Rollback

Vercel → Project → Deployments → **Promote** the previous good deployment (instant; no rebuild).
Data is unaffected (same Supabase document; schema changes in RunPass are forward-compatible
field-fills — see TECH_SPECS).

## Environment changes

Vercel env vars apply to **new deployments**: after changing any variable
(Settings → Environment Variables), redeploy (Deployments → ⋯ → Redeploy) or push a commit.

## Event-day checklist (hosted)

- [ ] Supabase project **unpaused** (free projects pause after 1 week idle) — do this the
      morning of the event and open the app once to wake compute.
- [ ] `POSTGRES_CHECK_TTL_MS=30000` set and redeployed (egress control — see capacity.md).
- [ ] Backup taken (skills/backup-restore.md).
- [ ] Supabase usage + Vercel usage dashboards open on a second screen.
