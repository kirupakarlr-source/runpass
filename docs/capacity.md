# Capacity: 2,000 registrations in 30 minutes (Vercel + Supabase)

**Verdict up front: the free tiers are feasible for a single 2,000-runner event — with the
event-day settings in §5.** The binding constraints are *polling volume* (Vercel invocations)
and *cross-instance document reloads* (Supabase egress), not registrations writes or storage.
All limits below were researched in Dec 2026; recheck pricing pages before relying on them.

## 1. How Vercel + Supabase manage the data

- **Vercel** serves the static SPA from its CDN and runs `api/index.ts` as a serverless
  function. Warm instances cache the whole application document in memory. Every request first
  runs `beginRequest()`: a **version-only** `SELECT` (TTL-cached per instance), reloading the
  full JSONB document only when its version changed.
- **Supabase Postgres** holds one row (`runpass_state`, ~4–5 MB at 2,000 runners). Writes are
  compare-and-swap on `version`: update the whole JSONB, or reload + merge + retry (tombstones
  stop deleted rows resurrecting). Images live in **private Vercel Blob**; browsers fetch via
  short-lived presigned URLs directly from the store (no function bandwidth).
- **Live updates** without SSE: clients poll an ETag'd `/api/revision` (304 when unchanged);
  admin lists add conditional (ETag) fetches every 5s.

## 2. Load model (assumptions)

| Assumption | Value |
|---|---|
| Completed registrations | 2,000 in 30 min = 1.11/s avg (bursts ×3–5 at desk opening) |
| Page visitors (incl. abandoners) | ~2,200 |
| Per runner | 1 register, 1 login, 1 check-in scan, 1 check-out scan, ~25% scratch reveal, ~10% order |
| `/me` open time | 15 min average (sensitivity: 60 min hostile case below) |
| Hosted document size at 2,000 | ~4.5 MB (benchmarked: synthetic 2,000-participant doc 6.65 MB **including** local base64 settings; hosted excludes images ≈ 4–5 MB; `JSON.stringify` ≈ 40 ms) |
| Persists (whole-doc writes) | ~7,500 (2,000 registrations + ~4,000 scans + ~1,500 misc; bulk scans coalesce to 1 per batch) |

## 3. Vercel Hobby budget (free: 1M invocations/mo, 100 GB transfer, 4 CPU-hours, 360 GB-hrs memory; hard caps, no overage)

| Call class | Estimate |
|---|---|
| Boot calls (event + ads) | 2,200 × 2 = 4,400 |
| Register / login / me | ~6,000 |
| Scans (batch-coalesced) | ≤ 4,000 |
| Scratch reveal + orders | ~1,500 |
| Runner 60 s safety refetch | ~30,000 |
| Admin/vendor polling (few tabs) | ~15,000 |
| **Revision polls — typical** (10 s visible, 30 s hidden pause, shipped in code) | ~85,000 |
| **Revision polls — hostile** (every phone staring at `/me` for 60 min) | ~720,000 (was 1.44M at the old 5 s interval, *before* the hidden-tab pause existed) |
| **Total** | **~150k typical · ~770k hostile — under the 1M cap** |

CPU ≈ polls (770k × ~3 ms ≈ 0.7 h) + writes (7,500 × ~50 ms ≈ 0.1 h) + hashing/lists ≈ **<1.5 h of 4 h** ✓.
Transfer: tiny responses dominate; images bypass functions (presigned) ≈ well under 100 GB ✓.

## 4. Supabase Free budget (free: 500 MB database, 5 GB egress + 5 GB cached egress, 1 GB storage, shared compute, pauses after 7 idle days, no automatic backups)

| Item | Estimate | Limit | Fit |
|---|---|---|---|
| Database size | doc ~5 MB + versions/vacuum headroom <100 MB | 500 MB | ✓ |
| Write volume into Postgres | 7,500 persists × ~2.5 MB avg ≈ 19 GB over 30 min (~10 MB/s) | — (IO watch item) | ✓ with CAS-retry latency at bursts |
| Egress: version checks | ~500k × ~0.1 KB ≈ 0.05 GB | 5 GB | ✓ |
| Egress: full document reloads | instances × (1,800 s ÷ TTL) × ~2.5 MB. **TTL 4 s (default): ~11 GB ✗ · TTL 30 s (recommended): ~1.5 GB ✓** | 5 GB (+5 cached) | ⚠️→✓ with §5 |

The reload term is the one to manage: every warm instance re-reads the whole document after its
TTL expires if the version moved. Raising `POSTGRES_CHECK_TTL_MS` to 30000 for the event divides
that egress by ~7×. Trade-off: another instance's writes can take ≤30 s to appear in *this*
instance's lists (scans themselves are always applied atomically server-side; admin's own 5 s
conditional refresh then converges).

## 5. Event-day settings (free tier)

1. **Unpause the Supabase project that morning** (free projects pause after 1 week idle) and
   open the app once to wake compute.
2. **Set `POSTGRES_CHECK_TTL_MS=30000`** in Vercel env and redeploy.
3. Take a backup first (skills/backup-restore.md) — free has no PITR.
4. Keep the Supabase usage (egress) and Vercel usage dashboards open; if egress climbs past
   ~4 GB, raise the TTL to 60000 (redeploy) — registration flow itself is unaffected.
5. Runners normally save their QR and pocket the phone; the shipped hidden-tab poll pause
   (30 s) keeps idle phones cheap.

## 5b. Many desks at once (measured)

One document means one save at a time; servers that collide merge and try again. Simulated with an in-memory copy of the
table and ~100 ms per whole-document round trip, each desk scanning about once a second for 25 s:

| Servers · desks | Not saved | Answer time, median · slowest |
|---|---|---|
| 2 · 4 | 0 % | 0.26 s · 0.6 s |
| 5 · 10 | 0 % (18 % with the 4 tries it had before) | 0.6 s · 3.2 s |
| 8 · 16 | 1.7 % – the desk is told to scan again | 1.2 s · 5.9 s |

So the limit is about **6–7 saves a second**, whatever the number of desks. Ten desks scanning flat out is fine; for more,
use the *list of codes* mode (one save for the whole list) or §7.

## 6. When to pay

Upgrade when any trigger appears — **Supabase Pro (~$25/mo)** first for egress/compute/backups,
**Vercel Pro (~$20/mo)** if invocation counts approach the cap (Hobby caps are hard stops, not
overages — an exhausted quota mid-event means the API stops answering):

- >2,000–3,000 runners, multi-day events, or registrations spread over weeks (polls accumulate).
- Observed egress >4 GB, or registration latency repeatedly >2–3 s at bursts (CAS contention on
  shared compute).
- The event is one-shot and critical: one month of Pro on both is cheap insurance against the
  hard-cap cliff and the 7-day pause.

## 7. Scale-out path (if ever needed)

Normalise the document: a real `participants` table (indexed `barcode`/`phone`/`printNumber`)
with per-row writes/reads — the `Db` contract in `server/db.ts`/`postgresDb.ts` is the seam.
At marathon scale (2,000) this is unnecessary; the document model + mitigations above fit free
tiers with headroom. Local Mac mode (deployment-local.md) removes cloud quotas entirely and is
the fallback for very large single-day events on venue Wi-Fi.
