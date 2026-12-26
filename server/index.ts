import { promisify } from 'node:util';
import zlib from 'node:zlib';
import './env.ts';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { checkPassword, hashPassword } from './hashPool.ts';
import crypto from 'node:crypto';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { openDb, DB_FILE, dbHasBeginRequest, type Db } from './db.ts';
import { openPostgresDb, postgresEnabled } from './postgresDb.ts';
import { ensureBootstrapAdmin } from './adminBootstrap.ts';
import { storeImage, deleteStoredImage, isHostedImage, decodeDataUrl, migrateImagesToBlob, presignedGetUrl, pathnameOfBlobUrl } from './blobImages.ts';
import { clearSession, identitiesFrom, loadUser, requireRole, signSession } from './auth.ts';
import { ensureMessageTranslations, findByCode, NotSavedError, normBarcode, scanAt, scanBatch, scanPoints, setScanPoints, register, ValidationError, assetVersion, messageTemplates, regFormQuestions } from './logic.ts';
import { DEFAULT_TEMPLATES, type MessageTemplates, type TemplateVariants } from '../shared/messages.ts';
import { BARCODE_PREFIX_RE, BARCODE_SUFFIX_RE, DEFAULT_BARCODE_PREFIX, DEFAULT_BOX_LABELS, DEFAULT_FORM_QUESTIONS, type AccountWarnings, type Advertisement, type BoxLabels, type RegQuestion, type Role, type VolunteerActivity, type VolunteerActivityRow, type VolunteerUser } from '../shared/types.ts';
import { mountPrinting } from './print.ts';
import { mountRunner, DEFAULT_RUNNER_PAGE, eventPlace } from './runner.ts';
import { startOfRun } from './time.ts';
import { mountVendor } from './vendor.ts';
import fs from 'node:fs';
import path from 'node:path';

/** Public base URL for Share links: explicit env wins, then the Vercel domain headers, then localhost. */
function publicBaseUrl(req?: { get?: (name: string) => string | undefined; protocol?: string }): string {
  const env = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  if (env) return env;
  const host = req?.get?.('x-forwarded-host') || req?.get?.('host');
  if (host) return `${(req as any).protocol === 'http' ? 'http' : 'https'}://${host}`;
  return `http://localhost:${PORT}`;
}
function shareStatus(req?: { get?: (name: string) => string | undefined; protocol?: string }) {
  return { state: 'live' as const, url: publicBaseUrl(req), mode: 'permanent' as const, now: new Date().toISOString(), available: true as const, source: process.env.PUBLIC_BASE_URL ? 'env' as const : process.env.VERCEL_URL ? 'vercel' as const : req ? 'request' as const : 'localhost' as const, config: { permanent: null } };
}
const PORT = Number(process.env.API_PORT ?? 4000);
process.on('unhandledRejection', (e) => console.error('[api] background error (kept running):', e));
process.on('uncaughtException', (e) => {
  console.error('[api] unexpected error – restarting:', e);
  process.exit(1); // the launcher starts the API again within a second; data on disk is safe (saved atomically)
});
const DEFAULT_PASSWORDS = ['admin123', 'volunteer123', 'vendor123', 'staff123'];

export async function createApp(db: Db): Promise<express.Express> {
  // Live revision feed state (declared before the watcher below — const TDZ order matters).
  const revisionListeners = new Set<(rev: number) => void>();
  const notifyRevision = (rev: number) => { for (const fn of [...revisionListeners]) { try { fn(rev); } catch { /* keep serving */ } } };
  // Watch db.rev and broadcast changes to SSE listeners (see /api/events below).
  let lastRev = db.rev;
  const watcher = setInterval(() => {
    if (db.rev !== lastRev) { lastRev = db.rev; notifyRevision(db.rev); }
  }, 250);
  (watcher as any).unref?.();
await ensureBootstrapAdmin(db).catch((e) => console.error('[bootstrap] failed:', e));
// Hosted: move any legacy base64 images inside the document out to Blob (one-time, idempotent).
try {
  const n = await migrateImagesToBlob(db.data as never);
  if (n) { await db.write(); console.log(`[blob] migrated ${n} legacy image(s) to Blob`); }
} catch (e) { console.error('[blob] image migration sweep failed (will retry next boot):', e); }
const app = express();

// ---- live revision feed -------------------------------------------------------
// db.rev bumps on every write/journal. Locally we push it over SSE (/api/events);
// on Vercel the feed is the ETag'd /api/revision poll (serverless cannot hold SSE).
app.get('/api/revision', (req, res) => {
  // Hosted: several server instances answer, and each counts its own changes – only the saved document's version means
  // the same thing on all of them (with the per-instance count, pages missed updates or reloaded for nothing).
  const rev = (db as { docVersion?: number }).docVersion ?? db.rev;
  const etag = `"rev-${rev}"`;
  res.set({ etag, 'cache-control': 'private, no-cache' });
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.json({ rev });
});
app.get('/api/events', (req, res) => {
  if (process.env.VERCEL) return res.status(204).end(); // polling fallback (see /api/revision)
  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  (res as any).flushHeaders?.();
  res.write(`event: revision\ndata: ${db.rev}\n\n`);
  const send = (rev: number) => { try { res.write(`event: revision\ndata: ${rev}\n\n`); } catch { /* closed */ } };
  revisionListeners.add(send);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25_000);
  req.on('close', () => { clearInterval(ping); revisionListeners.delete(send); });
});
// Trust exactly one proxy hop on Vercel (its edge) — `true` makes express-rate-limit THROW
// ERR_ERL_PERMISSIVE_TRUST_PROXY at startup. Locally, trust only the Vite dev proxy (loopback).
app.set('trust proxy', process.env.VERCEL ? 1 : 'loopback');
app.use(['/api/admin/participants', '/api/admin/duplicates'], express.json({ limit: '1mb' })); // block / remove can carry thousands of ids
app.use('/api/admin/runner-page', express.json({ limit: '2mb' })); // the certificate logo
app.use('/api/admin/ads', express.json({ limit: '4mb' })); // poster photos arrive as base64 (client compresses them first)
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());
app.use(loadUser(db));

// Key by the first x-forwarded-for hop when behind a proxy, else the socket address.
// (express-rate-limit's default ipKeyGenerator already prefers x-forwarded-for under
// trust proxy; spelling it out keeps behaviour identical across proxy depths.)
const rateKey = (req: Request): string => {
  const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
  return fwd ? ipKeyGenerator(fwd) : ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown');
};
const perMinute = (max: number) =>
  rateLimit({ windowMs: 60_000, limit: max, keyGenerator: rateKey, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many requests, slow down.' } });
const formLimit = perMinute(Number(process.env.RATE_LIMIT_FORM ?? 300));
// Scans are never rate-limited: a fast multi-code scanner may check in many runners a second, and a volunteer
// must never see "too many scans". Only signed-in volunteers can scan.

type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

// ---------- Public ----------
app.post('/api/register', formLimit, h(async (req, res) => {
  const lang = req.get('x-runpass-lang');
  const r = await register(db, req.body, lang === 'ta' || lang === 'hi' ? lang : 'en');
  res.status(r.ok ? 201 : 409).json(r);
}));

app.get('/api/pass/:barcode', (req, res) => {
  const p = findByCode(db, String(req.params.barcode)); // instant look-up (index), not a search through every runner
  if (!p || p.blockedAt || p.barcode !== normBarcode(String(req.params.barcode))) return res.status(404).json({ error: 'Not found' });
  res.json({ barcode: p.barcode, name: p.name });
});
/** Event name for the registration and login pages. */
app.get('/api/event', (_req, res) => {
  const s = db.data.settings?.runnerPage;
  const descriptions = s?.regDescriptions?.length ? s.regDescriptions : s?.regDescription ? [s.regDescription] : [];
  const storedQ = db.data.settings?.regFormQuestions;
  res.json({
    eventName: s?.eventName || DEFAULT_RUNNER_PAGE.eventName,
    ...(s?.regHeading ? { heading: s.regHeading } : {}),
    ...(s?.regEyebrow ? { regEyebrow: s.regEyebrow } : {}),
    ...(s?.regEyebrowSize ? { regEyebrowSize: s.regEyebrowSize } : {}),
    ...(descriptions.length ? { description: descriptions[0], descriptions } : {}),
    ...eventPlace(s),
    ...(startOfRun(s) ? { startsAt: startOfRun(s) } : {}),
    // the edited registration questions (only once the admin customises them; the form falls back to built-in defaults otherwise)
    ...(storedQ?.length ? { form: storedQ.filter((q) => q.included) } : {}),
    ...(db.data.settings?.messagesTextSize ? { messageTextSize: db.data.settings.messagesTextSize } : {}),
  });
});
/** Active advertisements for the public ad bars (registration form + runner account – no admin login needed).
    Poster images are served as separate cacheable files (below), not inline base64 — the list
    stays a few hundred bytes and browsers cache each poster after first load. */
const adVersion = assetVersion;
/** Each ad redirects to ITS OWN destination, preserved exactly as entered.
 *  Only a missing scheme is completed ("www.shop.example/x" -> "https://www.shop.example/x");
 *  an explicit http(s) URL — path, query and all — is stored and served byte-for-byte.
 *  Bare values previously resolved against this origin (vercel.app/www...) — never again. */
const absolutizeAdLink = (raw: string): string => {
  const v = String(raw ?? '').trim();
  if (!v) return v;
  if (/^https?:\/\//i.test(v)) return v;
  if (v.startsWith('//')) return `https:${v}`;
  return `https://${v}`;
};
/** Valid destination for saving: must parse as http(s), or as a bare domain/path to complete. */
const validAdLink = (raw: unknown): string | null => {
  const v = String(raw ?? '').trim();
  if (!v || v.length > 2000 || /\s/.test(v)) return null;
  try {
    const u = new URL(absolutizeAdLink(v));
    return u.protocol === 'http:' || u.protocol === 'https:' ? absolutizeAdLink(v) : null;
  } catch {
    return null;
  }
};
app.get('/api/ads', (req, res) => {
  const ads = (db.data.advertisements ?? []).filter((a) => a.active);
  const body = JSON.stringify(ads.map(({ id, imageUrl, linkUrl, duration }) => ({ id, imageUrl: /^https?:\/\//.test(imageUrl) && !/\.private\.blob\.vercel-storage\.com/.test(imageUrl) ? imageUrl : `/api/ads/${id}/image?v=${adVersion(imageUrl)}`, linkUrl: absolutizeAdLink(linkUrl), duration, active: true })));
  const etag = `"ads-${adVersion(body)}"`;
  res.set({ etag, 'cache-control': 'private, no-cache' });
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.type('json').send(body);
});
/** Serve a hosted image: presigned redirect for private blobs, direct redirect for public ones. */
async function redirectHostedImage(req: Request, res: Response, url: string): Promise<void> {
  const isPrivate = /\.private\.blob\.vercel-storage\.com/.test(url) || Boolean(pathnameOfBlobUrl(url));
  if (isPrivate && (process.env.BLOB_READ_WRITE_TOKEN || '').trim()) {
    const signed = await presignedGetUrl(url);
    if (signed) { res.redirect(302, signed); return; }
    try {
      const { get } = await import('@vercel/blob');
      const got = await get(url, { access: 'private', ifNoneMatch: req.headers['if-none-match'] as string | undefined });
      if (!got) { res.status(404).json({ error: 'Not found' }); return; }
      if (got.statusCode === 304) { res.status(304).set({ etag: got.blob.etag, 'cache-control': 'private, no-cache' }).end(); return; }
      res.set({ 'content-type': got.blob.contentType, 'cache-control': 'private, no-cache', etag: got.blob.etag, 'x-content-type-options': 'nosniff' });
      const { Readable } = await import('node:stream');
      Readable.fromWeb(got.stream as never).pipe(res);
      return;
    } catch (e) {
      res.status(502).json({ error: 'Image unavailable', detail: (e as Error).message });
      return;
    }
  }
  res.redirect(302, url);
}

/** One poster image (binary, immutable-cached by its content version). */
app.get('/api/ads/:id/image', h(async (req, res) => {
  const ad = (db.data.advertisements ?? []).find((a) => a.id === String(req.params.id) && a.active);
  if (!ad) return res.status(404).json({ error: 'Not found' });
  if (/^https?:\/\//.test(ad.imageUrl)) return redirectHostedImage(req, res, ad.imageUrl);
  const m = ad.imageUrl.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (!m) return res.status(404).json({ error: 'Not found' });
  const etag = `"adimg-${adVersion(ad.imageUrl)}"`;
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  const buf = Buffer.from(m[2], 'base64');
  res.set({ 'content-type': m[1], 'cache-control': 'public, max-age=31536000, immutable', etag, 'content-length': String(buf.length) });
  res.send(buf);
}))
/** One scratch card's revealed image (binary, immutable-cached by content version). */
app.get('/api/scratch/:id/image', h(async (req, res) => {
  const card = (db.data.settings?.scratchCards ?? []).find((c) => c.id === String(req.params.id) && c.active);
  const dataUrl = card?.imageDataUrl;
  if (!card || !dataUrl) return res.status(404).json({ error: 'Not found' });
  if (/^https?:\/\//.test(dataUrl)) return redirectHostedImage(req, res, dataUrl);
  const m = dataUrl.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (!m) return res.status(404).json({ error: 'Not found' });
  const etag = `"scratch-${assetVersion(dataUrl)}"`;
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  const buf = Buffer.from(m[2], 'base64');
  res.set({ 'content-type': m[1], 'cache-control': 'public, max-age=31536000, immutable', etag, 'content-length': String(buf.length) });
  res.send(buf);
}))
/** One of a scratch card's product images (up to 3; binary, immutable-cached by content version). */
app.get('/api/scratch/:id/products/:index/image', h(async (req, res) => {
  const card = (db.data.settings?.scratchCards ?? []).find((c) => c.id === String(req.params.id) && c.active);
  const idx = Number(req.params.index);
  const dataUrl = card && Number.isInteger(idx) && idx >= 0 && idx < 3 ? card.products?.[idx] : undefined;
  if (!card || !dataUrl) return res.status(404).json({ error: 'Not found' });
  if (/^https?:\/\//.test(dataUrl)) return redirectHostedImage(req, res, dataUrl);
  const m = dataUrl.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (!m) return res.status(404).json({ error: 'Not found' });
  const etag = `"scratch-product-${assetVersion(dataUrl)}"`;
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  const buf = Buffer.from(m[2], 'base64');
  res.set({ 'content-type': m[1], 'cache-control': 'public, max-age=31536000, immutable', etag, 'content-length': String(buf.length) });
  res.send(buf);
}))

// ---------- Auth ----------
/**
 * Guessing a staff password: 8 wrong tries in a row for one account from one place → that place waits 5 minutes.
 * Counted per place (IP) and account, so nobody can lock the real admin out of their own dashboard from elsewhere.
 */
const STAFF_TRIES = 8, STAFF_WAIT_MS = 5 * 60_000;
const staffTries = new Map<string, { n: number; until: number }>();
const loginLimit = perMinute(Number(process.env.RATE_LIMIT_LOGIN ?? 300));
app.post('/api/auth/login', loginLimit, h(async (req, res) => {
  const { password, portal } = req.body ?? {};
  const username = String(req.body?.username ?? '').trim().toLowerCase().slice(0, 60);
  const key = `${rateKey(req)}|${username}`;
  const tried = staffTries.get(key);
  if (tried && tried.until > Date.now()) {
    const min = Math.ceil((tried.until - Date.now()) / 60_000);
    return res.status(429).json({ error: `Too many wrong tries. Please wait ${min} minute${min === 1 ? '' : 's'} and try again.` });
  }
  const u = db.data.users.find((x) => x.username === username);
  const ok = u && !u.disabled && (await checkPassword(String(password ?? ''), u.passwordHash));
  if (!ok) {
    const n = (staffTries.get(key)?.n ?? 0) + 1;
    staffTries.set(key, n >= STAFF_TRIES ? { n: 0, until: Date.now() + STAFF_WAIT_MS } : { n, until: 0 });
    if (staffTries.size > 20_000) staffTries.delete(staffTries.keys().next().value!);
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  staffTries.delete(key);
  // Correct password, wrong page: say so (only revealed after a correct password).
  if (u.role !== (portal as Role)) {
    const where = ({ volunteer: 'Volunteer login', vendor: 'Vendor login', admin: 'Admin login' } as const)[u.role];
    return res.status(403).json({ error: `This is a ${u.role} account. Use the ${where} page.`, role: u.role });
  }
  const user = { id: u.id, username: u.username, role: u.role, sessionVersion: u.sessionVersion ?? 0 };
  u.lastLoginAt = new Date().toISOString();
  db.writeSoon(); // just the login time – saved in the background
  signSession(res, user);
  res.json(user);
}));
app.post('/api/auth/logout', h(async (req, res) => {
  // Portal-scoped: logging out of Vendor must not log out an admin tab in the same browser.
  // The token is also REVOKED server-side (sessionVersion bump): clearing the cookie alone
  // leaves a copied JWT valid until its 12h expiry. Awaited write so the revocation is durable
  // before we respond (a merely-debounced save could be lost with a frozen serverless instance).
  const portal = (['admin', 'volunteer', 'vendor'] as const).find((r) => r === String(req.body?.portal ?? ''));
  const ids = identitiesFrom(req, db);
  const who = (portal ? ids[portal] : undefined) ?? req.user;
  if (who) {
    const rec = db.data.users.find((x) => x.id === who.id);
    if (rec) {
      rec.sessionVersion = (rec.sessionVersion ?? 0) + 1;
      await db.write();
    }
  }
  clearSession(res, portal);
  res.json({ ok: true });
}));
app.get('/api/auth/me', (req, res) => {
  // Portal-scoped: ?portal=vendor asks for the vendor session specifically (a browser may
  // legitimately hold several portal sessions at once now).
  const ids = identitiesFrom(req, db);
  const want = String(req.query.portal ?? '');
  // An explicit portal asks for THAT portal's session only (null when signed out of it);
  // the no-portal default falls back across portals for legacy callers.
  const u = want === 'admin' || want === 'volunteer' || want === 'vendor'
    ? (ids[want] ?? null)
    : (ids.admin ?? ids.volunteer ?? ids.vendor ?? null);
  res.json(u);
});
app.post('/api/auth/password', h(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not logged in' });
  const u = db.data.users.find((x) => x.id === req.user!.id)!;
  const current = String(req.body?.current ?? '');
  const next = String(req.body?.next ?? '');
  if (!(await checkPassword(current, u.passwordHash))) return res.status(400).json({ error: 'Current password is wrong' });
  if (next.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  if (DEFAULT_PASSWORDS.includes(next)) return res.status(400).json({ error: 'Pick a password other than the default ones' });
  u.passwordHash = await hashPassword(next, 10);
  // Revoke every other session for this account; keep this browser signed in with a fresh token.
  u.sessionVersion = (u.sessionVersion ?? 0) + 1;
  await db.write();
  signSession(res, { id: u.id, username: u.username, role: u.role, sessionVersion: u.sessionVersion });
  res.json({ ok: true });
}));

// ---------- Volunteer (scan) ----------
// Bulk/industrial mode FIRST: /api/scan/batch must win over /api/scan/:point below.
// Up to 100000 codes per request, scanned strictly in order (bib order preserved).
app.post('/api/scan/batch', requireRole('volunteer'), h(async (req, res) => {
  try {
    const results = await scanBatch(db, String(req.body?.point ?? ''), req.body?.barcodes, req.user!.username, req.body?.unanswered);
    res.json({ results });
  } catch (e) {
    if (e instanceof ValidationError) return res.status(400).json({ error: e.message });
    if (e instanceof NotSavedError) return res.status(503).json({ error: e.message });
    throw e;
  }
}));
// One route for every scan point (Admin → Scan points). /api/scan/tshirt and /api/scan/certificate are the
// two built-in points: check-in gives the bib number, check-out the certificate (runner's page).
app.post('/api/scan/:point', requireRole('volunteer'), h(async (req, res) => {
  const point = String(req.params.point);
  const barcode = String(req.body?.barcode ?? '');
  res.json(await scanAt(db, point, barcode, req.user!.username));
}));
// The scan points in order – volunteers' home screen lists them; Admin edits them.
app.get('/api/scan-points', requireRole('volunteer', 'admin'), (_req, res) => res.json(scanPoints(db)));

// ---------- Admin ----------
const admin = express.Router();
admin.use(requireRole('admin'));
// Never the password hash, lock state or notification addresses – only what the admin table needs.
/*
 * The admin's runner list (the dashboard asks every 3 s). With 100 000 runners it is ≈ 40 MB, so it is built in small
 * pieces (check-ins keep flowing meanwhile), compressed on another thread, kept, and rebuilt only after a change –
 * and at most every few seconds while scans pour in. A browser that already has it gets "304 not changed".
 */
const gzipAsync = promisify(zlib.gzip);
const runnerList = (() => {
  // Cache key: the Postgres document version when hosted (unique across instances), else the local rev counter.
  const listKey = () => (db as { docVersion?: number }).docVersion ?? db.rev;
  let ready: { key: number; etag: string; body: Buffer; gz: Buffer } | null = null;
  let building: Promise<void> | null = null;
  let builtAt = 0, buildMs = 0;
  const build = async () => {
    const t0 = Date.now();
    const key = listKey();
    const list = db.data.participants.slice();
    const parts: string[] = [];
    for (let i = 0; i < list.length; i += 2000) {
      const rows: string[] = [];
      for (let j = i; j < Math.min(list.length, i + 2000); j++) {
        const { passwordHash: _h, pushSubs: _s, loginFails: _f, sessionVersion: _v, notifications: _n, ...p } = list[j];
        rows.push(JSON.stringify(p));
      }
      parts.push(rows.join(','));
      await new Promise<void>((r) => setImmediate(r));
    }
    const body = Buffer.from(`[${parts.join(',')}]`);
    const gz = await gzipAsync(body, { level: 4 });
    ready = { key, etag: `"list-${key}-${body.length}"`, body, gz };
    builtAt = Date.now();
    buildMs = builtAt - t0;
  };
  const refresh = () => (building ??= build().finally(() => { building = null; }));
  return async () => {
    if (!ready) await refresh();
    else if (ready.key !== listKey()) {
      // changed: rebuild ONCE (under a scan flood the key moves again during the build — serving
      // this build is fine, the next request rebuilds; looping here made every admin fetch pay
      // several full builds). Big lists rebuild at most every max(2 s, 4 × build time).
      if (db.data.participants.length <= 5000) await refresh();
      else if (Date.now() - builtAt >= Math.max(2000, buildMs * 4)) await refresh();
      else void refresh().catch(() => {});
    }
    return ready!;
  };
})();
admin.get('/participants', h(async (req, res) => {
  const l = await runnerList();
  res.set({ etag: l.etag, 'cache-control': 'private, no-cache', vary: 'accept-encoding' });
  if (req.headers['if-none-match'] === l.etag) return res.status(304).end();
  res.type('json');
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) res.set('content-encoding', 'gzip').send(l.gz);
  else res.send(l.body);
}));
admin.get('/duplicates', (req, res) => {
  const etag = `"dups-${(db as { docVersion?: number }).docVersion ?? db.rev}"`;
  res.set({ etag, 'cache-control': 'private, no-cache' });
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.json(db.data.duplicates);
});
// Block / unblock and remove participants – one, several, or everyone (ids from the table selection).
const idList = (b: unknown): string[] | null => {
  const ids = (b as { ids?: unknown })?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 10_000 || !ids.every((x) => typeof x === 'string')) return null;
  return [...new Set(ids as string[])];
};
admin.post('/participants/block', h(async (req, res) => {
  const ids = idList(req.body);
  if (!ids) return res.status(400).json({ error: 'Choose at least one participant' });
  const block = req.body?.blocked !== false;
  const set = new Set(ids);
  let updated = 0;
  for (const p of db.data.participants) {
    if (!set.has(p.id) || !!p.blockedAt === block) continue;
    if (block) {
      p.blockedAt = new Date().toISOString();
      p.blockedBy = req.user!.username;
    } else {
      delete p.blockedAt;
      delete p.blockedBy;
    }
    updated++;
  }
  await db.write();
  res.json({ updated });
}));
admin.post('/duplicates/remove', h(async (req, res) => {
  const ids = idList(req.body);
  if (!ids) return res.status(400).json({ error: 'Choose at least one entry' });
  const set = new Set(ids);
  const before = db.data.duplicates.length;
  const removedDupIds = db.data.duplicates.filter((d) => d.id && set.has(d.id)).map((d) => d.id!);
  db.data.duplicates = db.data.duplicates.filter((d) => !d.id || !set.has(d.id)); // only the log entry – registrations are untouched
  for (const rid of removedDupIds) tombstone('duplicates', rid);
  await db.write();
  res.json({ removed: before - db.data.duplicates.length });
}));
admin.post('/participants/remove', h(async (req, res) => {
  const ids = idList(req.body);
  if (!ids) return res.status(400).json({ error: 'Choose at least one participant' });
  const set = new Set(ids);
  const before = db.data.participants.length;
  // Gone for good: their barcode stops working. Scan / print history stays as it was.
  const removedIds = db.data.participants.filter((p) => set.has(p.id)).map((p) => p.id);
  db.data.participants = db.data.participants.filter((p) => !set.has(p.id));
  for (const rid of removedIds) tombstone('participants', rid);
  // bib numbers carry on from the highest one still in use (remove everyone → the next runner gets the first number again)
  if (db.data.print) delete db.data.print.nextNumber;
  await db.write();
  console.log(`[admin] ${req.user!.username} removed ${before - db.data.participants.length} participant(s)`);
  res.json({ removed: before - db.data.participants.length });
}));
// Accounts: Volunteers tab (/volunteers) and Admin Reg tab (/admins). Only accounts listed here can sign in.
// A disabled account can be removed for good. Safety: you can't disable/remove the admin you're signed in
// as, or the last active admin (that would lock everyone out of Admin).
const toAccount = (u: { id: string; username: string; disabled?: boolean }, me?: string): VolunteerUser => ({
  id: u.id, username: u.username, disabled: !!u.disabled, ...(me === u.id ? { isYou: true } : {}),
});
/** Record a deletion so hosted merges can never resurrect the row (see postgresDb mergeSchemas). */
function tombstone(kind: 'users' | 'advertisements' | 'participants' | 'duplicates', id: string) {
  const t = (db.data.tombstones ??= {});
  const list = (t[kind] ??= []);
  if (!list.includes(id)) list.push(id);
  if (list.length > 5000) t[kind] = list.slice(-5000);
}
function accountRoutes(path: string, role: Role, minPassword: number) {
  const find = (id: string) => db.data.users.find((x) => x.id === id && x.role === role);
  const guard = (req: Request, u: { id: string; disabled?: boolean }) => {
    if (role !== 'admin') return null;
    if (u.id === req.user!.id) return "You can't do this to the account you're signed in with.";
    const activeAdmins = db.data.users.filter((x) => x.role === 'admin' && !x.disabled);
    if (!u.disabled && activeAdmins.length <= 1) return 'This is the last active admin – create or enable another admin first.';
    return null;
  };
  admin.get(path, (req, res) => res.json(db.data.users.filter((u) => u.role === role).map((u) => toAccount(u, req.user!.id))));
  admin.post(path, h(async (req, res) => {
    const username = String(req.body?.username ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) return res.status(400).json({ error: 'Username: 3–32 chars, a–z 0–9 . _ -' });
    if (password.length < minPassword) return res.status(400).json({ error: `Password must be at least ${minPassword} characters` });
    if (role === 'admin' && DEFAULT_PASSWORDS.includes(password)) return res.status(400).json({ error: 'Pick a password other than the default ones' });
    const passwordHash = await hashPassword(password, 10);
    if (db.data.users.some((u) => u.username === username)) return res.status(409).json({ error: 'Username already exists' });
    const u = { id: crypto.randomUUID(), username, passwordHash, role, disabled: false };
    db.data.users.push(u);
    await db.write();
    res.status(201).json(toAccount(u, req.user!.id));
  }));
  admin.patch(`${path}/:id`, h(async (req, res) => {
    const u = find(String(req.params.id));
    if (!u) return res.status(404).json({ error: 'Not found' });
    if (req.body?.password !== undefined) { // forgotten password: the admin sets a new one, every open sign-in of that account ends
      const password = String(req.body.password);
      if (u.id === req.user!.id) return res.status(409).json({ error: 'Use “Change my password” for your own account.' });
      if (password.length < minPassword) return res.status(400).json({ error: `Password must be at least ${minPassword} characters` });
      if (DEFAULT_PASSWORDS.includes(password)) return res.status(400).json({ error: 'Pick a password other than the default ones' });
      u.passwordHash = await hashPassword(password, 10);
      u.sessionVersion = (u.sessionVersion ?? 0) + 1;
      await db.write();
      console.log(`[accounts] new password for ${u.username} by ${req.user!.username}`);
      return res.json(toAccount(u, req.user!.id));
    }
    const disable = !!req.body?.disabled;
    if (disable) {
      const blocked = guard(req, u);
      if (blocked) return res.status(409).json({ error: blocked });
    }
    u.disabled = disable;
    await db.write();
    res.json(toAccount(u, req.user!.id));
  }));
  admin.delete(`${path}/:id`, h(async (req, res) => {
    const u = find(String(req.params.id));
    if (!u) return res.status(404).json({ error: 'Not found' });
    if (!u.disabled) return res.status(409).json({ error: 'Disable the account first, then remove it.' });
    const blocked = guard(req, u);
    if (blocked) return res.status(409).json({ error: blocked });
    db.data.users = db.data.users.filter((x) => x.id !== u.id); // gone: can never sign in again
    tombstone('users', u.id);
    await db.write();
    res.json({ ok: true });
  }));
}
accountRoutes('/volunteers', 'volunteer', 6);
accountRoutes('/vendors', 'vendor', 6); // Vendors tab: Cash on Delivery sellers, like volunteers

// Volunteers tab, bottom: present volunteers and the check-ins / check-outs each one made (from the scan log).
// Clear starts counting again from now; the scan log itself is never touched (undo brings the old counts back).
function volunteerActivity(): VolunteerActivity {
  const since = db.data.settings?.activityClearedAt ?? '';
  const rows = new Map<string, VolunteerActivityRow>();
  for (const u of db.data.users.filter((x) => x.role === 'volunteer')) {
    const login = u.lastLoginAt && u.lastLoginAt > since ? u.lastLoginAt : undefined;
    rows.set(u.username, { username: u.username, account: 'volunteer', disabled: !!u.disabled, present: !!login, lastLoginAt: login, checkins: 0, checkouts: 0 });
  }
  for (const t of (db.data.transactions ?? []).filter((x) => x.at > since)) {
    let r = rows.get(t.by);
    if (!r) {
      const u = db.data.users.find((x) => x.username === t.by);
      r = { username: t.by, account: u ? u.role as 'volunteer' | 'admin' : 'removed', disabled: !!u?.disabled, present: false, checkins: 0, checkouts: 0 };
      rows.set(t.by, r);
    }
    r.present = true;
    if (t.type === 'ENTRY') r.checkins++; else if (t.type === 'EXIT') r.checkouts++; else r.others = (r.others ?? 0) + 1;
    if (!r.lastScanAt || t.at > r.lastScanAt) r.lastScanAt = t.at;
  }
  const all = (r: VolunteerActivityRow) => r.checkins + r.checkouts + (r.others ?? 0);
  const list = [...rows.values()].sort((a, b) => all(b) - all(a) || a.username.localeCompare(b.username));
  const vols = list.filter((r) => r.account === 'volunteer');
  return {
    rows: list, present: vols.filter((r) => r.present).length, total: vols.length,
    checkins: list.reduce((n, r) => n + r.checkins, 0), checkouts: list.reduce((n, r) => n + r.checkouts, 0),
    others: list.reduce((n, r) => n + (r.others ?? 0), 0),
    ...(since ? { clearedAt: since } : {}),
  };
}
let activityKept: { rev: number; at: number; users: number; since: string; v: VolunteerActivity } | null = null; // counted once per change (≤ every 2 s while scans pour in)
admin.get('/volunteer-activity', (_req, res) => {
  const since = db.data.settings?.activityClearedAt ?? '', users = db.data.users.length;
  const k = activityKept;
  if (!k || k.since !== since || k.users !== users || (k.rev !== db.rev && (db.data.participants.length <= 5000 || Date.now() - k.at > 2000))) activityKept = { rev: db.rev, at: Date.now(), users, since, v: volunteerActivity() };
  res.json(activityKept!.v);
});
admin.post('/volunteer-activity/clear', h(async (req, res) => {
  const undo = !!req.body?.undo;
  db.data.settings = { ...db.data.settings, activityClearedAt: undo ? undefined : new Date().toISOString() };
  await db.write();
  console.log(`[volunteers] activity ${undo ? 'counts restored' : 'cleared'} by ${req.user!.username}`);
  res.json(volunteerActivity());
}));
accountRoutes('/admins', 'admin', 8);
// Scan points: how many, their names and order, and which must come first
admin.put('/scan-points', h(async (req, res) => {
  try {
    const before = scanPoints(db).map((x) => x.name).join(', ');
    const list = setScanPoints(db, req.body?.points);
    await db.write();
    console.log(`[scan points] ${before} → ${list.map((x) => x.name).join(', ')} (by ${req.user!.username})`);
    res.json(list);
  } catch (e) {
    if (e instanceof ValidationError) return res.status(400).json({ error: e.message });
    throw e;
  }
}));
// Names of the T-shirts / Certificates boxes in Admin (rename in place)
const boxLabels = (): BoxLabels => ({ ...DEFAULT_BOX_LABELS, ...db.data.settings?.labels });
admin.get('/labels', (_req, res) => res.json(boxLabels()));
admin.put('/labels', h(async (req, res) => {
  const next = { ...boxLabels() };
  for (const k of ['tshirts', 'certificates'] as const) {
    if (req.body?.[k] === undefined) continue;
    const v = String(req.body[k]).replace(/\s+/g, ' ').trim().slice(0, 30);
    next[k] = v || DEFAULT_BOX_LABELS[k]; // empty → back to the default name
  }
  db.data.settings = { ...db.data.settings, labels: next };
  await db.write();
  res.json(next);
}));
// Share link (public, any network)
const defaultCheck = new Map<string, Promise<boolean>>(); // one check takes ≈ 100 ms: remembered per hash, and done on the hashing threads (never holding up a scan)
async function accountWarnings(): Promise<AccountWarnings> {
  const isDefault = (u: { passwordHash: string }, pw: string) => {
    const key = `${pw}\u0000${u.passwordHash}`;
    let v = defaultCheck.get(key);
    if (!v) {
      if (defaultCheck.size > 500) defaultCheck.clear();
      v = checkPassword(pw, u.passwordHash).catch(() => { defaultCheck.delete(key); return false; });
      defaultCheck.set(key, v);
    }
    return v;
  };
  const withDefault = async (role: Role, pw: string) => {
    const list = db.data.users.filter((u) => u.role === role && !u.disabled);
    const hits = await Promise.all(list.map((u) => isDefault(u, pw)));
    return list.filter((_, i) => hits[i]).map((u) => u.username);
  };
  const [admins, volunteers, vendors] = await Promise.all([withDefault('admin', 'admin123'), withDefault('volunteer', 'volunteer123'), withDefault('vendor', 'vendor123')]);
  return { adminDefaultPassword: admins.length > 0, volunteersWithDefaultPassword: volunteers, vendorsWithDefaultPassword: vendors };
}
const shareAnswer = h(async (req, res) => { res.json({ ...shareStatus(req), warnings: await accountWarnings() }); });
admin.get('/share', shareAnswer);
admin.post('/share/start', h(async (req, res) => {
  const warnings = await accountWarnings();
  if (warnings.adminDefaultPassword) {
    return res.status(409).json({ error: 'Change the admin password (admin123) before putting RunPass on the internet.', warnings, ...shareStatus(req) });
  }
  res.json({ ...shareStatus(req), warnings });
}));
admin.post('/share/stop', shareAnswer);
admin.post('/share/extend', shareAnswer);
admin.put('/share/config', shareAnswer);

// ---------- Advertisements (admin can add unlimited posters with link + display duration) ----------
/** Poster photos must be a base64 image (the page compresses them to ≤1600px before sending). */
const AD_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,/;
const AD_IMAGE_MAX = 3_000_000; // chars ≈ 2.25 MB of image – plenty after compression, keeps db.json sane
const validAdImage = (v: unknown) => typeof v === 'string' && AD_IMAGE_RE.test(v) && v.length <= AD_IMAGE_MAX;
admin.get('/ads', (_req, res) => {
  const ads = db.data.advertisements ?? [];
  res.json(ads.filter((a) => a.active).map(({ id, imageUrl, linkUrl, duration }) => ({ id, imageUrl, linkUrl: absolutizeAdLink(linkUrl), duration })));
});
admin.get('/ads/all', (_req, res) => {
  res.json(db.data.advertisements ?? []);
});
admin.post('/ads', h(async (req, res) => {
  try {
    const { imageUrl, linkUrl, duration } = req.body ?? {};
    if (!validAdImage(imageUrl)) return res.status(400).json({ error: 'Please choose an image photo (PNG/JPG) – very large photos are compressed automatically.' });
    const cleanLink = validAdLink(linkUrl);
    if (!cleanLink) return res.status(400).json({ error: 'Link: enter the exact website this ad opens to, e.g. https://www.yourshop.example/offer (or www.yourshop.example)' });
    const d = Number(duration);
    if (!Number.isInteger(d) || d < 1 || d > 3600) return res.status(400).json({ error: 'Duration: 1–3600 seconds' });
    const storedImage = await storeImage(String(imageUrl), 'ads');
    const ad: Advertisement = {
      id: crypto.randomUUID(),
      imageUrl: storedImage,
      linkUrl: cleanLink,
      duration: d,
      active: true,
      createdAt: new Date().toISOString(),
    };
    db.data.advertisements = [...(db.data.advertisements ?? []), ad];
    await db.write();
    res.status(201).json(ad);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message || 'Server error' });
  }
}));
admin.delete('/ads/:id', h(async (req, res) => {
  const id = String(req.params.id);
  const before = (db.data.advertisements ?? []).length;
  const removed = (db.data.advertisements ?? []).find((a) => a.id === id);
  db.data.advertisements = (db.data.advertisements ?? []).filter((a) => a.id !== id);
  if (db.data.advertisements.length === before) return res.status(404).json({ error: 'Not found' });
  if (removed) { void deleteStoredImage(removed.imageUrl); tombstone('advertisements', removed.id); }
  await db.write();
  res.json({ ok: true });
}));
admin.patch('/ads/:id', h(async (req, res) => {
  try {
    const id = String(req.params.id);
    const ad = (db.data.advertisements ?? []).find((a) => a.id === id);
    if (!ad) return res.status(404).json({ error: 'Not found' });
    const { imageUrl, linkUrl, duration, active } = req.body ?? {};
    if (imageUrl !== undefined) {
      if (!validAdImage(imageUrl)) return res.status(400).json({ error: 'Please choose an image photo (PNG/JPG) – very large photos are compressed automatically.' });
      const previous = ad.imageUrl;
      ad.imageUrl = await storeImage(String(imageUrl), 'ads');
      if (ad.imageUrl !== previous) void deleteStoredImage(previous);
    }
    if (linkUrl !== undefined) {
      const cleanLink = validAdLink(linkUrl);
      if (!cleanLink) return res.status(400).json({ error: 'Link: enter the exact website this ad opens to, e.g. https://www.yourshop.example/offer' });
      ad.linkUrl = cleanLink;
    }
    if (duration !== undefined) {
      const d = Number(duration);
      if (!Number.isInteger(d) || d < 1 || d > 3600) return res.status(400).json({ error: 'Duration: 1–3600 seconds' });
      ad.duration = d;
    }
    if (active !== undefined) ad.active = Boolean(active);
    await db.write();
    res.json(ad);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message || 'Server error' });
  }
}));

// ---------- Scratch cards (Admin tab after Share link: random card per runner on /me) ----------
const scratchCards = () => db.data.settings?.scratchCards ?? [];
admin.get('/scratch', (_req, res) => res.json({ cards: scratchCards() }));
admin.put('/scratch', h(async (req, res) => {
  try {
    const raw = req.body?.cards;
    if (!Array.isArray(raw) || raw.length > 200) return res.status(400).json({ error: 'Cards: a list of up to 200 scratch cards' });
    const keep = new Set(scratchCards().map((c) => c.id));
    const seen = new Set<string>();
    const cards = [];
    for (const x of raw as { id?: unknown; display?: unknown; phone?: unknown; active?: unknown; imageDataUrl?: unknown; products?: unknown; productVendors?: unknown }[]) {
      const display = String(x?.display ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
      const phone = String(x?.phone ?? '').trim().slice(0, 24);
      const imageDataUrl = typeof x?.imageDataUrl === 'string' && x.imageDataUrl ? x.imageDataUrl : undefined;
      if (x?.products !== undefined && !Array.isArray(x.products)) return res.status(400).json({ error: 'Products: upload up to 3 product images per card' });
      if (x?.productVendors !== undefined && !Array.isArray(x.productVendors)) return res.status(400).json({ error: 'Product vendors: link each product to a vendor username (or leave it blank)' });
      const rawVendors = Array.isArray(x?.productVendors) ? x.productVendors : [];
      // products and their vendor links stay index-aligned; empty product slots (and their links) drop out
      const pairs = (Array.isArray(x?.products) ? x.products : []).map((img, i) => ({
        img: typeof img === 'string' && img ? img : '',
        vendor: typeof rawVendors[i] === 'string' ? rawVendors[i].trim().toLowerCase() : '',
      })).filter((pr) => pr.img);
      if (pairs.length > 3) return res.status(400).json({ error: 'Products: up to 3 product images per card' });
      for (let pi = 0; pi < pairs.length; pi++) {
        if (!validAdImage(pairs[pi].img) && !isHostedImage(pairs[pi].img)) return res.status(400).json({ error: `Product image ${pi + 1}: choose an image photo (PNG/JPG) – very large photos are compressed automatically.` });
        if (pairs[pi].vendor && !db.data.users.some((u) => u.role === 'vendor' && u.username === pairs[pi].vendor)) return res.status(400).json({ error: `Product ${pi + 1} vendor "${pairs[pi].vendor}" does not exist – create the vendor account first (Vendors tab), then link it here.` });
      }
      const products = await Promise.all(pairs.map((pr) => storeImage(pr.img, 'scratch-products')));
      const productVendors = pairs.map((pr) => pr.vendor);
      if (!display && !phone && !imageDataUrl && !products.length) continue; // a blank row the admin added but never filled — ignore it
      if (!display && !imageDataUrl) return res.status(400).json({ error: 'Every card needs an image (or its display message)' });
      if (imageDataUrl && !validAdImage(imageDataUrl) && !isHostedImage(imageDataUrl)) return res.status(400).json({ error: 'Card image: choose an image photo (PNG/JPG) – very large photos are compressed automatically.' });
      const storedCardImage = imageDataUrl ? await storeImage(imageDataUrl, 'scratch-cards') : undefined;
      let id = typeof x?.id === 'string' && keep.has(x.id) && !seen.has(x.id) ? x.id : crypto.randomUUID();
      seen.add(id);
      cards.push({ id, display, phone, active: x?.active !== false, ...(storedCardImage ? { imageDataUrl: storedCardImage } : {}), ...(products.length ? { products, ...(productVendors.some(Boolean) ? { productVendors } : {}) } : {}) });
    }
    db.data.settings = { ...db.data.settings, scratchCards: cards };
    await db.write();
    res.json({ cards });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message || 'Server error' });
  }
}));

// ---------- Registration form questions (Admin → Reg form → Questions) ----------
const CORE_QKEYS = ['name', 'phone', 'dob', 'tshirtSize', 'gender', 'emergencyName', 'emergencyPhone'];
admin.get('/reg-form/questions', (_req, res) => res.json({ questions: regFormQuestions(db) }));
admin.put('/reg-form/questions', h(async (req, res) => {
  const raw = req.body?.questions;
  if (!Array.isArray(raw) || raw.length > 60) return res.status(400).json({ error: 'Questions: a list of up to 60 questions' });
  const TYPES = ['text', 'tel', 'date', 'number', 'choice'];
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  const questions: RegQuestion[] = [];
  for (const x of raw as { id?: unknown; key?: unknown; label?: unknown; type?: unknown; options?: unknown; required?: unknown; included?: unknown }[]) {
    const label = String(x?.label ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!label) return res.status(400).json({ error: 'Every question needs a label' });
    const lk = label.toLowerCase();
    if (seenLabels.has(lk)) return res.status(400).json({ error: `Duplicate question label "${label}"` });
    seenLabels.add(lk);
    const coreKey = CORE_QKEYS.includes(String(x?.key ?? '')) ? String(x.key) : undefined;
    const def = coreKey ? DEFAULT_FORM_QUESTIONS.find((d) => d.key === coreKey) : undefined;
    const type = (coreKey ? def!.type : TYPES.includes(String(x?.type)) ? String(x.type) : 'text') as RegQuestion['type'];
    let options: string[] | undefined;
    if (type === 'choice') {
      const seen = new Set<string>();
      options = [];
      for (const o of Array.isArray(x?.options) ? x.options : []) {
        const t = String(o ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
        if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); options.push(t); }
      }
      if (options.length > 20) return res.status(400).json({ error: `${label}: up to 20 options` });
      if (!options.length) options = def?.options ? [...def.options] : [];
    }
    let id = coreKey ?? (typeof x?.id === 'string' && /^q-[a-z0-9-]+$/.test(x.id) && !seenIds.has(x.id) ? x.id : `q-${crypto.randomUUID().slice(0, 8)}`);
    if (seenIds.has(id)) return res.status(400).json({ error: `Duplicate question "${label}"` });
    seenIds.add(id);
    const locked = def?.locked === true;
    questions.push({
      id, ...(coreKey ? { key: coreKey } : {}), label, type,
      ...(options ? { options } : {}),
      required: locked ? true : x?.required !== false,
      included: locked ? true : x?.included !== false,
      ...(coreKey ? { core: true } : {}), ...(locked ? { locked: true } : {}),
    });
  }
  for (const k of CORE_QKEYS) if (!seenIds.has(k)) return res.status(400).json({ error: 'Core questions (name, phone, date of birth, size, gender, emergency contact) cannot be removed' });
  for (const q of questions) if (q.included && q.type === 'choice' && !q.options?.length) return res.status(400).json({ error: `${q.label}: add at least one option` });
  db.data.settings = { ...db.data.settings, regFormQuestions: questions };
  await db.write();
  res.json({ questions });
}));

// ---------- Runner messages (Admin → Messages: the texts runners receive) ----------
admin.get('/messages', (_req, res) => res.json({ templates: messageTemplates(db), defaults: DEFAULT_TEMPLATES, textSize: db.data.settings?.messagesTextSize ?? 'm' }));
admin.put('/messages', h(async (req, res) => {
  const cur = messageTemplates(db);
  const next = { ...cur };
  const normalize = (v: unknown, existing: TemplateVariants): TemplateVariants | null => {
    if (typeof v === 'string') return v.length > 2000 ? null : { en: v.replace(/\r\n/g, '\n'), ta: existing.ta, hi: existing.hi };
    if (v && typeof v === 'object') {
      const o = v as Partial<TemplateVariants>;
      const out = { en: String(o.en ?? existing.en), ta: String(o.ta ?? existing.ta), hi: String(o.hi ?? existing.hi) };
      return [out.en, out.ta, out.hi].some((x) => x.length > 2000) ? null : { en: out.en.replace(/\r\n/g, '\n'), ta: out.ta.replace(/\r\n/g, '\n'), hi: out.hi.replace(/\r\n/g, '\n') };
    }
    return null;
  };
  for (const k of ['barcode', 'checkin', 'checkout', 'duplicate', 'vendor'] as (keyof MessageTemplates)[]) {
    const v = req.body?.[k];
    if (v === undefined) continue;
    const nv = normalize(v, cur[k]);
    if (!nv) return res.status(400).json({ error: `${k}: text up to 2000 characters` });
    next[k] = nv;
  }
  if (!next.barcode.en.trim()) return res.status(400).json({ error: 'The registration message cannot be empty' });
  const ts = req.body?.textSize;
  if (ts !== undefined && !['s', 'm', 'l', 'xl'].includes(ts)) return res.status(400).json({ error: 'Message text size: small, medium, large or extra large' });
  // English changed but a language version was left untouched: it is now stale, so clear it and let
  // auto-translation refill it below (a version the admin edited in this same save is kept).
  for (const k of ['barcode', 'checkin', 'checkout', 'duplicate', 'vendor'] as (keyof MessageTemplates)[]) {
    if (next[k].en !== cur[k].en) {
      const cleared = { ...next[k] };
      if (cleared.ta === cur[k].ta) cleared.ta = '';
      if (cleared.hi === cur[k].hi) cleared.hi = '';
      next[k] = cleared;
    }
  }
  db.data.messages = next;
  if (ts !== undefined) db.data.settings = { ...db.data.settings, messagesTextSize: ts };
  await ensureMessageTranslations(db); // fill blank Tamil/Hindi versions from English (best effort)
  await db.write();
  res.json({ templates: messageTemplates(db), defaults: DEFAULT_TEMPLATES, textSize: db.data.settings?.messagesTextSize ?? 'm' });
}));

// Barcode prefix (Reg form tab): the word before the random part of every NEW barcode.
// Barcodes already given out keep their prefix, so passes people already have stay valid.
// Suffix (optional): a word after it, e.g. RUN-7K3QX9MP-CHENNAI25.
const barcodePrefix = () => db.data.settings?.barcodePrefix || DEFAULT_BARCODE_PREFIX;
const barcodeWords = () => ({ prefix: barcodePrefix(), suffix: db.data.settings?.barcodeSuffix ?? '', default: DEFAULT_BARCODE_PREFIX });
admin.get('/barcode-prefix', (_req, res) => res.json(barcodeWords()));
admin.put('/barcode-prefix', h(async (req, res) => {
  const b = req.body ?? {};
  const next = { ...db.data.settings };
  if (b.prefix !== undefined) {
    const prefix = String(b.prefix).trim().toUpperCase();
    if (!BARCODE_PREFIX_RE.test(prefix)) return res.status(400).json({ error: 'Prefix: 1 to 5 letters or digits, e.g. RUN, EXPO, MEET' });
    next.barcodePrefix = prefix;
  }
  if (b.suffix !== undefined) {
    const suffix = String(b.suffix ?? '').trim().toUpperCase();
    if (!BARCODE_SUFFIX_RE.test(suffix)) return res.status(400).json({ error: 'Suffix: up to 10 letters or digits, e.g. 2026, CHENNAI25 – or leave it empty' });
    next.barcodeSuffix = suffix;
  }
  db.data.settings = next;
  await db.write();
  res.json(barcodeWords());
}));

// Census (bottom of the Reg form tab): categories the admin added, e.g. "Blood group" → that form question.
admin.get('/census-categories', (_req, res) => res.json({ categories: db.data.settings?.censusCategories ?? [] }));
admin.put('/census-categories', h(async (req, res) => {
  const raw = req.body?.categories;
  if (!Array.isArray(raw)) return res.status(400).json({ error: 'categories: a list of names' });
  const seen = new Set<string>();
  const categories = raw.map((c: unknown) => String(c ?? '').trim().replace(/\s+/g, ' ').slice(0, 60))
    .filter((c: string) => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase())).slice(0, 30);
  db.data.settings = { ...db.data.settings, censusCategories: categories };
  await db.write();
  res.json({ categories });
}));

mountRunner(app, admin, db, h);
mountVendor(app, db, h);
mountPrinting(app, admin, db);
app.use('/api/admin', admin);

// The built app (local mode only). On Vercel the SPA is served by the platform and
// /api/* is routed to api/index.ts, so there is no dist/ to serve here.
const DIST = path.resolve('dist');
const serveStatic = !process.env.VERCEL && fs.existsSync(path.join(DIST, 'index.html'));
if (serveStatic) app.use(express.static(DIST, {
  index: false,
  setHeaders: (res, filePath) => {
    if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('cache-control', 'public, max-age=31536000, immutable');
    else res.setHeader('cache-control', 'no-cache');
  },
}));
if (serveStatic) app.get(/^\/(?!api\/).*/, (_req, res, next) => {
  const index = path.join(DIST, 'index.html');
  if (fs.existsSync(index)) { res.setHeader('cache-control', 'no-cache'); res.sendFile(index); }
  else next();
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
  const e = err as { type?: string; status?: number; name?: string };
  if (e?.type === 'entity.too.large' || e?.status === 413) return res.status(413).json({ error: 'Image is too large. Please choose a smaller photo.' });
  if (e?.name === 'SyntaxError' || e?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request data.' });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

return app;
}

export async function listen(): Promise<void> {
  const db: Db = postgresEnabled() ? await openPostgresDb() : await openDb();
  await ensureBootstrapAdmin(db).catch((e) => console.error('[bootstrap] failed:', e));
  // Stopping RunPass (Ctrl+C / restart): save everything first, so the next start needs no journal replay.
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      db.flushNow().catch(() => {}).finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
      setTimeout(() => process.exit(1), 5000).unref();
    });
  }
  const app = await createApp(db);
  // backlog: room for thousands of phones connecting in the same second (macOS caps it at kern.ipc.somaxconn, 128 by default)
  const server = app.listen({ port: PORT, backlog: 4096 }, () => {
    console.log(`[api] RunPass API on http://localhost:${PORT} (data: ${postgresEnabled() ? 'Supabase Postgres' : DB_FILE})`);
  });
  server.keepAliveTimeout = 65_000; // phones keep their connection between requests (fewer new connections in a rush)
  server.headersTimeout = 66_000;
}

// started directly (npm run start:api), not imported – with / or, on Windows, \ in the path
const isMain = /[\\/]server[\\/]index\.[jt]s$/.test(process.argv[1] ?? '');
if (isMain) void listen();
