import crypto from 'node:crypto';
import pg from 'pg';
import type { Schema } from './db.ts';
import { DEFAULT_NUMBERING } from '../shared/print.ts';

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

/**
 * Postgres refuses the whole document for one zero character or half an emoji in it (a text cut at its length limit can
 * end in one) – and with it every later save of this server. Nobody can see such a character, so it is left out.
 * JSON.stringify writes them as \u0000 / \ud83d; a backslash someone typed is doubled and stays as it is.
 */
const UNSTORABLE = /(?<!\\)((?:\\\\)*)\\u(?:0000|d[89a-f][0-9a-f]{2})/g;
const storable = (json: string): string => (json.includes('\\u') ? json.replace(UNSTORABLE, '$1') : json);

/** How often one save is tried again when another server was faster, and the longest pause in between. */
const SAVE_TRIES = 20;
const SAVE_PAUSE_MS = 120;

const emptySchema = (): Schema => ({ participants: [], users: [], duplicates: [], advertisements: [] });

function ensureArrays(data: Schema): Schema {
  data.participants ??= [];
  data.users ??= [];
  data.duplicates ??= [];
  data.advertisements ??= [];
  return data;
}

type Row = Record<string, unknown>;
const isPlainObj = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Same content? The order of the fields never counts: Postgres (jsonb) hands them back in an order of its own. */
const jsonEq = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => jsonEq(x, b[i]));
  return isPlainObj(a) && isPlainObj(b) && [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => jsonEq(a[k], b[k]));
};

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
  if (isPlainObj(ours) && Array.isArray(ours.parts)) return ours; // a certificate is one thing: never the paper of one and the parts of another
  if (isPlainObj(ours) && isPlainObj(theirs)) {
    const b: Row = isPlainObj(base) ? base : {};
    const out: Row = { ...theirs };
    for (const k of new Set([...Object.keys(ours), ...Object.keys(theirs)])) out[k] = mergeThreeWay(ours[k], theirs[k], b[k]);
    return out;
  }
  return ours; // both changed a scalar/array: writer wins (as before)
}

/** A runner scanned at two desks in the same moment: the scan that was saved first is the one that counts. */
const FIRST_SAVED_WINS = new Set(['tshirtIssuedAt', 'tshirtIssuedBy', 'certificateIssuedAt', 'certificateIssuedBy', 'printNumber']);

/** Lists inside a record (messages, phones to notify): everything either writer added, minus what either removed. */
function mergeInnerList(ours: unknown[], theirs: unknown[], base: unknown): unknown[] {
  const keyOf = (x: unknown) => (isPlainObj(x) ? String(x.id ?? x.endpoint ?? JSON.stringify(x)) : JSON.stringify(x));
  const index = (l: unknown) => new Map((Array.isArray(l) ? l : []).map((x) => [keyOf(x), x]));
  const [o, t, b] = [index(ours), index(theirs), index(base)];
  const out: unknown[] = [];
  for (const [k, x] of t) {
    if (o.has(k)) out.push(isPlainObj(x) && isPlainObj(o.get(k)) ? mergeRecord(o.get(k) as Row, x, b.get(k) as Row | undefined) : x);
    else if (!b.has(k)) out.push(x);
  }
  for (const [k, x] of o) if (!t.has(k) && !b.has(k)) out.push(x);
  const at = (x: unknown) => (isPlainObj(x) && typeof x.at === 'string' ? x.at : '');
  return out.sort((x, y) => at(x).localeCompare(at(y)));
}

/** One record (a runner, an account, an order …) changed by two writers: every field that either one changed is kept. */
function mergeRecord<T extends Row>(ours: T, theirs: T, base: T | undefined): T {
  if (jsonEq(ours, theirs)) return ours;
  const out: Row = {};
  for (const k of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const [o, t, was] = [ours[k], theirs[k], base?.[k]];
    let v: unknown;
    if (jsonEq(o, t)) v = o;
    else if (jsonEq(was, o)) v = t; // only they changed it
    else if (jsonEq(was, t)) v = o; // only we changed it
    else if (FIRST_SAVED_WINS.has(k) && t !== undefined) v = t;
    else if (k === 'stamps' && isPlainObj(o) && isPlainObj(t)) v = { ...o, ...t }; // extra scan points: first saved counts here too
    else if (k === 'sessionVersion') v = Math.max(Number(o) || 0, Number(t) || 0); // a signed-out session never comes back
    else if (Array.isArray(o) && Array.isArray(t)) v = mergeInnerList(o, t, was);
    else v = mergeThreeWay(o, t, was);
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

/**
 * A list of records saved by two writers at once, matched by id. Records only one side has are kept, records both
 * have are merged field by field. (Taking one side's copy whole lost the other side's check-in: the volunteer saw
 * green, and the runner was never marked as checked in.) Deleted records are left out through their tombstones;
 * `trimmed` lists (print jobs) have none: there, a record one side took away and the other did not touch stays away.
 */
function mergeList<T extends { id?: string }>(ours: T[] = [], theirs: T[] = [], base: T[] = [], dead: Set<string> = new Set(), trimmed = false): T[] {
  const byId = (l: T[]) => new Map(l.filter((x) => x.id).map((x) => [x.id!, x]));
  const [t, b] = [byId(theirs), byId(base)];
  const takenAway = (x: T) => trimmed && !!x.id && b.has(x.id) && jsonEq(b.get(x.id), x);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const o of ours) {
    if (!o.id) { out.push(o); continue; }
    if (seen.has(o.id) || dead.has(o.id)) continue;
    seen.add(o.id);
    const other = t.get(o.id);
    if (!other && takenAway(o)) continue;
    out.push(other ? (mergeRecord(o as Row, other as Row, b.get(o.id) as Row | undefined) as T) : o);
  }
  const noId = new Set(ours.filter((x) => !x.id).map((x) => JSON.stringify(x)));
  for (const x of theirs) {
    if (x.id ? seen.has(x.id) || dead.has(x.id) || takenAway(x) : noId.has(JSON.stringify(x))) continue;
    if (x.id) seen.add(x.id);
    out.push(x);
  }
  return out;
}

/**
 * Sign-ups on two servers within the same seconds do not see each other. The one saved first stands: ours with the same
 * phone number becomes a duplicate attempt (someone pressed Register again because no answer came), and ours with a
 * username that is taken by now gets the next number. register() looks at the outcome before it answers the runner.
 */
function settleSignUps(merged: Schema, theirs: Schema, base: Schema): void {
  const known = new Set([...(theirs.participants ?? []), ...(base.participants ?? [])].map((p) => p.id));
  const fresh = merged.participants.filter((p) => !known.has(p.id));
  if (!fresh.length) return;
  const phones = new Set((theirs.participants ?? []).map((p) => p.phone).filter(Boolean));
  const names = new Set(merged.participants.filter((p) => known.has(p.id)).map((p) => p.username));
  const twins = new Set<string>();
  for (const p of fresh) {
    if (p.phone && phones.has(p.phone)) {
      twins.add(p.id);
      merged.duplicates.push({ id: crypto.randomUUID(), email: '', phone: p.phone, name: p.name || undefined, attemptedAt: p.submittedAt });
      continue;
    }
    if (p.username && names.has(p.username)) {
      const stem = p.username.replace(/\d+$/, '');
      let n = 2;
      while (names.has(`${stem}${n}`)) n++;
      p.username = `${stem}${n}`;
    }
    names.add(p.username);
  }
  if (twins.size) merged.participants = merged.participants.filter((p) => !twins.has(p.id));
}

/** The same item ordered twice by one runner (a double tap that reached two servers) is one order. */
function settleOrders(merged: Schema, theirs: Schema): void {
  const key = (o: NonNullable<Schema['orders']>[number]) => `${o.participantId}|${o.cardId}|${o.product}`;
  const saved = new Map((theirs.orders ?? []).map((o) => [key(o), o.id]));
  merged.orders = (merged.orders ?? []).filter((o) => (saved.get(key(o)) ?? o.id) === o.id);
}

/**
 * One runner scanned at two desks in the same moment: the scan saved first counts (FIRST_SAVED_WINS), and ours leaves
 * nothing behind – no second line in the history, no second label to print, no second message.
 */
function dropLostScans(merged: Schema, theirs: Schema, base: Schema): void {
  const known = new Set([...(theirs.transactions ?? []), ...(base.transactions ?? [])].map((x) => x.id));
  const fresh = (merged.transactions ?? []).filter((x) => !known.has(x.id));
  if (!fresh.length) return;
  const runners = new Map(merged.participants.map((p) => [p.id, p]));
  const lost = fresh.filter((x) => {
    const p = runners.get(x.participantId), stamp = p?.stamps?.[x.point ?? ''];
    const [at, by] = x.type === 'ENTRY' ? [p?.tshirtIssuedAt, p?.tshirtIssuedBy] : x.type === 'EXIT' ? [p?.certificateIssuedAt, p?.certificateIssuedBy] : [stamp?.at, stamp?.by];
    return at !== undefined && (at !== x.at || by !== x.by);
  });
  if (!lost.length) return;
  const ids = new Set(lost.map((x) => x.id));
  merged.transactions = merged.transactions!.filter((x) => !ids.has(x.id));
  merged.printJobs = (merged.printJobs ?? []).filter((j) => !ids.has(j.transactionId) || !['PENDING', 'HELD'].includes(j.status));
  for (const x of lost) {
    const p = runners.get(x.participantId)!, kind = x.type === 'ENTRY' ? 'checkin' : x.type === 'EXIT' ? 'checkout' : '';
    const sent = (theirs.participants.find((t) => t.id === p.id)?.notifications ?? []).filter((n) => n.kind === kind).map((n) => n.id);
    if (sent.length) p.notifications = p.notifications?.filter((n) => n.kind !== kind || sent.includes(n.id));
  }
}

/**
 * Two desks can check in two runners in the same moment and both take the same "next" bib number. The runner who was
 * saved first keeps it; ours gets the next free one – on their page, in their message and on the label still waiting.
 */
function separateBibNumbers(merged: Schema, theirs: Schema): void {
  const owner = new Map<number, string>();
  for (const p of theirs.participants ?? []) if (p.printNumber) owner.set(p.printNumber, p.id);
  const clash = merged.participants.filter((p) => p.printNumber && owner.has(p.printNumber) && owner.get(p.printNumber) !== p.id);
  if (!clash.length) return;
  const { to } = { ...DEFAULT_NUMBERING, ...merged.print?.settings?.numbering };
  let next = merged.print?.nextNumber ?? 0;
  for (const p of merged.participants) if (p.printNumber && p.printNumber <= to && p.printNumber >= next) next = p.printNumber + 1;
  for (const p of clash.sort((x, y) => (x.tshirtIssuedAt ?? '').localeCompare(y.tshirtIssuedAt ?? ''))) {
    const old = p.printNumber!;
    if (next > to) { delete p.printNumber; continue; } // range full: they get one when the admin widens it
    p.printNumber = next++;
    for (const n of p.notifications ?? []) {
      if (n.tpl?.bib === undefined || Number(n.tpl.bib) !== old) continue;
      n.tpl = { ...n.tpl, bib: p.printNumber };
      if (n.text) n.text = n.text.replaceAll(String(old), String(p.printNumber));
    }
    for (const j of merged.printJobs ?? []) {
      if (j.participantId !== p.id || !['PENDING', 'HELD'].includes(j.status)) continue;
      if (j.data.number === String(old)) j.data = { ...j.data, number: String(p.printNumber), ...(j.data.barcode === String(old) ? { barcode: String(p.printNumber) } : {}) };
    }
  }
  merged.print = { ...merged.print, nextNumber: next };
}

/**
 * Merge a concurrently-saved document (`theirs`) with ours (`ours`, the writer), against the last version both had
 * (`base`): settings blocks three-way (see above), lists record by record and field by field, and tombstoned ids
 * are stripped from every list so a stale instance can never resurrect a deleted record.
 */
export function mergeSchemas(ours: Schema, theirs: Schema, base: Schema): Schema {
  const tomb = (k: 'users' | 'advertisements' | 'participants' | 'duplicates') =>
    new Set([...(ours.tombstones?.[k] ?? []), ...(theirs.tombstones?.[k] ?? [])]);
  const dead = { users: tomb('users'), advertisements: tomb('advertisements'), participants: tomb('participants'), duplicates: tomb('duplicates') };
  const merged: Schema = { ...theirs, ...ours };
  merged.tombstones = {
    users: [...dead.users], advertisements: [...dead.advertisements],
    participants: [...dead.participants], duplicates: [...dead.duplicates],
  };
  merged.participants = mergeList(ours.participants, theirs.participants, base.participants, dead.participants);
  merged.users = mergeList(ours.users, theirs.users, base.users, dead.users);
  merged.duplicates = mergeList(ours.duplicates, theirs.duplicates, base.duplicates, dead.duplicates);
  merged.advertisements = mergeList(ours.advertisements, theirs.advertisements, base.advertisements, dead.advertisements);
  merged.orders = mergeList(ours.orders, theirs.orders, base.orders);
  merged.transactions = mergeList(ours.transactions, theirs.transactions, base.transactions);
  merged.printJobs = mergeList(ours.printJobs, theirs.printJobs, base.printJobs, undefined, true);
  merged.print = mergeThreeWay(ours.print, theirs.print, base.print) as Schema['print'];
  merged.settings = mergeThreeWay(ours.settings, theirs.settings, base.settings) as Schema['settings'];
  merged.messages = mergeThreeWay(ours.messages, theirs.messages, base.messages) as Schema['messages'];
  settleSignUps(merged, theirs, base);
  settleOrders(merged, theirs);
  dropLostScans(merged, theirs, base);
  separateBibNumbers(merged, theirs);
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
    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      let payload = JSON.stringify(data);
      const clean = storable(payload);
      if (clean !== payload) { adopt(JSON.parse(clean) as Schema); payload = JSON.stringify(data); }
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
      // Another server saved first. In a rush (many desks at once) that can happen several times in a row: step aside
      // for a random moment, so the same servers do not keep running into each other.
      if (attempt) await new Promise((r) => setTimeout(r, Math.random() * SAVE_PAUSE_MS));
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
