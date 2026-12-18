# AGENTS.md — working rules for this repo

## Read first
- `TECH_SPECS.md` is the architecture/setup source of truth (processes, ports, storage, Cloudflare,
  Vercel limits, env vars). Read the relevant section before changing code.
- `docs/` holds the operational guides: deployment (local + Vercel, from DB setup), user journeys,
  architecture/memory, skills (runbooks), and the capacity/free-tier analysis. Keep them current
  with the same changes that update `TECH_SPECS.md`. **Never put secret values in any `.md`** —
  reference settings by env-var name only (see `docs/memory.md`).

## Keep the spec current (standing rule)
- Whenever you make **any** change that affects architecture, routes, storage/files, env vars,
  external services (Cloudflare, Vercel, Sheet backup, Web Push, translators, printers),
  deployment, auth, or data flow: **update `TECH_SPECS.md` in the same commit**.
- Pure UI/copy tweaks that change visible behaviour (new fields, toggles, placements) also belong
  in the spec’s flow/feature notes.

## Never commit
- `.env`, `data/` (db.json, journal files, keys, share token, templates, logs, backups),
  `node_modules/`, `dist/`, `bin/` (cloudflared binary), `screenshots/`, `test-results/`.
- These are enforced by `.gitignore`; double-check `git status` before committing.

## Repo layout & GitHub sync
- Local monorepo: the organiser's QR checkout — this app lives in `runpass/`.
- GitHub: `kirupakarlr-source/runpass` — the `runpass/` **contents at the repo root**.
- To publish: commit in the QR repo (only `runpass/` paths), then push the subtree to GitHub
  (clone the GitHub repo to a temp dir, overlay `git archive HEAD runpass` stripped of the prefix,
  commit, push `main`). Never push the whole QR history to the runpass repo.

## Verify before pushing
- `npm run typecheck`, `npm run build`, and the relevant Playwright suites
  (`npx playwright test tests/<area>.spec.ts`). Tests use an isolated DB/ports — never point them
  at live `data/db.json`.
