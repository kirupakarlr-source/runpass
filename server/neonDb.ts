import { neon } from '@neondatabase/serverless';
import type { Schema } from './db.ts';

/**
 * Neon (Postgres) document store — used when DATABASE_URL / NEON_DATABASE_URL is set
 * (the Vercel deployment). The whole RunPass Schema is kept as one versioned JSON document,
 * which preserves the existing in-memory Db contract exactly:
 *
 *   - Reads happen from memory after an initial load (and a refresh at the start of
 *     serverless requests, see `beginRequest`).
 *   - Writes go through the same write()/writeSoon()/journal() calls the file store uses.
 *     In Neon mode journal() persists immediately (there is no background file to catch up),
 *     and writeSoon() persists promptly but coalesced.
 *
 * Concurrency: every save is a compare-and-swap on `version`. If another invocation saved
 * first, we reload + merge (append-only lists by id, participant patches by id, everything
 * else last-write-wins for scalar/settings blocks) and retry — so simultaneous registrations
 * and scans from different serverless instances are not lost. A process-local mutex serialises
 * saves within one warm instance.
 */

/**
 * Connection string, in priority order:
 *  1. DATABASE_URL / NEON_DATABASE_URL (standard Vercel<->Neon integration names)
 *  2. DB_CONN_DATABASE_URL / DB_CONN_POSTGRES_URL (prefixed integration env — e.g. when the
 *     Neon integration was connected with a custom env prefix)
 *  3. DB_CONN_DATABASE_URL_UNPOOLED / DB_CONN_POSTGRES_URL_NON_POOLING (direct, unpooled fallback)
 */
export const neonUrl = () =>
  (
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.DB_CONN_DATABASE_URL ||
    process.env.DB_CONN_POSTGRES_URL ||
    process.env.DB_CONN_DATABASE_URL_UNPOOLED ||
    process.env.DB_CONN_POSTGRES_URL_NON_POOLING ||
    ''
  ).trim();
export const neonEnabled = () => Boolean(neonUrl());

type Sql = ReturnType<typeof neon>;

const TABLE_DDL = `CREATE TABLE IF NOT EXISTS runpass_state (
  id text PRIMARY KEY,
  version bigint NOT NULL DEFAULT 0,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
)`;

const emptySchema = (): Schema => ({ participants: [], users: [], duplicates: [], advertisements: [] });

function ensureArrays(data: Schema): Schema {
  data.participants ??= [];
  data.users ??= [];
  data.duplicates ??= [];
  data.advertisements ??= [];
  return data;
}

/** Append-only lists merged by id (used when two instances saved concurrently). */
function mergeById<T extends { id?: string }>(current: T[], incoming: T[]): T[] {
  const byId = new Map<string, T>();
  for (const x of current) if (x.id) byId.set(x.id, x);
  for (const item of incoming) if (item.id && !byId.has(item.id)) byId.set(item.id, item);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of [...incoming, ...current]) {
    if (!item.id) { out.push(item); continue; }
    if (!seen.has(item.id)) { seen.add(item.id); out.push(byId.get(item.id) ?? item); }
  }
  return out;
}

/**
 * Merge a concurrently-saved document (`theirs`) with ours (`ours`, the writer):
 * our scalar/settings blocks win, append-only histories are unioned by id, and participant
 * patches from the other writer are applied field-wise onto ours.
 */
export function mergeSchemas(ours: Schema, theirs: Schema, base: Schema): Schema {
  // Deletions win: union our/their tombstones and strip those ids from every list, so a
  // stale instance holding a pre-delete snapshot can never resurrect a removed record.
  const tomb = (k: 'users' | 'advertisements' | 'participants' | 'duplicates') =>
    new Set([...(ours.tombstones?.[k] ?? []), ...(theirs.tombstones?.[k] ?? [])]);
  const drop = <T extends { id?: string }>(list: T[], dead: Set<string>) => list.filter((x) => !x.id || !dead.has(x.id));
  const merged: Schema = { ...theirs, ...ours };
  merged.tombstones = {
    users: [...tomb('users')], advertisements: [...tomb('advertisements')],
    participants: [...tomb('participants')], duplicates: [...tomb('duplicates')],
  };
  merged.participants = drop(mergeById(theirs.participants ?? [], ours.participants ?? []), tomb('participants'));
  // Apply concurrent participant field patches (e.g. a scan recorded elsewhere) onto ours.
  const oursById = new Map(merged.participants.map((p) => [p.id, p]));
  for (const tp of theirs.participants ?? []) {
    const op = oursById.get(tp.id);
    if (!op) continue;
    const bp = (base.participants ?? []).find((p) => p.id === tp.id);
    for (const [k, v] of Object.entries(tp)) {
      if (JSON.stringify((bp as any)?.[k]) !== JSON.stringify(v) && JSON.stringify((op as any)?.[k]) === JSON.stringify((bp as any)?.[k])) {
        (op as any)[k] = v;
      }
    }
  }
  merged.users = drop(mergeById(theirs.users ?? [], ours.users ?? []), tomb('users'));
  merged.duplicates = drop(mergeById(theirs.duplicates ?? [], ours.duplicates ?? []), tomb('duplicates'));
  merged.advertisements = drop(mergeById(theirs.advertisements ?? [], ours.advertisements ?? []), tomb('advertisements'));
  merged.orders = mergeById(theirs.orders ?? [], ours.orders ?? []);
  merged.transactions = mergeById(theirs.transactions ?? [], ours.transactions ?? []);
  merged.printJobs = mergeById(theirs.printJobs ?? [], ours.printJobs ?? []);
  return merged;
}

export async function openNeonDb() {
  const url = neonUrl();
  if (!url) throw new Error('No Neon connection string found (checked DATABASE_URL, NEON_DATABASE_URL, DB_CONN_DATABASE_URL, DB_CONN_POSTGRES_URL). In Vercel: Storage → Neon → Connect to Project, then Redeploy.');
  const sql: Sql = neon(url);
  await sql.query(TABLE_DDL);

  const load = async (): Promise<{ state: Schema; version: number }> => {
    const rows = (await sql`SELECT version, state FROM runpass_state WHERE id = 'main'`) as Array<{ version: number | string; state: Schema }>;
    if (!rows.length) return { state: emptySchema(), version: 0 };
    return { state: ensureArrays(rows[0].state as Schema), version: Number(rows[0].version) };
  };

  const initial = await load();
  let data: Schema = ensureArrays(initial.state);
  let version = initial.version;
  let rev = 0;
  // Deep snapshot of what we last persisted/loaded, for merge bases.
  let persisted = JSON.stringify(data) as string;
  let inFlight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  let soon: ReturnType<typeof setTimeout> | null = null;

  const persist = async (): Promise<void> => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const payload = JSON.stringify(data);
      if (payload === persisted && attempt === 0) {
        // Nothing changed since the last load/save.
        if (version !== 0) return;
      }
      const base = JSON.parse(persisted) as Schema;
      const rows = (await sql`
        UPDATE runpass_state
           SET version = version + 1, state = ${payload}::jsonb, updated_at = now()
         WHERE id = 'main' AND version = ${version}
        RETURNING version`) as Array<{ version: number | string }>;
      if (rows.length) {
        version = Number(rows[0].version);
        persisted = payload;
        return;
      }
      // Someone else saved first (or the row does not exist yet): create, or reload + merge + retry.
      const current = await load();
      if (current.version === 0) {
        await sql`
          INSERT INTO runpass_state (id, version, state) VALUES ('main', 1, ${payload}::jsonb)
          ON CONFLICT (id) DO NOTHING`;
        const after = await load();
        version = after.version;
        persisted = JSON.stringify(after.state);
        if (after.version !== 0) {
          data = mergeSchemas(data, after.state, base);
          continue; // persist the merged result
        }
        persisted = payload;
        return;
      }
      version = current.version;
      data = mergeSchemas(data, current.state, base);
      persisted = JSON.stringify(current.state);
    }
    throw new Error('[neon] could not save state after retries (concurrent writers)');
  };

  const write = (): Promise<void> => {
    rev++;
    if (!inFlight) {
      inFlight = persist().finally(() => { inFlight = null; });
      return inFlight;
    }
    queued ??= inFlight.then(() => { queued = null; return write(); }, () => { queued = null; return write(); });
    return queued;
  };

  const writeSoon = () => {
    rev++;
    soon ??= setTimeout(() => {
      soon = null;
      write().catch((e) => console.error('[neon] background save failed', e));
    }, 250);
    if (typeof soon === 'object' && soon && 'unref' in soon) (soon as { unref: () => void }).unref();
  };

  /** Journal writes in Neon mode are durable immediately (same promise callers already await). */
  const journal = async (entry: unknown): Promise<void> => {
    rev++;
    // The file store needs the full participant object in `add` to rebuild state after a crash;
    // Neon already holds the in-memory object, so persist the document directly.
    void entry;
    await write();
  };

  const flushNow = async (): Promise<void> => {
    if (soon) { clearTimeout(soon); soon = null; }
    await write();
  };

  /**
   * Serverless request boundary: pull the latest document before handling a request when this
   * warm instance is stale, so reads cross-check into other invocations' writes. Cheap no-op
   * when nothing changed locally and version matches (one SELECT per request).
   */
  // Quota guard: checking the version only (no document body) plus a short cache means the
  // 1.5s client revision polls cost a tiny indexed SELECT, not a full multi-MB document pull —
  // the difference between surviving on Neon free tier and burning its compute quota.
  let lastCheckAt = 0;
  const CHECK_TTL_MS = Number(process.env.NEON_CHECK_TTL_MS ?? 4000);
  const beginRequest = async (): Promise<void> => {
    if (inFlight) { try { await inFlight; } catch { /* surfaced by the request itself */ } }
    const now = Date.now();
    if (now - lastCheckAt < CHECK_TTL_MS && version !== 0) return; // warm + fresh enough
    lastCheckAt = now;
    const rows = (await sql`SELECT version FROM runpass_state WHERE id = 'main'`) as Array<{ version: number | string }>;
    const remoteVersion = rows.length ? Number(rows[0].version) : 0;
    if (remoteVersion === version) return;
    // Changed elsewhere: pull the full document, merge, re-baseline (version+persisted together).
    const current = await load();
    if (JSON.stringify(data) === persisted) {
      data = current.state;
      persisted = JSON.stringify(current.state);
      version = current.version;
    } else {
      const base = JSON.parse(persisted) as Schema;
      data = mergeSchemas(data, current.state, base);
      persisted = JSON.stringify(current.state);
      version = current.version;
      await persist();
    }
  };

  const out = Object.assign({ data }, { write, writeSoon, journal, flushNow, beginRequest, rev: 0, backend: 'neon' as const });
  Object.defineProperty(out, 'rev', { get: () => rev });
  Object.defineProperty(out, 'data', { get: () => data, set: (v: Schema) => { data = ensureArrays(v); } });
  return out;
}

export type NeonDb = Awaited<ReturnType<typeof openNeonDb>>;
