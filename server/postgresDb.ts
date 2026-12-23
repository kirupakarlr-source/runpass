import pg from 'pg';
import type { Schema } from './db.ts';

/**
 * Supabase Postgres document store (hosted mode) — replaces the old Neon store.
 *
 * Drop-in replacement for neonDb.ts: same single-row `runpass_state` JSONB document
 * (id/version/state/updated_at), same CAS-on-version saves, same merge + tombstone
 * semantics, same in-memory Db contract (data/write/writeSoon/journal/flushNow/
 * beginRequest/rev). Only the transport changes: `pg` over the Supabase pooler
 * (PgBouncer, transaction mode) instead of Neon's HTTP driver.
 *
 * Connection URL, in priority order:
 *  1. DATABASE_URL (Supabase pooler string from Vercel env / Supabase dashboard)
 *  2. SUPABASE_DATABASE_URL / POSTGRES_URL (common integration names)
 *  3. DB_CONN_DATABASE_URL / DB_CONN_POSTGRES_URL (prefixed integration env, legacy Neon setup)
 *  4. *_UNPOOLED / *_NON_POOLING direct fallbacks
 *
 * The pooler URL is strongly recommended on Vercel: serverless functions open short-lived
 * connections and PgBouncer in transaction mode multiplexes them safely.
 */

/**
 * Supabase-first precedence. The Vercel Supabase integration injects POSTGRES_URL /
 * SUPABASE_* names; a leftover Neon integration may still expose DATABASE_URL /
 * DB_CONN_* pointing at Neon — those must never win over an explicit Supabase URL.
 * Classification is by hostname so stale Neon vars are ignored once Supabase is connected.
 */
const URL_KEYS = [
  'SUPABASE_DATABASE_URL', 'POSTGRES_URL',
  'DATABASE_URL',
  'DB_CONN_SUPABASE_DATABASE_URL', 'DB_CONN_POSTGRES_URL',
  'DB_CONN_DATABASE_URL',
  'NEON_DATABASE_URL',
  'DB_CONN_DATABASE_URL_UNPOOLED', 'DB_CONN_POSTGRES_URL_NON_POOLING',
] as const;

function hostOf(raw: string): string {
  try { return new URL(raw.replace(/^postgres(ql)?:\/\//, 'http://')).hostname; } catch { return ''; }
}
const isSupabaseHost = (h: string) => /(^|\.)supabase\.(com|co)$/.test(h) || h.includes('.pooler.supabase.');
const isNeonHost = (h: string) => h.includes('neon.tech') || h.includes('neon.build');

export function resolvePostgresUrl(): { url: string; source: string; provider: 'supabase' | 'neon' | 'other' | 'none' } {
  const found: Array<{ key: string; url: string; host: string }> = [];
  for (const key of URL_KEYS) {
    const v = (process.env[key] || '').trim();
    if (v) found.push({ key, url: v, host: hostOf(v) });
  }
  // 1) Supabase-hosted URL wins regardless of key name.
  const supa = found.find((f) => isSupabaseHost(f.host));
  if (supa) return { url: supa.url, source: supa.key, provider: 'supabase' };
  // 2) Otherwise first set URL in priority order (local dev / direct Postgres / legacy Neon).
  const first = found[0];
  if (first) return { url: first.url, source: first.key, provider: isNeonHost(first.host) ? 'neon' : 'other' };
  return { url: '', source: '', provider: 'none' };
}

export const postgresUrl = () => resolvePostgresUrl().url;
export const postgresEnabled = () => Boolean(postgresUrl());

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

const isPlainObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const jsonEq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Three-way merge for scalar/settings blocks (print, settings, messages): a key only WE
 * changed wins for us, a key only THEY changed wins for them, both-changed scalars go to the
 * writer. Without this, any write from a stale instance (lease expiry, a login timestamp)
 * overwrote the whole block with its outdated copy — e.g. a certificate paper switched to
 * landscape on one instance silently reverted to portrait when another instance next saved.
 */
function mergeThreeWay(ours: unknown, theirs: unknown, base: unknown): unknown {
  if (jsonEq(ours, theirs)) return ours;
  if (jsonEq(base, ours)) return theirs; // only they changed it
  if (jsonEq(base, theirs)) return ours; // only we changed it
  if (isPlainObj(ours) && isPlainObj(theirs)) {
    const b: Record<string, unknown> = isPlainObj(base) ? base : {};
    const out: Record<string, unknown> = { ...theirs };
    for (const k of new Set([...Object.keys(ours), ...Object.keys(theirs)])) out[k] = mergeThreeWay(ours[k], theirs[k], b[k]);
    return out;
  }
  return ours; // both changed a scalar/array: writer wins (as before)
}

/**
 * Merge a concurrently-saved document (`theirs`) with ours (`ours`, the writer):
 * scalar/settings blocks three-way merge (see above), append-only histories are unioned by id,
 * participant patches from the other writer are applied field-wise, and tombstoned ids are
 * stripped from every list so a stale instance can never resurrect a deleted record.
 */
export function mergeSchemas(ours: Schema, theirs: Schema, base: Schema): Schema {
  const tomb = (k: 'users' | 'advertisements' | 'participants' | 'duplicates') =>
    new Set([...(ours.tombstones?.[k] ?? []), ...(theirs.tombstones?.[k] ?? [])]);
  const drop = <T extends { id?: string }>(list: T[], dead: Set<string>) => list.filter((x) => !x.id || !dead.has(x.id));
  const merged: Schema = { ...theirs, ...ours };
  merged.tombstones = {
    users: [...tomb('users')], advertisements: [...tomb('advertisements')],
    participants: [...tomb('participants')], duplicates: [...tomb('duplicates')],
  };
  merged.participants = drop(mergeById(theirs.participants ?? [], ours.participants ?? []), tomb('participants'));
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
  merged.print = mergeThreeWay(ours.print, theirs.print, base.print) as Schema['print'];
  merged.settings = mergeThreeWay(ours.settings, theirs.settings, base.settings) as Schema['settings'];
  merged.messages = mergeThreeWay(ours.messages, theirs.messages, base.messages) as Schema['messages'];
  return merged;
}

export async function openPostgresDb() {
  const url = postgresUrl();
  if (!url) throw new Error('No Postgres connection string found (checked DATABASE_URL, SUPABASE_DATABASE_URL, POSTGRES_URL, DB_CONN_DATABASE_URL, DB_CONN_POSTGRES_URL). In Vercel: Storage → Supabase (connect the project), or set DATABASE_URL manually, then Redeploy.');
  // TLS for the Supabase pooler: its PgBouncer endpoint presents a chain that fails
  // verification against Node's bundled roots in serverless runtimes
  // ("self-signed certificate in certificate chain"). The pooler connection itself is
  // authenticated by credentials + TLS encryption; for non-local hosts we therefore
  // accept the chain (rejectUnauthorized: false) — same posture as most serverless
  // Postgres clients — while keeping full verification for local/plain connections.
  // Override with PG_SSL_REJECT_UNAUTHORIZED=1 to force strict verification.
  const isLocal = url.includes('localhost') || url.includes('127.0.0.1');
  const strictTls = process.env.PG_SSL_REJECT_UNAUTHORIZED === '1';
  const resolved = resolvePostgresUrl();
  console.log(`[postgres] provider=${resolved.provider} source=${resolved.source || '(none)'} ssl=${isLocal ? 'off (local)' : strictTls ? 'strict' : 'pooler-accept'}`);
  // Strip sslmode from the URL: `pg` lets sslmode override the explicit `ssl` option below,
  // which re-enabled strict verification and failed against the Supabase pooler chain
  // ("self-signed certificate in certificate chain") despite rejectUnauthorized:false.
  const cleanUrl = (() => {
    try {
      const u = new URL(url.replace(/^postgres(ql)?:\/\//, 'http://'));
      u.searchParams.delete('sslmode');
      u.searchParams.delete('ssl');
      return url.replace(/^postgres(ql)?:\/\//, 'http://').split('?')[0] + (u.search ? `?${u.searchParams.toString()}` : '');
    } catch { return url; }
  })();
  const pool = new pg.Pool({
    connectionString: cleanUrl.startsWith('http://') ? cleanUrl.replace(/^http:\/\//, 'postgres://') : cleanUrl,
    ssl: isLocal ? false : { rejectUnauthorized: strictTls },
    max: Number(process.env.PG_POOL_MAX ?? (process.env.VERCEL ? 3 : 10)),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on('error', (e) => console.error('[postgres] pool error (kept running):', e));
  try {
    const u = new URL(url.replace(/^postgres(ql)?:\/\//, 'http://'));
    console.log(`[postgres] target host=${u.hostname} port=${u.port || 5432} ssl=${isLocal ? 'off' : strictTls ? 'strict' : 'pooler-accept'}`);
  } catch { console.log('[postgres] target host=(unparsable URL)'); }
  await pool.query(TABLE_DDL);

  const isoOf = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ''));

  const load = async (): Promise<{ state: Schema; version: number; updatedAt: string }> => {
    const { rows } = await pool.query<{ version: number | string; state: Schema; updated_at?: string | Date }>(
      `SELECT version, state, updated_at FROM runpass_state WHERE id = 'main'`,
    );
    if (!rows.length) return { state: emptySchema(), version: 0, updatedAt: '' };
    return { state: ensureArrays(rows[0].state as Schema), version: Number(rows[0].version), updatedAt: isoOf(rows[0].updated_at) };
  };

  const initial = await load();
  let data: Schema = ensureArrays(initial.state);
  /** updated_at of the snapshot we hold: any content change bumps it (persist sets now()),
   *  so comparing it heals the rare case of instances diverging at the same version. */
  let seenUpdatedAt = initial.updatedAt;
  /**
   * Replace the document's CONTENTS in place — never rebind `data`. Modules that captured
   * `db.data` once at startup (print.ts) hold this exact object reference; rebinding on reload
   * orphaned them on a stale snapshot forever (their writes went to the orphan while persists
   * serialized the new object — the "landscape reverts to portrait" divergence bug).
   */
  const adopt = (state: Schema): void => {
    const next = ensureArrays(state);
    const target = data as unknown as Record<string, unknown>;
    for (const k of Object.keys(target)) delete target[k];
    Object.assign(target, next);
  };
  let version = initial.version;
  let rev = 0;
  let persisted = JSON.stringify(data) as string;
  let inFlight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  let soon: ReturnType<typeof setTimeout> | null = null;

  const persist = async (): Promise<void> => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const payload = JSON.stringify(data);
      if (payload === persisted && attempt === 0) {
        if (version !== 0) return;
      }
      const base = JSON.parse(persisted) as Schema;
      const { rows } = await pool.query<{ version: number | string; updated_at?: string | Date }>(
        `UPDATE runpass_state
            SET version = version + 1, state = $1::jsonb, updated_at = now()
          WHERE id = 'main' AND version = $2
          RETURNING version, updated_at`,
        [payload, version],
      );
      if (rows.length) {
        version = Number(rows[0].version);
        seenUpdatedAt = isoOf(rows[0].updated_at);
        persisted = payload;
        return;
      }
      const current = await load();
      if (current.version === 0) {
        await pool.query(
          `INSERT INTO runpass_state (id, version, state) VALUES ('main', 1, $1::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [payload],
        );
        const after = await load();
        version = after.version;
        seenUpdatedAt = after.updatedAt;
        persisted = JSON.stringify(after.state);
        if (after.version !== 0) {
          adopt(mergeSchemas(data, after.state, base));
          continue;
        }
        persisted = payload;
        return;
      }
      version = current.version;
      seenUpdatedAt = current.updatedAt;
      adopt(mergeSchemas(data, current.state, base));
      persisted = JSON.stringify(current.state);
    }
    throw new Error('[postgres] could not save state after retries (concurrent writers)');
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
      write().catch((e) => console.error('[postgres] background save failed', e));
    }, 250);
    if (typeof soon === 'object' && soon && 'unref' in soon) (soon as { unref: () => void }).unref();
  };

  /**
   * Journal writes persist immediately by default (a single scan must be durable before its
   * response returns). Bulk scans pass { defer: true }: their many journal calls coalesce into
   * the debounced writeSoon persist, and scanBatch ends with one flushNow() — one whole-document
   * CAS write per batch instead of one per code. (The in-memory object is the source of truth
   * while a batch is in flight; flushNow makes it durable before the batch responds.)
   */
  const journal = async (_entry: unknown, opts?: { defer?: boolean }): Promise<void> => {
    void _entry;
    if (opts?.defer) {
      writeSoon();
      return;
    }
    rev++;
    await write();
  };

  const flushNow = async (): Promise<void> => {
    if (soon) { clearTimeout(soon); soon = null; }
    await write();
  };

  // Quota guard (kept from the Neon era, still wise on Supabase): version-only check +
  // short cache instead of pulling the full document on every request.
  let lastCheckAt = 0;
  const CHECK_TTL_MS = Number(process.env.POSTGRES_CHECK_TTL_MS ?? process.env.NEON_CHECK_TTL_MS ?? 4000);
  const beginRequest = async (): Promise<void> => {
    if (inFlight) { try { await inFlight; } catch { /* surfaced by the request itself */ } }
    const now = Date.now();
    if (now - lastCheckAt < CHECK_TTL_MS && version !== 0) return;
    lastCheckAt = now;
    const { rows } = await pool.query<{ version: number | string; updated_at?: string | Date }>(
      `SELECT version, updated_at FROM runpass_state WHERE id = 'main'`,
    );
    const remoteVersion = rows.length ? Number(rows[0].version) : 0;
    const remoteUpdatedAt = rows.length ? isoOf(rows[0].updated_at) : '';
    if (remoteVersion === version && remoteUpdatedAt === seenUpdatedAt) return;
    const current = await load();
    if (JSON.stringify(data) === persisted) {
      adopt(current.state);
      persisted = JSON.stringify(current.state);
      version = current.version;
      seenUpdatedAt = current.updatedAt;
      rev++; // data changed under us (another instance wrote): invalidate rev-keyed caches (admin list)
    } else {
      const base = JSON.parse(persisted) as Schema;
      adopt(mergeSchemas(data, current.state, base));
      persisted = JSON.stringify(current.state);
      version = current.version;
      seenUpdatedAt = current.updatedAt;
      rev++;
      await persist();
    }
  };

  const out = Object.assign({ data }, { write, writeSoon, journal, flushNow, beginRequest, rev: 0, backend: 'postgres' as const });
  Object.defineProperty(out, 'rev', { get: () => rev });
  /** The CAS document version in Postgres — the cross-instance change key for caches/ETags
   *  (the local `rev` counter is per-instance and collides across serverless instances). */
  Object.defineProperty(out, 'docVersion', { get: () => version });
  Object.defineProperty(out, 'data', { get: () => data, set: (v: Schema) => { adopt(v); } });
  return out;
}

export type PostgresDb = Awaited<ReturnType<typeof openPostgresDb>>;
