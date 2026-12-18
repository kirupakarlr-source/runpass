import path from 'node:path';
import readline from 'node:readline';
import fs from 'node:fs';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Advertisement, BoxLabels, DuplicateLog, MessageTextSize, Participant, ProductOrder, RegQuestion, RunnerPageSettings, ScanPoint, ScanTransaction, ScratchCard, User } from '../shared/types.ts';
import type { MessageTemplates } from '../shared/messages.ts';
import type { PrintJob, PrintLogEntry, PrintSettings, PrintTemplate, PrinterConfig } from '../shared/print.ts';

export interface Schema {
  participants: Participant[];
  users: User[];
  duplicates: DuplicateLog[];
  advertisements: Advertisement[];
  messages?: MessageTemplates; // Admin → Messages: runner message texts (defaults used until edited)
  settings?: {
    labels?: BoxLabels; barcodePrefix?: string; barcodeSuffix?: string; activityClearedAt?: string; censusCategories?: string[]; scanPoints?: ScanPoint[];
    runnerPage?: Partial<Omit<RunnerPageSettings, 'bibFrom'>>; // Admin → Reg form: event name (the certificate is designed in Printer)
    messagesTextSize?: MessageTextSize; // Admin → Messages: message body text size on the runner page
    sheetBackup?: { enabled: boolean; url: string; lastAt?: string; lastError?: string }; // Google Sheet copy of every registration (off until connected)
    scratchCards?: ScratchCard[]; // Admin → Scratch cards: random card per runner on /me, scratched to reveal
    regFormQuestions?: RegQuestion[]; // Admin → Reg form → Questions: the registration form's questions
    vapid?: { publicKey: string; privateKey: string }; // keys for phone notifications (web push)
  };
  orders?: ProductOrder[]; // Cash on Delivery orders from scratch-card products – each belongs to one vendor
  transactions?: ScanTransaction[]; // every successful entry / exit scan – append-only
  print?: { nextNumber?: number; template?: PrintTemplate; settings?: PrintSettings; printers?: PrinterConfig[]; printer?: Omit<PrinterConfig, 'id' | 'role'> & Partial<PrinterConfig>; reconnectAt?: string };
  /** Deleted-record tombstones (hosted merge safety): ids removed on purpose, so a stale
   *  warm instance cannot resurrect them by union-merging its older snapshot. */
  tombstones?: { users?: string[]; advertisements?: string[]; participants?: string[]; duplicates?: string[] };
  printJobs?: PrintJob[];
  printLog?: PrintLogEntry[];
  journalSeq?: number; // last fast-journal entry already contained in this file (see openDb)

}

export const DB_FILE = path.resolve(process.env.DB_FILE ?? 'data/db.json');

/** One fast-journal entry: what a check-in changed (a few hundred bytes instead of the whole file). */
export type JournalEntry = {
  seq?: number;
  add?: Participant; // a new registration
  dup?: DuplicateLog; // a duplicate sign-up attempt
  p?: { id: string; set: Partial<Participant> };
  tx?: ScanTransaction;
  jobs?: PrintJob[];
  nextNumber?: number;
};

/**
 * Data file + a fast journal, built for 500 000 runners:
 *  - db.journal(entry)  a registration or check-in: appends one short line to data/db.json.journal.N (≈1 ms) and returns.
 *  - db.write()  saves the whole file (admin changes, settings …) – group commit: many callers, one save.
 *  - The whole file is also saved in the background (every 2 s while small; less often when it is big), then old
 *    journal files are deleted. On start, journal lines newer than the file (journalSeq) are replayed, so nothing is
 *    lost after a crash.
 *  - Saving never freezes the server: the lists are copied in one go (a few ms), then written out in small pieces
 *    with pauses in between, one item per line – so the file never has to fit in one string (Node's limit is ≈ 512 MB).
 *    It is still ordinary JSON.
 */
const PIECE = 2000; // items per piece while saving
const yieldNow = () => new Promise<void>((r) => setImmediate(r));

/** Reads the data file: ordinary JSON, or – for a big file saved one item per line – line by line. */
async function readFile(file: string): Promise<Schema | null> {
  if (!fs.existsSync(file)) return null;
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(2);
  fs.readSync(fd, head, 0, 2, 0);
  fs.closeSync(fd);
  if (head.toString() !== '{\n') return JSON.parse(fs.readFileSync(file, 'utf8')) as Schema; // older single-line file
  const out: Record<string, unknown> = {};
  let list: unknown[] | null = null;
  let key = '';
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  for await (const raw of rl) {
    if (raw === '{' || raw === '}') continue;
    if (list) {
      if (raw === ']' || raw === '],') { out[key] = list; list = null; continue; }
      list.push(JSON.parse(raw.endsWith(',') ? raw.slice(0, -1) : raw));
      continue;
    }
    const m = raw.match(/^("(?:[^"\\]|\\.)*"):(.*)$/);
    if (!m) throw new Error(`Data file: unexpected line ${raw.slice(0, 80)}`);
    key = JSON.parse(m[1]);
    if (m[2] === '[') { list = []; continue; }
    out[key] = JSON.parse(m[2].endsWith(',') ? m[2].slice(0, -1) : m[2]);
  }
  return out as unknown as Schema;
}

/** Writes a copy of the data, one list item per line, pausing between pieces; then swaps it in (never half a file). */
async function writeFileInPieces(file: string, snap: Record<string, unknown>) {
  const tmp = `${file}.saving`;
  const fh = await fs.promises.open(tmp, 'w');
  try {
    const keys = Object.keys(snap).filter((k) => snap[k] !== undefined);
    let buf = '{\n';
    const flush = async () => { if (buf) { await fh.write(buf); buf = ''; } };
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      const v = snap[key];
      const last = k === keys.length - 1;
      if (Array.isArray(v) && v.length > 50) {
        buf += `${JSON.stringify(key)}:[\n`;
        for (let i = 0; i < v.length; i += PIECE) {
          const end = Math.min(v.length, i + PIECE);
          const parts: string[] = [];
          for (let j = i; j < end; j++) parts.push(JSON.stringify(v[j]));
          buf += parts.join(',\n') + (end < v.length ? ',\n' : '\n');
          await flush();
          await yieldNow(); // let waiting requests run
        }
        buf += last ? ']\n' : '],\n';
      } else {
        buf += `${JSON.stringify(key)}:${JSON.stringify(v)}${last ? '' : ','}\n`;
      }
    }
    buf += '}\n';
    await flush();
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.promises.rename(tmp, file);
}

export async function openDb(file = DB_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let seq = 0;
  const dir = path.dirname(file), base = path.basename(file) + '.journal.';
  const gens = () => fs.readdirSync(dir).filter((f) => f.startsWith(base)).map((f) => Number(f.slice(base.length))).filter(Number.isInteger).sort((a, b) => a - b);
  let gen = (gens().at(-1) ?? 0) + 1; // journal file being written now
  const db = { data: (await readFile(file)) ?? ({ participants: [], users: [], duplicates: [], advertisements: [] } as Schema) };
  db.data.participants ??= [];
  db.data.users ??= [];
  db.data.duplicates ??= [];
  db.data.advertisements ??= [];
  seq = db.data.journalSeq ?? 0;
  let changed = migrateStaffToVolunteer(db.data);
  for (const d of db.data.duplicates) {
    if (!d.id) { d.id = crypto.randomUUID(); changed = true; } // older duplicate entries: give them an id so they can be removed
  }
  // replay registrations and check-ins that were journaled after the file was last saved
  const replay: JournalEntry[] = [];
  for (const g of gens()) {
    for (const line of fs.readFileSync(path.join(dir, base + g), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { replay.push(JSON.parse(line)); } catch { /* a half-written last line after a power cut */ }
    }
  }
  const fresh = replay.filter((e) => (e.seq ?? 0) > seq).sort((a, b) => a.seq! - b.seq!);
  if (fresh.length) {
    const byId = new Map(db.data.participants.map((p) => [p.id, p]));
    for (const e of fresh) applyEntry(db.data, byId, e);
    seq = fresh.at(-1)!.seq!;
    console.log(`[db] replayed ${fresh.length} change(s) from the journal`);
    changed = true;
  }

  let lastSaveMs = 0;
  /** One save: copy the lists (fast, in one go – so it matches journal number `seq`), then write the copy out in pieces. */
  const saveAndTidy = async () => {
    const t0 = Date.now();
    const d = db.data as unknown as Record<string, unknown>;
    const snap: Record<string, unknown> = {};
    for (const k of Object.keys(d)) snap[k] = Array.isArray(d[k]) ? (d[k] as unknown[]).slice() : d[k];
    snap.journalSeq = seq;
    db.data.journalSeq = seq;
    const snapshotGen = gen;
    gen++; // from now on, journal lines go to a new file (they are not in this save)
    await writeFileInPieces(file, snap);
    for (const g of gens()) if (g <= snapshotGen) fs.rmSync(path.join(dir, base + g), { force: true }); // now inside the file
    lastSaveMs = Date.now() - t0;
  };
  let inFlight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  const write = (): Promise<void> => {
    out.rev++;
    if (!inFlight) {
      inFlight = saveAndTidy().finally(() => { inFlight = null; });
      return inFlight;
    }
    queued ??= inFlight.then(() => { queued = null; return write(); }, () => { queued = null; return write(); });
    return queued;
  };
  let soon: ReturnType<typeof setTimeout> | null = null;
  /** Save the whole file in the background: every 2 s while small; for a big file, rest 4× as long as a save takes. */
  const writeSoon = () => {
    out.rev++;
    soon ??= setTimeout(() => { soon = null; write().catch((e) => console.error('[db] background save failed', e)); }, Math.max(2000, lastSaveMs * 4));
  };
  let lines: string[] = [];
  let flushing: Promise<void> | null = null;
  /** A registration or check-in: one short line appended to the journal (batched with others arriving at the same moment).
   *  `defer` (bulk scans) changes nothing locally — the append is already ~free and is the durability record;
   *  the hosted store uses it to coalesce whole-document persists into one per batch. */
  const journal = (e: JournalEntry, _opts?: { defer?: boolean }): Promise<void> => {
    out.rev++;
    e.seq = ++seq;
    lines.push(JSON.stringify(e));
    flushing ??= new Promise<void>((resolve, reject) => setImmediate(() => {
      const chunk = lines.join('\n') + '\n';
      lines = [];
      flushing = null;
      fs.promises.appendFile(path.join(dir, base + gen), chunk).then(resolve, reject);
    }));
    const p = flushing;
    writeSoon();
    return p;
  };
  const flushNow = () => { if (soon) { clearTimeout(soon); soon = null; } return write(); };
  // rev: goes up on every change (for lists that are kept ready-made, e.g. the admin's runner list)
  const out = Object.assign(db, { write, writeSoon, journal, flushNow, rev: 0 });
  if (changed) await out.write();
  return out;
}

export function applyEntry(data: Schema, byId: Map<string, Participant>, e: JournalEntry) {
  if (e.add && !byId.has(e.add.id)) { data.participants.push(e.add); byId.set(e.add.id, e.add); }
  if (e.dup && !data.duplicates.some((d) => d.id === e.dup!.id)) data.duplicates.push(e.dup);
  if (e.p) { const p = byId.get(e.p.id); if (p) Object.assign(p, e.p.set); }
  if (e.tx) (data.transactions ??= []).push(e.tx);
  if (e.jobs?.length) (data.printJobs ??= []).push(...e.jobs);
  if (e.nextNumber !== undefined) data.print = { ...data.print, nextNumber: e.nextNumber };
}

/**
 * One-off: "staff" was renamed to "volunteer". Converts old accounts in place:
 * role staff → volunteer, username staffN → volunteerN, the old default password
 * staff123 → volunteer123, and the "issued by" names on participants.
 */
function migrateStaffToVolunteer(data: Schema): boolean {
  let changed = false;
  const renamed = new Map<string, string>();
  for (const u of data.users) {
    if ((u.role as string) === 'staff') {
      u.role = 'volunteer';
      changed = true;
    }
    const m = u.username.match(/^staff(\d*)$/);
    if (m) {
      const next = `volunteer${m[1]}`;
      if (!data.users.some((x) => x.username === next)) {
        renamed.set(u.username, next);
        u.username = next;
        changed = true;
        if (bcrypt.compareSync('staff123', u.passwordHash)) u.passwordHash = bcrypt.hashSync('volunteer123', 10);
      }
    }
  }
  if (renamed.size) {
    for (const p of data.participants) {
      for (const k of ['tshirtIssuedBy', 'certificateIssuedBy'] as const) {
        const v = p[k];
        if (v && renamed.has(v)) p[k] = renamed.get(v);
      }
    }
  }
  return changed;
}
import type { PostgresDb } from './postgresDb.ts';

/**
 * The database handle used everywhere: either the local JSON+journal store
 * (Mac/event-day mode) or the Supabase Postgres document store (Vercel mode).
 * Both expose the same surface; the hosted store additionally provides
 * `beginRequest()`, which the Vercel entrypoint calls before each request.
 * (Neon was the previous hosted backend — see server/neonDb.ts, now only used
 * by server/migrate-neon-to-supabase.ts as the migration source reader.)
 */
export type Db = Awaited<ReturnType<typeof openDb>> | PostgresDb;
export const dbHasBeginRequest = (db: Db): db is PostgresDb => 'beginRequest' in db && typeof (db as PostgresDb).beginRequest === 'function';
