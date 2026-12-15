import type { Db } from './db.ts';
import type { Participant, SheetBackupStatus } from '../shared/types.ts';
import { ValidationError } from './logic.ts';

/**
 * Backup: every registration from the form is also added as a row to a Google Sheet.
 * Connected through a small Google Apps Script "web app" in that Sheet (Admin → Reg form shows the script),
 * so RunPass never holds a Google password or key. Off until the admin pastes the web app address and turns it on.
 * A failed copy is tried again every minute; it never holds up a registration.
 */
export const BACKUP_COLUMNS = ['Registered at', 'Name', 'Phone', 'Date of birth', 'Age', 'T-shirt size', 'Gender', 'Emergency contact', 'Emergency phone', 'QR code', 'Username'];
/** A cell the Sheet won't read as a formula (=, +, -, @ at the start). */
const cell = (v: string | number) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v);
const row = (p: Participant) => [p.submittedAt, p.name, p.phone, p.dob ?? '', p.age ?? '', p.tshirtSize, p.gender ?? '', p.emergencyName ?? '', p.emergencyPhone ?? '', p.barcode, p.username ?? ''].map(cell);

const cfg = (db: Db) => ({ enabled: false, url: '', ...db.data.settings?.sheetBackup });
/** Registrations from the form (they have a login) that are not in the Sheet yet. */
const pending = (db: Db) => db.data.participants.filter((p) => p.username && p.dob && !p.backedUpAt);

export function status(db: Db): SheetBackupStatus {
  const c = cfg(db);
  const all = db.data.participants.filter((p) => p.username && p.dob);
  return { enabled: c.enabled, url: c.url, backedUp: all.filter((p) => p.backedUpAt).length, waiting: all.length - all.filter((p) => p.backedUpAt).length, lastAt: c.lastAt, lastError: c.lastError };
}

export function validUrl(raw: string): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  let u: URL;
  try { u = new URL(s); } catch { throw new ValidationError('Paste the web app address from Apps Script (Deploy → Web app → URL)'); }
  const google = u.protocol === 'https:' && u.hostname === 'script.google.com' && /^\/macros\/s\/[\w-]+\/exec$/.test(u.pathname);
  const local = process.env.SHEET_BACKUP_ALLOW_ANY_URL === '1' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
  if (!google && !local) throw new ValidationError('The address must look like https://script.google.com/macros/s/…/exec');
  return u.toString();
}

export async function save(db: Db, patch: { enabled?: unknown; url?: unknown }) {
  const c = cfg(db);
  if (patch.url !== undefined) c.url = validUrl(String(patch.url));
  if (patch.enabled !== undefined) c.enabled = !!patch.enabled;
  if (c.enabled && !c.url) throw new ValidationError('Paste the Google Sheet web app address first');
  db.data.settings = { ...db.data.settings, sheetBackup: c };
  await db.write();
  if (c.enabled) kick(db);
  return status(db);
}

let busy = false;
/** Sends what is waiting, 50 rows at a time. */
export async function flush(db: Db): Promise<void> {
  const c = cfg(db);
  if (busy || !c.enabled || !c.url) return;
  busy = true;
  try {
    let todo: Participant[] = [];
    let at = 0;
    for (;;) {
      // one look through the runners per round (not per batch): with 100 000 sign-ups that look is the slow part
      if (at >= todo.length) { todo = pending(db); at = 0; }
      const batch = todo.slice(at, at + 200).filter((p) => !p.backedUpAt);
      at += 200;
      if (!batch.length) { if (!todo.length) break; continue; }
      let error = '';
      try {
        const res = await fetch(c.url, {
          method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, // Apps Script reads e.postData.contents
          body: JSON.stringify({ columns: BACKUP_COLUMNS, rows: batch.map(row) }), signal: AbortSignal.timeout(30_000),
        });
        const text = await res.text();
        if (!res.ok) error = `The Google Sheet answered ${res.status}`;
        else {
          let ok = false;
          try { ok = JSON.parse(text)?.ok === true; } catch { /* not JSON: a Google sign-in page, wrong access setting */ }
          if (!ok) error = 'The Google Sheet did not confirm – check the web app is deployed with access "Anyone"';
        }
      } catch (e) {
        error = `Could not reach the Google Sheet: ${(e as Error).message}`;
      }
      const now = new Date().toISOString();
      const s = { ...cfg(db), lastAt: now };
      if (error) {
        s.lastError = error;
        for (const p of batch) p.backupError = error;
      } else {
        delete s.lastError;
        for (const p of batch) { p.backedUpAt = now; delete p.backupError; }
      }
      db.data.settings = { ...db.data.settings, sheetBackup: s };
      db.writeSoon();
      if (error) break; // try again in a minute
    }
  } finally {
    busy = false;
  }
}
let soon: ReturnType<typeof setTimeout> | null = null;
/** A new registration: copy it in a moment (several sign-ups together go as one batch). */
export function kick(db: Db) {
  soon ??= setTimeout(() => { soon = null; flush(db).catch(() => {}); }, 1500);
}
export function start(db: Db) {
  setInterval(() => flush(db).catch(() => {}), Number(process.env.SHEET_BACKUP_RETRY_MS ?? 60_000)).unref();
}

/** What the admin pastes into the Google Sheet (Extensions → Apps Script). */
export const APPS_SCRIPT = `// RunPass backup – adds every registration as a row to this Sheet.
// Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone → copy the Web app URL into RunPass.
function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var data = JSON.parse(e.postData.contents);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    if (sheet.getLastRow() === 0) sheet.appendRow(data.columns);
    if (data.rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, data.rows.length, data.columns.length).setValues(data.rows);
    return ContentService.createTextOutput(JSON.stringify({ ok: true, added: data.rows.length })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}`;
