# RunPass documentation

Operational and architectural documentation for RunPass. The deep technical spec remains
[`TECH_SPECS.md`](../TECH_SPECS.md); these guides are the day-to-day companions (setup, flows,
runbooks, capacity). **No secret values belong in any `.md` file** — settings are referenced by
env-var name only (see [memory.md](memory.md)).

## Start here

| Document | What it covers |
|---|---|
| [deployment-local.md](deployment-local.md) | Run everything on the organiser's Mac, from install to event-day supervisor |
| [deployment-vercel.md](deployment-vercel.md) | Hosted setup from scratch: Supabase Postgres + Vercel Blob + Vercel project, env vars, first deploy, updates/rollback |
| [architecture.md](architecture.md) | Components, server "controllers", the database model (tables), external services |
| [memory.md](memory.md) | Project memory: key decisions, invariants, gotchas, where secrets live |
| [capacity.md](capacity.md) | Feasibility + full calculations for 2,000 registrations in 30 minutes on Vercel/Supabase free tiers |

## User journeys (application flows)

- [journeys/registration.md](journeys/registration.md) — public form → credentials → duplicates
- [journeys/runner-day.md](journeys/runner-day.md) — runner login, QR/bib/certificate, scratch cards, messages
- [journeys/volunteer-scanning.md](journeys/volunteer-scanning.md) — check-in/out scanning, scan points, bulk mode
- [journeys/vendor-scratch.md](journeys/vendor-scratch.md) — scratch products, Cash-on-Delivery orders, WhatsApp replies
- [journeys/printing.md](journeys/printing.md) — bib/certificate templates, printer agent, test prints
- [journeys/admin-operations.md](journeys/admin-operations.md) — dashboard, accounts, ads, messages/i18n, share link, exports

## Skills (runbooks)

Step-by-step procedures for recurring operations:

- [skills/deploy-vercel.md](skills/deploy-vercel.md) — ship an update / first deploy / rollback
- [skills/local-event-day.md](skills/local-event-day.md) — run the Mac mode on the day (supervisor, phone link, printer agent)
- [skills/backup-restore.md](skills/backup-restore.md) — back up and restore (hosted + local)
- [skills/troubleshooting.md](skills/troubleshooting.md) — symptom → cause → fix table

## Conventions used in these docs

- **Components** = frontend pages/components and backend modules (see architecture.md).
- **Controllers** = the Express modules that own each API area (`server/index.ts`, `runner.ts`,
  `print.ts`, `vendor.ts`, `logic.ts` …).
- **Journeys** = end-to-end user flows across pages and APIs.
- **Tables** = the hosted Postgres table plus the JSON entities inside it, and their local-file
  equivalents (architecture.md § Database model).
- Sizes/limits quoted for Vercel/Supabase were researched in Dec 2026 — recheck the pricing pages
  before relying on them for a future event.
