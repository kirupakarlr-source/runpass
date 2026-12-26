import { test, expect } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { ensureBootstrapAdmin } from '../server/adminBootstrap.ts';
import { hashRunnerPassword } from '../server/hashPool.ts';
import { findByCode, NotSavedError, register, scanBatch } from '../server/logic.ts';
import { pictureKey } from '../server/pictureCache.ts';
import { openPostgresDb } from '../server/postgresDb.ts';
import type { Db } from '../server/db.ts';
import type { Participant, RegistrationInput } from '../shared/types.ts';

/** Rules of the server itself, checked directly (no browser, no running server). */
type Data = Db['data'];
const fakeDb = (over: Partial<Data> = {}, more: object = {}) =>
  ({ data: { participants: [], users: [], duplicates: [], advertisements: [], ...over }, journal: async () => {}, write: async () => {}, flushNow: async () => {}, writeSoon: () => {}, rev: 0, ...more }) as unknown as Db;
const form = (name: string, phone: string): RegistrationInput => ({ name, phone, dob: '1958-03-14', tshirtSize: 'M', gender: 'Female', emergencyName: '', emergencyPhone: '', answers: { 'q-bloodgroup': 'O+' } });

test('signing up takes the same time with 3 000 runners as with none', async () => {
  const passwordHash = await hashRunnerPassword('xxxxx');
  const participants = Array.from({ length: 3000 }, (_, i) => ({ id: `r${i}`, barcode: `RUN-${i}`, name: 'x', email: '', phone: `90000${String(i).padStart(5, '0')}`, tshirtSize: 'M', submittedAt: '', username: `u${i}`, passwordHash })) as Participant[];
  const t0 = performance.now();
  const r = await register(fakeDb({ participants }), form('Lakshmi Ammal', '9876543210'));
  expect(r.ok).toBe(true);
  expect(performance.now() - t0).toBeLessThan(1000); // was ≈ 8 s here: the new password was compared with every runner's hash
});

test('two sign-ups at once, while a message is being translated: one registration per phone, every username different', async () => {
  const slow = http.createServer((_q, res) => setTimeout(() => res.setHeader('content-type', 'application/json').end(JSON.stringify({ responseStatus: 200, responseData: { translatedText: 'x' } })), 150)).listen(0);
  await new Promise((r) => slow.once('listening', r));
  const before = process.env.RUNPASS_MT_BASE_URL;
  process.env.RUNPASS_MT_BASE_URL = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/get`;
  try {
    const db = fakeDb({ messages: { barcode: { en: 'Welcome {name}', ta: '', hi: '' } } as never });
    const out = await Promise.all([register(db, form('Nirmesh', '9876543210')), register(db, form('Nirmesh', '9876543210')), register(db, form('Niranjan', '9876543211'))]);
    expect(out.filter((x) => x.ok)).toHaveLength(2);
    expect(db.data.participants.map((p) => p.phone).sort()).toEqual(['9876543210', '9876543211']);
    expect(new Set(db.data.participants.map((p) => p.username)).size).toBe(2);
  } finally {
    if (before === undefined) delete process.env.RUNPASS_MT_BASE_URL; else process.env.RUNPASS_MT_BASE_URL = before;
    slow.close();
  }
});

test('a translation service that does not answer never holds up a sign-up', async () => {
  const dead = http.createServer(() => { /* never answers */ }).listen(0);
  await new Promise((r) => dead.once('listening', r));
  const before = process.env.RUNPASS_MT_BASE_URL;
  process.env.RUNPASS_MT_BASE_URL = `http://127.0.0.1:${(dead.address() as AddressInfo).port}/get`;
  try {
    const t0 = performance.now();
    const r = await register(fakeDb({ messages: { barcode: { en: 'Hello {name}, see you soon', ta: '', hi: '' } } as never }), form('Kavitha Raman', '9876543212'));
    expect(r.ok && r.message).toBe('Hello Kavitha Raman, see you soon');
    expect(performance.now() - t0).toBeLessThan(5000); // was 9 s, and 18 s with both services down
  } finally {
    if (before === undefined) delete process.env.RUNPASS_MT_BASE_URL; else process.env.RUNPASS_MT_BASE_URL = before;
    dead.closeAllConnections(); dead.close();
  }
});

test('first start: the admin is made once; a desk account an admin removed never comes back; none at all on a hosted site', async () => {
  const keep = { u: process.env.ADMIN_USERNAME, p: process.env.ADMIN_PASSWORD, v: process.env.VERCEL };
  Object.assign(process.env, { ADMIN_USERNAME: 'chief', ADMIN_PASSWORD: 'a-long-password' });
  delete process.env.VERCEL;
  try {
    const local = fakeDb();
    await ensureBootstrapAdmin(local);
    expect(local.data.users.map((u) => u.username)).toEqual(['chief', 'volunteer1', 'volunteer2', 'vendor1']);
    local.data.users = local.data.users.filter((u) => u.username === 'chief');
    await ensureBootstrapAdmin(local);
    expect(local.data.users.map((u) => u.username)).toEqual(['chief']);
    process.env.VERCEL = '1';
    const hosted = fakeDb();
    await ensureBootstrapAdmin(hosted);
    expect(hosted.data.users.map((u) => u.username)).toEqual(['chief']); // default passwords are public: never on the internet
  } finally {
    for (const [k, v] of [['ADMIN_USERNAME', keep.u], ['ADMIN_PASSWORD', keep.p], ['VERCEL', keep.v]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('hosted: a scan that could not be saved is reported, never shown as done', async () => {
  const p = { id: 'a', barcode: 'RUN-AAAA2222', name: 'A', email: '', phone: '9876543210', tshirtSize: 'M', submittedAt: '' } as Participant;
  const failing = { flushNow: async () => { throw new Error('database unreachable'); } };
  await expect(scanBatch(fakeDb({ participants: [structuredClone(p)] }, { ...failing, beginRequest: async () => {} }), 'tshirt', [p.barcode], 'v')).rejects.toBeInstanceOf(NotSavedError);
  // on the organiser's own computer each scan is already on disk (journal), so a failed background save is no reason to scan again
  expect((await scanBatch(fakeDb({ participants: [structuredClone(p)] }, failing), 'tshirt', [p.barcode], 'v'))[0].result.color).toBe('green');
});

test('weak signal: a volunteer who scans again because no answer came sees that green – nobody else does, and not later on', async () => {
  const p = { id: 'a', barcode: 'RUN-AAAA2222', name: 'A', email: '', phone: '9876543210', tshirtSize: 'M', submittedAt: '' } as Participant;
  const db = fakeDb({ participants: [p] });
  const scan = async (by: string, msAgo?: number) => (await scanBatch(db, 'tshirt', [p.barcode], by, msAgo === undefined ? undefined : { [p.barcode]: msAgo }))[0].result;
  const first = await scan('v'); // counted, but the answer got lost on the way back
  expect(first.color).toBe('green');
  expect(await scan('v', 3000)).toEqual(first);
  expect((await scan('v')).color).toBe('amber'); // an ordinary second scan
  expect((await scan('other desk', 3000)).color).toBe('amber');
  p.tshirtIssuedAt = new Date(Date.now() - 60_000).toISOString(); // done a minute ago, long before the unanswered try
  expect((await scan('v', 3000)).color).toBe('amber');
  p.tshirtIssuedAt = new Date(Date.now() - 10 * 60_000).toISOString();
  expect((await scan('v', 20 * 60_000)).color).toBe('amber');
  for (const junk of [null, 'x', 5, [], { [p.barcode]: 'soon' }]) expect((await scanBatch(db, 'tshirt', [p.barcode], 'v', junk))[0].result.color).toBe('amber');
});

test('hosted: after a failed save, scanning again shows green – not "already issued"', async () => {
  const p = { id: 'a', barcode: 'RUN-AAAA2222', name: 'A', email: '', phone: '9876543210', tshirtSize: 'M', submittedAt: '' } as Participant;
  let down = true;
  const db = fakeDb({ participants: [p] }, { beginRequest: async () => {}, flushNow: async () => { if (down) throw new Error('database unreachable'); } });
  await expect(scanBatch(db, 'tshirt', [p.barcode], 'v')).rejects.toBeInstanceOf(NotSavedError);
  down = false;
  expect((await scanBatch(db, 'tshirt', [p.barcode], 'v', { [p.barcode]: 2500 }))[0].result).toMatchObject({ color: 'green', name: 'A', tshirtSize: 'M' });
});

test('someone without their QR code is found by their full phone number, however it is typed – never by part of it', () => {
  const p = { id: 'a', barcode: 'RUN-AAAA2222', name: 'A', email: '', phone: '9876543210', tshirtSize: 'M', submittedAt: '' } as Participant;
  const db = fakeDb({ participants: [p] });
  for (const typed of ['9876543210', '+91 98765 43210', '098765-43210', 'run-aaaa2222']) expect(findByCode(db, typed)?.id, typed).toBe('a');
  for (const typed of ['98765', '987654321', '9876543211', 'RUN-BBBB3333']) expect(findByCode(db, typed), typed).toBeUndefined();
});

test('hosted: the same runner scanned at two desks in the same moment – only the first one saved is green', async () => {
  const p = { id: 'a', barcode: 'RUN-AAAA2222', name: 'A', email: '', phone: '9876543210', tshirtSize: 'M', submittedAt: '' } as Participant;
  const db = fakeDb({ participants: [p] }, { beginRequest: async () => {} });
  const first = '2026-01-10T00:30:00.000Z';
  Object.assign(db, { flushNow: async () => { Object.assign(db.data.participants[0], { tshirtIssuedAt: first, tshirtIssuedBy: 'other desk' }); } }); // what the merge does when the other desk was first
  expect((await scanBatch(db, 'tshirt', [p.barcode], 'v'))[0].result).toEqual({ color: 'amber', kind: 'tshirt', time: first, name: 'A' });
});

/** What Postgres does with a document (jsonb): the fields come back in another order, short names first; a zero character or half an emoji is refused. */
function jsonb(v: unknown): unknown {
  if (typeof v === 'string' && /\0|\p{Surrogate}/u.test(v)) throw new Error('unsupported Unicode escape sequence');
  if (Array.isArray(v)) return v.map(jsonb);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).map(([k, x]) => [k, jsonb(x)]));
}
/** The one table of the hosted site, in memory: enough SQL for server/postgresDb.ts, with real version checks. */
function memoryPostgres() {
  let row: { version: number; state: string; at: string } | null = null;
  let n = 0;
  return class {
    on() {}
    async query(sql: string, params: unknown[] = []) {
      await new Promise((r) => setTimeout(r, 2)); // a network, so two servers really overlap
      const q = sql.trim(), kept = () => JSON.stringify(jsonb(JSON.parse(String(params[0]))));
      if (q.startsWith('SELECT')) return { rows: row ? [{ version: row.version, updated_at: row.at, ...(q.includes('state') ? { state: JSON.parse(row.state) } : {}) }] : [] };
      if (q.startsWith('INSERT')) { row ??= { version: 1, state: kept(), at: `t${++n}` }; return { rows: [] }; }
      if (!q.startsWith('UPDATE') || !row || row.version !== params[1]) return { rows: [] };
      row = { version: row.version + 1, state: kept(), at: `t${++n}` };
      return { rows: [{ version: row.version, updated_at: row.at }] };
    }
  };
}

/** Runs with the hosted site's database, empty at the start. */
async function onHostedDatabase(run: () => Promise<void>) {
  const keep = { Pool: pg.Pool, url: process.env.DATABASE_URL, ttl: process.env.POSTGRES_CHECK_TTL_MS };
  (pg as { Pool: unknown }).Pool = memoryPostgres();
  Object.assign(process.env, { DATABASE_URL: 'postgres://localhost/test', POSTGRES_CHECK_TTL_MS: '0' });
  try {
    await run();
  } finally {
    (pg as { Pool: unknown }).Pool = keep.Pool;
    for (const [k, v] of [['DATABASE_URL', keep.url], ['POSTGRES_CHECK_TTL_MS', keep.ttl]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

test('hosted: a character the database refuses is left out, and never stops the saving for everyone after it', () => onHostedDatabase(async () => {
  const one = await openPostgresDb();
  const names = ['Ra\u0000vi Kumar', `${'A'.repeat(99)}\u{1F600}`, 'Lakshmi Ammal \u{1F642}', 'C:\\u0000 stays'];
  for (const [i, name] of names.entries()) expect((await register(one, form(name, `987650000${i}`))).ok).toBe(true);
  const saved = ['Ravi Kumar', 'A'.repeat(99), 'Lakshmi Ammal \u{1F642}', 'C:\\u0000 stays'];
  expect((await openPostgresDb()).data.participants.map((p) => p.name)).toEqual(saved); // what any other server reads
  expect(one.data.participants.map((p) => p.name)).toEqual(saved);
}));

test('hosted: every server gives a picture the same version, although the database changes the order of the fields', () => {
  const design = { enabled: true, elements: [{ id: 'name', x: 4, y: 9 }], certificate: { w: 297, h: 210, parts: [{ type: 'text', id: 'a', words: '{name}' }] } };
  expect(pictureKey('bg', [jsonb(design), 'exit'])).toBe(pictureKey('bg', [design, 'exit']));
  expect(pictureKey('bg', [{ ...design, enabled: false }, 'exit'])).not.toBe(pictureKey('bg', [design, 'exit']));
});

test('hosted, two servers at once: every check-in is kept, every bib number is given once, one runner gets one green', () => onHostedDatabase(async () => {
  const one = await openPostgresDb();
  const codes: string[] = [];
  for (let i = 0; i < 8; i++) { const r = await register(one, form(`Runner ${i}`, `98765432${10 + i}`)); if (r.ok) codes.push(r.barcode); }
  const two = await openPostgresDb();
  const desk = (db: Db, list: string[], point = 'tshirt') => Promise.all(list.map((c) => scanBatch(db, point, [c], db === one ? 'desk 1' : 'desk 2')));
  const greens = (await Promise.all([desk(one, codes.slice(0, 4)), desk(two, codes.slice(4))])).flat(2);
  expect(greens.map((x) => x.result.color)).toEqual(Array(8).fill('green'));

  const fresh = (await openPostgresDb()).data.participants; // what any server reads from the database now
  expect(fresh.filter((p) => p.tshirtIssuedAt)).toHaveLength(8);
  expect(fresh.map((p) => p.printNumber).sort()).toEqual([1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008]);

  await Promise.all([one.beginRequest(), two.beginRequest()]);
  const same = (await Promise.all([desk(one, [codes[0]], 'certificate'), desk(two, [codes[0]], 'certificate')])).flat(2);
  expect(same.map((x) => x.result.color).sort()).toEqual(['amber', 'green']); // not two certificates

  // signing up at the same time: one race pass per phone number, and everyone gets a username of their own – the saved one
  const people = [one, two].flatMap((db, s) => Array.from({ length: 4 }, (_, i) => ({ db, form: form(`Nirmala ${s}${i}`, `90000000${s}${i}`) })));
  const twice = [one, two].map((db) => ({ db, form: form('Nirmala Twice', '9111111111') }));
  const signed = await Promise.all([...people, ...twice].map((x) => register(x.db, x.form)));
  expect(signed.slice(0, 8).every((r) => r.ok)).toBe(true);
  expect(signed.slice(8).map((r) => r.ok).sort()).toEqual([false, true]);
  const stored = (await openPostgresDb()).data;
  const told = signed.flatMap((r) => (r.ok ? [`${r.barcode} ${r.username}`] : []));
  expect(new Set(told.map((x) => x.split(' ')[1])).size).toBe(9);
  expect(stored.participants.filter((p) => p.name.startsWith('Nirmala')).map((p) => `${p.barcode} ${p.username}`).sort()).toEqual(told.sort());
  expect(stored.duplicates.map((d) => d.phone)).toEqual(['9111111111']);
}));
