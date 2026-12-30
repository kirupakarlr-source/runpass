import crypto from 'node:crypto';
import { hashRunnerPassword, verifyPassword } from './hashPool.ts';
import type { Db } from './db.ts';
import {
  FORM_TSHIRT_SIZES,
  GENDER,
  DEFAULT_BARCODE_PREFIX,
  DEFAULT_FORM_QUESTIONS,
  DEFAULT_BOX_LABELS,
  DEFAULT_POINT_NAMES,
  MAX_SCAN_POINTS,
  type ScanPoint,
  type DuplicateLog,
  type Participant,
  type RegisterResult,
  type RegistrationInput,
  type ScanResult,
  type ScanTransaction,
  type ScratchCard,
  type ScratchView,
  type Gender,
  type TshirtSize,
  type NotificationKind,
  type RegQuestion,
  type TplSnapshot,
} from '../shared/types.ts';
import { DEFAULT_NUMBERING } from '../shared/print.ts';
import { DEFAULT_TEMPLATES, localeForLang, renderTemplate, type MessageTemplates, type TemplateVariants } from '../shared/messages.ts';
import { fmtTime } from './time.ts';
import { autoTranslate, type AutoLang } from './translate.ts';

// No 0/O/1/I to avoid misreads when typed by hand.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomBarcode(prefix = DEFAULT_BARCODE_PREFIX, suffix = ''): string {
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return suffix ? `${prefix}-${s}-${suffix}` : `${prefix}-${s}`;
}

export const normEmail = (e: string) => String(e ?? '').trim().toLowerCase();
export const normPhone = (p: string) => String(p ?? '').replace(/\D/g, '');
export const normBarcode = (b: string) => String(b ?? '').trim().toUpperCase();

/** Short content hash for versioned, immutable asset URLs (ad posters). */
export const assetVersion = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

export type ScratchSlot = 'first' | 'finish';
const slotAssignedId = (p: Participant, slot: ScratchSlot) =>
  slot === 'finish' ? p.scratchFinishCardId ?? p.scratchFinish?.cardId : p.scratchCardId ?? p.scratch?.cardId;
const slotReveal = (p: Participant, slot: ScratchSlot) => (slot === 'finish' ? p.scratchFinish : p.scratch);

/**
 * This runner's scratch card for a slot, or a newly assigned one:
 *  - 'first': from their first login on /me
 *  - 'finish': a second card, unlocked at check-out (certificate received)
 * The card they already have if still active, otherwise a random pick among the least-used
 * active cards — so runners shuffle evenly across all cards (1st runner → one card, next →
 * another, 10th → the 10th). The finish card also avoids repeating their first card when
 * another option exists. Assignment itself is persisted by the caller.
 */
export function assignedScratchCard(db: Db, p: Participant, slot: ScratchSlot = 'first'): ScratchCard | undefined {
  const cards = (db.data.settings?.scratchCards ?? []).filter((c) => c.active);
  if (!cards.length) return undefined;
  const existing = cards.find((c) => c.id === slotAssignedId(p, slot));
  if (existing) return existing;
  const counts = new Map<string, number>(cards.map((c) => [c.id, 0]));
  for (const q of db.data.participants) {
    for (const id of [slotAssignedId(q, 'first'), slotAssignedId(q, 'finish')]) {
      if (id && counts.has(id)) counts.set(id, counts.get(id)! + 1);
    }
  }
  const min = Math.min(...counts.values());
  let candidates = cards.filter((c) => counts.get(c.id) === min);
  if (slot === 'finish') {
    const firstId = slotAssignedId(p, 'first');
    const others = candidates.filter((c) => c.id !== firstId);
    if (others.length) candidates = others;
  }
  return candidates[crypto.randomInt(candidates.length)];
}

/** This runner's scratch view for a slot, once a card is assigned (see assignedScratchCard). */
export function scratchFor(db: Db, p: Participant, slot: ScratchSlot = 'first'): ScratchView | undefined {
  const cards = (db.data.settings?.scratchCards ?? []).filter((c) => c.active);
  const card = cards.find((c) => c.id === slotAssignedId(p, slot));
  if (!card) return undefined;
  const orderedHere = new Set((db.data.orders ?? []).filter((o) => o.participantId === p.id && o.cardId === card.id).map((o) => o.product));
  const slots = (card.products ?? []).slice(0, 3);
  const serve = (v: string) => (/^https?:\/\//.test(v) && !/\.private\.blob\.vercel-storage\.com/.test(v) ? v : undefined);
  return { cardId: card.id, display: card.display ?? '', phone: card.phone, imageUrl: card.imageDataUrl ? (serve(card.imageDataUrl) ?? `/api/scratch/${card.id}/image?v=${assetVersion(card.imageDataUrl)}`) : null, products: slots.map((img, i) => serve(img) ?? `/api/scratch/${card.id}/products/${i}/image?v=${assetVersion(img)}`), orderable: slots.map((_, i) => Boolean(card.productVendors?.[i]?.trim())), ordered: slots.map((_, i) => orderedHere.has(i)), revealed: slotReveal(p, slot)?.cardId === card.id };
}

/** Older saves held one plain string per kind; those are the English variant, the rest starts empty. */
const variantOf = (v: unknown, def: TemplateVariants): TemplateVariants => {
  if (typeof v === 'string') return { en: v, ta: '', hi: '' };
  if (v && typeof v === 'object') { const o = v as Partial<TemplateVariants>; return { en: String(o.en ?? ''), ta: String(o.ta ?? ''), hi: String(o.hi ?? '') }; }
  return { ...def };
};

/** Admin → Messages templates (per language), with the defaults filling anything not saved yet. */
export const messageTemplates = (db: Db): MessageTemplates => ({
  barcode: variantOf(db.data.messages?.barcode, DEFAULT_TEMPLATES.barcode),
  checkin: variantOf(db.data.messages?.checkin, DEFAULT_TEMPLATES.checkin),
  checkout: variantOf(db.data.messages?.checkout, DEFAULT_TEMPLATES.checkout),
  duplicate: variantOf(db.data.messages?.duplicate, DEFAULT_TEMPLATES.duplicate),
  vendor: variantOf(db.data.messages?.vendor, DEFAULT_TEMPLATES.vendor),
});

/** The picked language's text for a template kind (falling back to English; duplicate → registration). */
export function templateVariant(db: Db, kind: keyof MessageTemplates, lang = 'en'): string {
  const t = messageTemplates(db);
  const pick = (v: TemplateVariants) => (lang === 'ta' || lang === 'hi' ? v[lang] : '') || v.en;
  if (kind === 'duplicate') return pick(t.duplicate) || pick(t.barcode);
  return pick(t[kind]);
}

/** Only the picked non-English variant ('' when none was written), for localizing older messages. */
export function localizedTemplateText(db: Db, kind: keyof MessageTemplates, lang = 'en'): string {
  if (lang !== 'ta' && lang !== 'hi') return '';
  const t = messageTemplates(db);
  return kind === 'duplicate' ? t.duplicate[lang] || t.barcode[lang] : t[kind][lang];
}

const translationInFlight = new Map<string, Promise<string>>();

/**
 * Fill one blank Tamil/Hindi variant by auto-translating its English text, and store it back on the
 * template so it is translated once only. Returns the variant text ('' when unavailable: the caller
 * then falls back to English). Duplicate follows the same rule as templateVariant: an empty English
 * duplicate uses the registration template (and its translation).
 */
export async function ensureTemplateTranslation(db: Db, kind: keyof MessageTemplates, lang: string): Promise<string> {
  if (lang !== 'ta' && lang !== 'hi') return templateVariant(db, kind, lang);
  const target: AutoLang = lang;
  const templates = messageTemplates(db);
  const sourceKind: keyof MessageTemplates = kind === 'duplicate' && !templates.duplicate.en.trim() ? 'barcode' : kind;
  const existing = templates[sourceKind][target];
  if (existing.trim()) return existing;
  const source = templates[sourceKind].en;
  if (!source.trim()) return '';
  const key = `${sourceKind}:${target}:${crypto.createHash('sha256').update(source).digest('hex')}`;
  let job = translationInFlight.get(key);
  if (!job) {
    job = (async () => {
      const translated = await autoTranslate(source, target);
      if (!translated) return '';
      const cur = messageTemplates(db);
      if (!cur[sourceKind][target].trim()) {
        cur[sourceKind] = { ...cur[sourceKind], [target]: translated };
        db.data.messages = cur;
        db.writeSoon();
      }
      return translated;
    })();
    translationInFlight.set(key, job);
    void job.finally(() => translationInFlight.delete(key));
  }
  return job;
}

/** Auto-fill every blank Tamil/Hindi variant (used when the admin saves templates). */
export async function ensureMessageTranslations(db: Db, targets: Array<'ta' | 'hi'> = ['ta', 'hi']): Promise<void> {
  await Promise.all(
    (['barcode', 'checkin', 'checkout', 'duplicate', 'vendor'] as (keyof MessageTemplates)[]).flatMap((kind) =>
      targets.map((lang) => ensureTemplateTranslation(db, kind, lang)),
    ),
  );
}

/** Auto-fill the translations a runner's notifications need, in their chosen language. */
export async function ensureNotificationTranslations(db: Db, p: Participant, lang: string): Promise<void> {
  if (lang !== 'ta' && lang !== 'hi') return;
  const kinds = new Set((p.notifications ?? []).map((n) => (n.kind === 'registered' ? 'barcode' : n.kind) as keyof MessageTemplates));
  await Promise.all([...kinds].map((kind) => ensureTemplateTranslation(db, kind, lang)));
}

/** The raw {placeholder} values of one runner's message, captured at send time (times as ISO). */
export const templateSnapshotFor = (p: Participant): TplSnapshot => ({
  name: p.name,
  barcode: p.barcode,
  bib: p.printNumber,
  size: p.tshirtSize || undefined,
  checkinAt: p.tshirtIssuedAt,
  checkoutAt: p.certificateIssuedAt,
  phone: p.phone,
});

/** Snapshot → renderable values in one language (times formatted for that language). */
export const formatTplValues = (snap: TplSnapshot, lang = 'en') => ({
  name: snap.name,
  barcode: snap.barcode,
  bib: snap.bib,
  size: snap.size,
  checkinTime: fmtTime(snap.checkinAt, localeForLang(lang)),
  checkoutTime: fmtTime(snap.checkoutAt, localeForLang(lang)),
  item: snap.item,
  placedTime: snap.placedAt ? fmtTime(snap.placedAt, localeForLang(lang)) : undefined,
  phone: snap.phone,
});

/** The {placeholder} values of one runner's message, at send time (English rendering). */
export const templateValuesFor = (p: Participant) => formatTplValues(templateSnapshotFor(p), 'en');

/**
 * The rendered message text for a notification kind in one language, or undefined when the admin left
 * that template empty (nothing is sent). The duplicate message falls back to the registration text.
 */
export function renderedMessage(db: Db, p: Participant, kind: NotificationKind, lang = 'en'): string | undefined {
  const raw = templateVariant(db, kind === 'registered' ? 'barcode' : kind, lang);
  const text = renderTemplate(raw, formatTplValues(templateSnapshotFor(p), lang)).trim();
  return text || undefined;
}

/**
 * Older registrations (imported / from before these messages existed) may reach their page with
 * milestone messages missing — most commonly the registration message above the barcode.
 * Rebuilds the missing ones from the milestones they actually passed (registered → checked in →
 * checked out), rendered with the current Admin → Messages texts. Already-read, so nothing looks
 * spuriously "new". Returns the completed list, or undefined when nothing was missing.
 */
export function backfillNotifications(db: Db, p: Participant): Participant['notifications'] {
  const existing = p.notifications ?? [];
  const have = new Set(existing.map((n) => n.kind));
  const missing: NonNullable<Participant['notifications']>[number][] = [];
  const add = (kind: NotificationKind, at?: string) => {
    if (!at || have.has(kind)) return;
    const text = renderedMessage(db, p, kind); // an emptied template means the admin chose not to send it
    if (text) missing.push({ id: crypto.randomUUID(), kind, at, read: true, text, tpl: templateSnapshotFor(p) });
  };
  add('registered', p.submittedAt || p.tshirtIssuedAt || p.certificateIssuedAt);
  add('checkin', p.tshirtIssuedAt);
  add('checkout', p.certificateIssuedAt);
  if (!missing.length) return undefined;
  return [...existing, ...missing].sort((a, b) => a.at.localeCompare(b.at));
}

export class ValidationError extends Error {}

/** Called after every new registration (the registration form). */
export const onRegistered: ((p: Participant) => void)[] = [];
/** Called after every logged duplicate attempt (same email or phone as an existing registration). */
export const onDuplicate: ((d: DuplicateLog) => void)[] = [];
/**
 * Called for every SUCCESSFUL entry / exit scan, synchronously and before the write, so anything
 * a hook adds (the print job) is saved in the same write as the scan itself. Never for amber/red.
 */
export const onScan: ((tx: ScanTransaction, p: Participant) => void)[] = [];

/** Bib numbers: from Admin (Reg form / Printer), e.g. 1001 – 9999. */
export const bibRange = (db: Db) => ({ ...DEFAULT_NUMBERING, ...db.data.print?.settings?.numbering });
/**
 * The next free bib number: above every number already given in the range, and above the counter when the counter
 * belongs to this range. Removing runners clears the counter, so the numbers they held at the top are given again.
 */
export function nextBib(db: Db): number {
  const n = bibRange(db);
  let maxIn = 0;
  for (const p of db.data.participants) if (p.printNumber && p.printNumber >= n.from && p.printNumber <= n.to && p.printNumber > maxIn) maxIn = p.printNumber;
  const counter = db.data.print?.nextNumber;
  const fromCounter = counter !== undefined && counter >= n.from && counter <= n.to + 1 ? counter : n.from;
  return Math.max(n.from, maxIn + 1, fromCounter);
}
/** Check-in: the runner gets the next bib number (in check-in order). Keeps one they already have. */
export function giveBib(db: Db, p: Participant): void {
  if (p.printNumber) return;
  const n = bibRange(db);
  const c = db.data.print?.nextNumber;
  // fast path for a rush: the counter, when it belongs to this range; otherwise one full look (rare)
  const next = c !== undefined && c >= n.from && c <= n.to + 1 && c > 0 ? c : nextBib(db);
  if (next > n.to) return; // range full – widen it in Admin
  p.printNumber = next;
  index(db).number.set(next, p);
  db.data.print = { ...db.data.print, nextNumber: next + 1 };
}

/**
 * Saves a successful scan. Fast path: one journal line with just what changed (the participant's fields, the
 * transaction, the print job) – instant even with 100 000 runners; the whole file follows in the background.
 */
async function recordScan(db: Db, type: ScanTransaction['type'], p: Participant, at: string, by: string, set: Partial<Participant>, point?: string, defer = false) {
  const tx: ScanTransaction = { id: crypto.randomUUID(), type, ...(point ? { point } : {}), participantId: p.id, barcode: p.barcode, at, by };
  (db.data.transactions ??= []).push(tx);
  const jobs = (db.data.printJobs ??= []);
  const jobsBefore = jobs.length;
  const numBefore = p.printNumber;
  const notesBefore = p.notifications?.length ?? 0;
  for (const hook of onScan) {
    try {
      hook(tx, p);
    } catch (e) {
      console.error('[scan hook]', e); // a hook problem never undoes a successful scan
    }
  }
  // a hook that gave out bib numbers may have changed other runners too – then save everything (rare).
  // In a deferred bulk batch that full save happens once at the end (flushNow in scanBatch) instead of per code.
  if (!defer && (p.printNumber !== numBefore || jobs.length < jobsBefore)) return db.write();
  if ((p.notifications?.length ?? 0) !== notesBefore) set = { ...set, notifications: p.notifications };
  if (p.printNumber) set = { ...set, printNumber: p.printNumber };
  const next = db.data.print?.nextNumber;
  return db.journal({ p: { id: p.id, set }, tx, jobs: jobs.slice(jobsBefore), ...(next !== undefined ? { nextNumber: next } : {}) }, { defer });
}

/** 10-digit Indian mobile number: "+91 98400 12345", "098400 12345" → "9840012345". '' if it isn't one. */
export function indianMobile(raw: string): string {
  let d = normPhone(raw);
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}

/** Age in whole years on a given day (default today), from YYYY-MM-DD. */
export function ageOn(dob: string, on = new Date()): number {
  const [y, m, d] = dob.split('-').map(Number);
  let age = on.getFullYear() - y;
  if (on.getMonth() + 1 < m || (on.getMonth() + 1 === m && on.getDate() < d)) age--;
  return age;
}

/** A real calendar date, YYYY-MM-DD, not in the future, age 1–120. '' otherwise. */
export function validDob(raw: string): string {
  const s = String(raw ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  const age = ageOn(s);
  return age >= 1 && age <= 120 ? s : '';
}

const cleanText = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The answer a participant gave to a question (core fields map to their columns). '' when none. */
function answerOf(p: Participant, q: RegQuestion): string {
  if (q.core && q.key) {
    const v = (p as unknown as Record<string, unknown>)[q.key];
    return v == null ? '' : String(v);
  }
  return String(p.answers?.[q.label] ?? '');
}

/** Live taken/remaining counts for every choice question that has any per-option limit set
 *  (Admin → Reg form → Questions). Served on /api/event (public counters) and the admin API. */
export function choiceQuotas(db: Db, questions: RegQuestion[] = regFormQuestions(db)): import('../shared/types.ts').ChoiceQuota[] {
  const out: import('../shared/types.ts').ChoiceQuota[] = [];
  for (const q of questions) {
    if (q.type !== 'choice' || !q.limits) continue;
    const opts = (q.options ?? []).map((o) => String(o).trim()).filter(Boolean);
    const taken = new Map<string, number>();
    for (const p of db.data.participants) {
      if (q.core && p.primaryId) continue; // companions don't consume core-choice seats (Stall Size)
      const a = answerOf(p, q);
      if (a) taken.set(a, (taken.get(a) ?? 0) + 1);
    }
    out.push({
      questionId: q.id, label: q.label,
      options: opts.map((o) => {
        const limit = q.limits?.[o];
        const t = taken.get(o) ?? 0;
        return { option: o, limit: limit ?? null, taken: t, remaining: limit == null ? null : Math.max(0, limit - t) };
      }),
    });
  }
  return out;
}

/** Seat-limit guard run at registration time (after validation, inside register's atomic section):
 *  throws when the chosen option has no seats left. `also` counts same-batch companions against
 *  the same limit, so a family registering together can't overbook an option. */
export function assertQuotaAvailable(db: Db, questions: RegQuestion[], v: ReturnType<typeof validate>, also: Array<ReturnType<typeof validate>> = []): void {
  for (const q of questions) {
    if (q.type !== 'choice' || !q.limits || !q.included) continue;
    const chosenOf = (x: ReturnType<typeof validate>) => (q.core && q.key ? String((x as unknown as Record<string, unknown>)[q.key] ?? '') : String(x.answers?.[q.label] ?? ''));
    const chosen = chosenOf(v);
    if (!chosen) continue;
    const limit = q.limits[chosen];
    if (limit == null) continue;
    // Companions inherit the primary's core choice (Stall Size) without consuming a seat;
    // their own custom-question answers DO count.
    let taken = also.filter((x) => !q.core && chosenOf(x) === chosen).length;
    for (const p of db.data.participants) if (answerOf(p, q) === chosen && !(q.core && p.primaryId)) taken++;
    if (taken >= limit) throw new ValidationError(`${q.label}: "${chosen}" is full — please choose another option`);
  }
}

/** The registration form's questions (Admin → Reg form → Questions), or the built-in defaults until edited. */
export function regFormQuestions(db: Db): RegQuestion[] {
  const stored = db.data.settings?.regFormQuestions;
  return stored?.length ? stored : DEFAULT_FORM_QUESTIONS;
}

/** A real calendar date (no age limits – for custom date questions). '' otherwise. */
function validDateOnly(raw: string): string {
  const s = String(raw ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? s : '';
}

/**
 * The registration form: every answer checked, cleaned and normalised, honouring which core questions
 * the admin included (name/phone/DOB are essential and always checked). Throws ValidationError.
 */
export function validate(input: RegistrationInput, questions: RegQuestion[] = DEFAULT_FORM_QUESTIONS) {
  const byKey = new Map(questions.filter((q) => q.core && q.key).map((q) => [q.key!, q]));
  const inc = (key: string) => byKey.get(key)?.included !== false;
  const reqd = (key: string) => byKey.get(key)?.required !== false;
  const opts = (key: string, fallback: readonly string[]): string[] => {
    const o = (byKey.get(key)?.options ?? []).map((x) => String(x).trim()).filter(Boolean);
    return o.length ? o : [...fallback];
  };
  const name = cleanText(input?.name, 100);
  if (name.length < 2) throw new ValidationError('Please enter your full name');
  const phone = indianMobile(input?.phone);
  if (!phone) throw new ValidationError('Phone number: 10 digits, e.g. 98400 12345');
  const dob = validDob(input?.dob);
  if (!dob) throw new ValidationError('Please choose a valid date of birth');
  let size = '';
  if (inc('tshirtSize')) {
    size = String(input?.tshirtSize ?? '').trim().toUpperCase();
    const so = opts('tshirtSize', FORM_TSHIRT_SIZES).map((s) => s.toUpperCase());
    if ((size && !so.includes(size)) || (!size && reqd('tshirtSize'))) throw new ValidationError(`Please choose a T-shirt size (${so.join(', ')})`);
  }
  let gender = '';
  if (inc('gender')) {
    gender = String(input?.gender ?? '').trim();
    const go = opts('gender', GENDER);
    if ((gender && !go.includes(gender)) || (!gender && reqd('gender'))) throw new ValidationError('Please choose your gender');
  }
  let emergencyName = '';
  if (inc('emergencyName')) {
    emergencyName = cleanText(input?.emergencyName, 100);
    if ((reqd('emergencyName') || emergencyName) && emergencyName.length < 2) throw new ValidationError('Please enter the emergency contact’s name');
  }
  let emergencyPhone = '';
  if (inc('emergencyPhone')) {
    emergencyPhone = indianMobile(input?.emergencyPhone);
    if (!emergencyPhone && (reqd('emergencyPhone') || String(input?.emergencyPhone ?? '').trim())) throw new ValidationError('Emergency contact phone: 10 digits, e.g. 98400 12345');
  }
  // custom questions: answers are stored by label (the census reads them by question label)
  const answers: Record<string, string> = {};
  const rawAnswers = input?.answers && typeof input.answers === 'object' ? input.answers : {};
  for (const q of questions) {
    if (q.core || !q.included) continue;
    const raw = String(rawAnswers[q.id] ?? '');
    let val = '';
    if (q.type === 'choice') {
      val = cleanText(raw, 60);
      const o = (q.options ?? []).map((x) => String(x).trim()).filter(Boolean);
      if (val && !o.includes(val)) throw new ValidationError(`${q.label}: please choose one of the options`);
    } else if (q.type === 'date') {
      val = validDateOnly(raw);
      if (raw.trim() && !val) throw new ValidationError(`${q.label}: please choose a valid date`);
    } else if (q.type === 'number') {
      const t = raw.trim();
      if (t && !/^-?\d+(\.\d+)?$/.test(t)) throw new ValidationError(`${q.label}: please enter a number`);
      val = t;
    } else if (q.type === 'tel') {
      val = raw.trim() ? indianMobile(raw) : '';
      if (raw.trim() && !val) throw new ValidationError(`${q.label}: 10 digits, e.g. 98400 12345`);
    } else {
      val = cleanText(raw, 500);
    }
    if (q.required && !val) throw new ValidationError(`${q.label} is required`);
    if (val) answers[q.label] = val;
  }
  return {
    name, email: '', phone, dob, age: ageOn(dob), tshirtSize: size as TshirtSize,
    gender: gender as Gender, emergencyName, emergencyPhone,
    ...(Object.keys(answers).length ? { answers } : {}),
  };
}

/** Login name: the first 3 letters of the name + "_swadeshi" (Nirmesh → nir_swadeshi). Taken → nir_swadeshi2, 3 … */
export function usernameBase(name: string): string {
  const letters = name.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
  return `${letters.slice(0, 3) || 'run'}_swadeshi`;
}
/** Password: a random 5-digit number, unique across all runners (`extraHashes` = same-batch companions). */
export async function makePassword(db: Db, extraHashes: string[] = []): Promise<string> {
  const existing: string[] = [...extraHashes];
  for (const p of db.data.participants) if (p.passwordHash) existing.push(p.passwordHash);
  for (let tries = 0; tries < 200; tries++) {
    const pw = String(crypto.randomInt(10000, 100000));
    let collision = false;
    for (const hash of existing) {
      if (await verifyPassword(pw, hash)) { collision = true; break; }
    }
    if (!collision) return pw;
  }
  // last resort: keep trying until unique (should never happen in practice)
  for (;;) {
    const pw = String(crypto.randomInt(10000, 100000));
    let collision = false;
    for (const hash of existing) {
      if (await verifyPassword(pw, hash)) { collision = true; break; }
    }
    if (!collision) return pw;
  }
}

/**
 * All check-then-write steps below run synchronously on the in-memory data
 * (no await between the check and the mutation). Node runs one JS task at a
 * time, so two simultaneous requests can never both pass the check. The disk
 * write happens afterwards; lowdb serialises writes.
 */
/**
 * Look-ups by email / phone / barcode in constant time, so a list of 100 000 people is as fast as 10.
 * Kept up to date by register(); rebuilt when the list is replaced (e.g. after removing people).
 */
type Index = {
  list: Participant[]; len: number; email: Map<string, Participant>; phone: Map<string, Participant>; barcode: Map<string, Participant>; username: Map<string, Participant>;
  id: Map<string, Participant>; number: Map<number, Participant>; nextSuffix: Map<string, number>; // id, bib number, next free login number per name start
};
let idx: Index | null = null;
function index(db: Db): Index {
  const list = db.data.participants;
  if (idx && idx.list === list && idx.len === list.length) return idx;
  const email = new Map<string, Participant>();
  const phone = new Map<string, Participant>();
  const barcode = new Map<string, Participant>();
  const username = new Map<string, Participant>();
  const id = new Map<string, Participant>();
  const number = new Map<number, Participant>();
  for (const p of list) {
    id.set(p.id, p);
    if (p.printNumber) number.set(p.printNumber, p);
    if (p.email && !email.has(p.email)) email.set(p.email, p);
    if (p.phone && !phone.has(p.phone)) phone.set(p.phone, p);
    if (p.username) username.set(p.username, p);
    barcode.set(p.barcode, p);
  }
  idx = { list, len: list.length, email, phone, barcode, username, id, number, nextSuffix: new Map() };
  return idx;
}
/** The registration that a duplicate entry matched (same email, else same phone). */
export function findExisting(db: Db, email: string, phone: string): Participant | undefined {
  const i = index(db);
  return (email ? i.email.get(email) : undefined) ?? (phone ? i.phone.get(phone) : undefined);
}

/** Rebuild the look-ups (after many bib numbers changed at once, e.g. "start the numbers again"). */
export function resetIndex(): void { idx = null; }

/** The participant with this id. */
export function findById(db: Db, id: string): Participant | undefined {
  return index(db).id.get(id);
}
/** The runner with this login name (lower case). */
export function findByUsername(db: Db, username: string): Participant | undefined {
  return index(db).username.get(String(username ?? '').trim().toLowerCase());
}
/** The runner registered with this phone number. */
export function findByPhone(db: Db, phone: string): Participant | undefined {
  const d = indianMobile(phone) || normPhone(phone);
  return d ? index(db).phone.get(d) : undefined;
}
/** A free login name for this name: nir_swadeshi, nir_swadeshi2, nir_swadeshi3 … */
export function freeUsername(db: Db, name: string): string {
  const base = usernameBase(name);
  const ix = index(db);
  const taken = ix.username;
  if (!taken.has(base)) return base;
  let n = ix.nextSuffix.get(base) ?? 2; // remembered, so the 25 000th "aru…" doesn't try 25 000 names
  while (taken.has(`${base}${n}`)) n++;
  ix.nextSuffix.set(base, n + 1);
  return `${base}${n}`;
}
/** Gives a runner a (new) login: their login name stays, the password is new. Returns the password once – only its hash is kept. */
export async function issueLogin(db: Db, p: Participant): Promise<string> {
  const password = await makePassword(db);
  const hash = await hashRunnerPassword(password);
  if (!p.username) {
    p.username = freeUsername(db, p.name || 'run'); // after the await: no one else can take it in between (one JS task at a time)
    index(db).username.set(p.username, p);
  }
  p.passwordHash = hash;
  p.sessionVersion = (p.sessionVersion ?? 0) + 1;
  delete p.loginFails;
  delete p.lockedUntil;
  return password;
}

export async function register(db: Db, raw: RegistrationInput, lang = 'en'): Promise<RegisterResult> {
  const questions = regFormQuestions(db);
  const v = validate(raw, questions);
  // Extra people on the same submission (companions): each is a full separate runner account
  // sharing this phone/emergency contact — own QR, username, password and /me page.
  const rawCompanions = Array.isArray(raw?.companions) ? raw.companions.slice(0, 1) : []; // at most ONE extra person per registration
  const companionInputs = rawCompanions.map((c) => {
    const ownPhone = indianMobile(String(c?.phone ?? '')) || '';
    const cv = validate(
      { ...raw, name: String(c?.name ?? ''), dob: String(c?.dob ?? ''), tshirtSize: v.tshirtSize, gender: String(c?.gender ?? ''), answers: c?.answers ?? {}, phone: ownPhone || v.phone, emergencyName: v.emergencyName, emergencyPhone: v.emergencyPhone },
      questions,
    );
    // The extra person shares the primary's Stall Size/size answer (no separate seat consumed);
    // their contact phone is their own when given, else the primary's.
    return { ...cv, tshirtSize: v.tshirtSize, phone: ownPhone || v.phone, emergencyName: v.emergencyName, emergencyPhone: v.emergencyPhone };
  });
  assertQuotaAvailable(db, questions, v, companionInputs); // seat limits (per-option totals set in Admin → Questions)
  // all passwords are hashed first, so the check-and-save below runs in one go (two sign-ups at once can't both pass)
  const creds: Array<{ password: string; passwordHash: string }> = [];
  for (let i = 0; i <= companionInputs.length; i++) {
    const password = await makePassword(db, creds.map((c) => c.passwordHash));
    creds.push({ password, passwordHash: await hashRunnerPassword(password) });
  }
  const { participants, duplicates } = db.data;
  const ix = index(db);
  if (ix.phone.has(v.phone)) {
    const entry: DuplicateLog = { id: crypto.randomUUID(), email: '', phone: v.phone, name: v.name || undefined, attemptedAt: new Date().toISOString() };
    duplicates.push(entry);
    for (const hook of onDuplicate) hook(entry);
    await db.journal({ dup: entry }); // one short line – the whole file is saved in the background
    return { ok: false, reason: 'duplicate', message: 'Already registered' };
  }
  // emergency contact phone must not be anyone else's registered number
  if (ix.phone.has(v.emergencyPhone)) {
    throw new ValidationError('This phone number is already registered. If it is yours, use Forgot password to get your login.');
  }
  // seat limits re-checked in the atomic section, counting this batch's companions against the same limits
  assertQuotaAvailable(db, questions, v, companionInputs);
  // auto-translate a missing Tamil/Hindi registration text first, so the success screens can switch language
  await Promise.all([ensureTemplateTranslation(db, 'barcode', 'ta'), ensureTemplateTranslation(db, 'barcode', 'hi')]);
  const prefix = db.data.settings?.barcodePrefix || DEFAULT_BARCODE_PREFIX; // set in Admin → Reg form
  const suffix = db.data.settings?.barcodeSuffix ?? '';
  const freshBarcode = (): string => {
    let b = randomBarcode(prefix, suffix);
    while (ix.barcode.has(b)) b = randomBarcode(prefix, suffix);
    return b;
  };
  const now = new Date().toISOString();
  // Main + companions are created in ONE synchronous block (no awaits): usernames, barcodes and
  // the phone index stay unique across the batch even for identical names.
  const mkParticipant = (val: ReturnType<typeof validate>, cred: { passwordHash: string }, extra: Partial<Participant> = {}): Participant => {
    const barcode = freshBarcode();
    const username = freeUsername(db, val.name);
    const created: Participant = {
      id: crypto.randomUUID(), barcode, ...val, submittedAt: now, username, passwordHash: cred.passwordHash, sessionVersion: 1,
      notifications: [{ id: crypto.randomUUID(), kind: 'registered', at: now }], ...extra,
    };
    const welcome = renderedMessage(db, created, 'registered', lang); // render before indexing (reads the new row's fields)
    created.notifications = [{ ...created.notifications![0], ...(welcome ? { text: welcome } : {}), tpl: templateSnapshotFor(created) }];
    participants.push(created);
    ix.barcode.set(barcode, created);
    ix.username.set(username, created);
    ix.id.set(created.id, created);
    if (!ix.phone.has(created.phone)) ix.phone.set(created.phone, created); // first account on a shared phone is the phone index's owner
    ix.len = participants.length;
    for (const hook of onRegistered) hook(created);
    return created;
  };
  const created = mkParticipant(v, creds[0]);
  const companions = companionInputs.map((cv, i) => {
    const c = mkParticipant(cv, creds[i + 1], { primaryId: created.id });
    return { name: c.name, barcode: c.barcode, username: c.username!, password: creds[i + 1].password, ref: c };
  });
  if (companions.length) created.companionIds = companions.map((c) => c.ref.id);
  const welcome = (created.notifications?.[0] as { text?: string } | undefined)?.text;
  const welcomeVariants = Object.fromEntries((['en', 'ta', 'hi'] as const).map((l) => [l, renderedMessage(db, created, 'registered', l)]).filter(([, x]) => x)) as { en?: string; ta?: string; hi?: string };
  await Promise.all([db.journal({ add: { ...created, ...(companions.length ? { companionIds: created.companionIds } : {}) } }), ...companions.map((c) => db.journal({ add: c.ref }))]);
  return {
    ok: true, barcode: created.barcode, username: created.username!, password: creds[0].password,
    ...(welcome ? { message: welcome } : {}), ...(Object.keys(welcomeVariants).length ? { messageVariants: welcomeVariants } : {}),
    ...(companions.length ? { companions: companions.map(({ name, barcode, username, password }) => ({ name, barcode, username, password })) } : {}),
  };
}

/** A scanned code: the regular barcode (RUN-…), or – with print numbers on – the printed number (1001). */
export function findByCode(db: Db, code: string): Participant | undefined {
  const c = normBarcode(code);
  const byBarcode = index(db).barcode.get(c);
  if (byBarcode || !/^\d{1,8}$/.test(c) || !db.data.print?.settings?.numbering?.enabled) return byBarcode;
  const n = Number(c);
  const hit = index(db).number.get(n);
  return hit?.printNumber === n ? hit : db.data.participants.find((x) => x.printNumber === n);
}

export async function issueTshirt(db: Db, barcode: string, by: string, opts: { defer?: boolean } = {}): Promise<ScanResult> {
  const p = findByCode(db, barcode);
  if (!p) return { color: 'red', reason: 'invalid' };
  if (p.blockedAt) return { color: 'red', reason: 'blocked' };
  if (p.tshirtIssuedAt) return { color: 'amber', kind: 'tshirt', time: p.tshirtIssuedAt, name: p.name };
  p.tshirtIssuedAt = new Date().toISOString();
  p.tshirtIssuedBy = by;
  giveBib(db, p); // bib numbers in check-in order
  await recordScan(db, 'ENTRY', p, p.tshirtIssuedAt, by, { tshirtIssuedAt: p.tshirtIssuedAt, tshirtIssuedBy: by }, undefined, opts.defer);
  return { color: 'green', kind: 'tshirt', time: p.tshirtIssuedAt, name: p.name, tshirtSize: p.tshirtSize };
}

export async function issueCertificate(db: Db, barcode: string, by: string, opts: { anyOrder?: boolean; defer?: boolean } = {}): Promise<ScanResult> {
  const p = findByCode(db, barcode);
  if (!p) return { color: 'red', reason: 'invalid' };
  if (p.blockedAt) return { color: 'red', reason: 'blocked' };
  if (!opts.anyOrder && !p.tshirtIssuedAt) return { color: 'red', reason: 'entry-not-made' };
  if (p.certificateIssuedAt) return { color: 'amber', kind: 'certificate', time: p.certificateIssuedAt, name: p.name };
  p.certificateIssuedAt = new Date().toISOString();
  p.certificateIssuedBy = by;
  await recordScan(db, 'EXIT', p, p.certificateIssuedAt, by, { certificateIssuedAt: p.certificateIssuedAt, certificateIssuedBy: by }, undefined, opts.defer);
  return { color: 'green', kind: 'certificate', time: p.certificateIssuedAt, name: p.name };
}

// ---------- scan points (Admin → Scan points) ----------
const DEFAULT_POINTS: ScanPoint[] = [{ id: 'tshirt', name: '' }, { id: 'certificate', name: '', after: 'tshirt' }];
const LABEL_KEY = { tshirt: 'tshirts', certificate: 'certificates' } as const;
const isBuiltIn = (id: string): id is 'tshirt' | 'certificate' => id === 'tshirt' || id === 'certificate';

/** The scan points, in order. The two built-in ones take their names from the totals boxes' names. */
export function scanPoints(db: Db): ScanPoint[] {
  const labels = db.data.settings?.labels;
  return (db.data.settings?.scanPoints ?? DEFAULT_POINTS).map((pt: ScanPoint) => {
    const id = pt.id;
    return isBuiltIn(id) ? { ...pt, name: labels?.[LABEL_KEY[id]] || DEFAULT_POINT_NAMES[id] } : pt;
  });
}

/** When this person was scanned at this point (undefined = not yet). */
export function pointDone(p: Participant, id: string): string | undefined {
  return id === 'tshirt' ? p.tshirtIssuedAt : id === 'certificate' ? p.certificateIssuedAt : p.stamps?.[id]?.at;
}

/** Saves the scan points: names, order, "only after", added and removed points. Returns the new list. */
export function setScanPoints(db: Db, raw: unknown): ScanPoint[] {
  if (!Array.isArray(raw) || !raw.length) throw new ValidationError('Keep at least one scan point');
  if (raw.length > MAX_SCAN_POINTS) throw new ValidationError(`Up to ${MAX_SCAN_POINTS} scan points`);
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const refs = new Map<string, string>(); // the page's own key for a new point → its new id ("only after" a new point)
  const list: ScanPoint[] = raw.map((x: { id?: unknown; ref?: unknown; name?: unknown; after?: unknown }) => {
    let id = typeof x?.id === 'string' && /^(tshirt|certificate|p-[a-z0-9]{4,16})$/.test(x.id) ? x.id : '';
    if (!id || seenIds.has(id)) id = `p-${crypto.randomBytes(4).toString('hex')}`; // a new point
    seenIds.add(id);
    if (typeof x?.ref === 'string' && x.ref) refs.set(x.ref, id);
    const name = String(x?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!name) throw new ValidationError('Every scan point needs a name');
    if (seenNames.has(name.toLowerCase())) throw new ValidationError(`Two scan points are called “${name}” – give each its own name`);
    seenNames.add(name.toLowerCase());
    return { id, name, ...(typeof x?.after === 'string' && x.after ? { after: x.after } : {}) };
  });
  // "only after" must point at another point that still exists
  for (const pt of list) {
    if (pt.after && refs.has(pt.after)) pt.after = refs.get(pt.after);
    if (pt.after && (pt.after === pt.id || !seenIds.has(pt.after))) delete pt.after;
  }
  // the two built-in points keep their names in the totals boxes' names (one place for the name)
  const labels = { ...DEFAULT_BOX_LABELS, ...db.data.settings?.labels };
  for (const pt of list) if (isBuiltIn(pt.id)) labels[LABEL_KEY[pt.id]] = pt.name;
  db.data.settings = { ...db.data.settings, labels, scanPoints: list.map((pt) => (isBuiltIn(pt.id) ? { ...pt, name: '' } : pt)) };
  return scanPoints(db);
}

/** A scan at any scan point. The two built-in ones keep their own behaviour (bib number, certificate, printing). */
export async function scanAt(db: Db, id: string, barcode: string, by: string, opts: { defer?: boolean } = {}): Promise<ScanResult> {
  const points = scanPoints(db);
  const pt = points.find((x) => x.id === id);
  if (!pt) return { color: 'red', reason: 'removed' };
  const p = findByCode(db, barcode);
  if (!p) return { color: 'red', reason: 'invalid' };
  if (p.blockedAt) return { color: 'red', reason: 'blocked', name: p.name };
  const first = pt.after ? points.find((x) => x.id === pt.after) : undefined;
  if (first && !pointDone(p, first.id)) {
    return first.id === 'tshirt' && id === 'certificate' ? { color: 'red', reason: 'entry-not-made', name: p.name } : { color: 'red', reason: 'needs', needs: first.name, name: p.name };
  }
  if (id === 'tshirt') return issueTshirt(db, barcode, by, opts);
  if (id === 'certificate') return issueCertificate(db, barcode, by, { anyOrder: true, defer: opts.defer }); // the order rule was checked above
  const done = p.stamps?.[id];
  if (done) return { color: 'amber', kind: 'point', time: done.at, name: p.name };
  const at = new Date().toISOString();
  p.stamps = { ...p.stamps, [id]: { at, by } };
  await recordScan(db, 'SCAN', p, at, by, { stamps: p.stamps }, id, opts.defer);
  return { color: 'green', kind: 'point', point: id, time: at, name: p.name };
}

/**
 * Industrial bulk scan: many barcodes in one request (up to 100000), processed strictly in
 * order — one at a time through scanAt, so bib numbers, duplicate checks and journals behave
 * exactly as if each code had been scanned on its own.
 */
export async function scanBatch(db: Db, id: string, barcodes: unknown, by: string): Promise<{ barcode: string; result: ScanResult }[]> {
  if (!Array.isArray(barcodes)) throw new ValidationError('barcodes: a list of codes');
  if (barcodes.length > 100_000) throw new ValidationError('Up to 100000 barcodes at a time');
  const results: { barcode: string; result: ScanResult }[] = [];
  // Deferred persistence: scans apply in memory and journal locally, but the hosted whole-document
  // write happens ONCE for the batch (flushNow below) instead of once per code — the difference
  // between a 1,000-code bulk scan taking seconds vs. minutes on Vercel. Local mode still appends
  // every journal line immediately; flushNow just also settles the main file now.
  for (const raw of barcodes) {
    const barcode = String(raw ?? '');
    results.push({ barcode, result: await scanAt(db, id, barcode, by, { defer: true }) });
  }
  try {
    await db.flushNow();
  } catch (e) {
    console.error('[scanBatch] final save failed (scans stay in memory and persist on the next save):', e);
  }
  return results;
}
