import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { hashRunnerPassword, isOldRunnerHash, verifyPassword } from './hashPool.ts';
import jwt from 'jsonwebtoken';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { Db } from './db.ts';
import { assignedScratchCard, backfillNotifications, findById, findByPhone, findByUsername, ensureNotificationTranslations, formatTplValues, indianMobile, issueLogin, localizedTemplateText, normEmail, onDuplicate, onRegistered, onScan, renderedMessage, scanAt, scanPoints, scratchFor, templateSnapshotFor, templateVariant, ValidationError } from './logic.ts';
import { renderTemplate } from '../shared/messages.ts';
import { cookieOpts, sessionSecret } from './auth.ts';
import { bibPicture, isJpeg, pdfFromPng } from './runnerImages.ts';
import { designVersion, hasUploadedDesign, labelLayers, labelPicture, paperOf, samplePicture } from './print.ts';
import { picture, pictureKey, sendPicture } from './pictureCache.ts';
import { barcodePicture } from './barcodeImage.ts';
import { sendPush, validSubscription, vapidKeys } from './webpush.ts';
import * as backup from './sheetBackup.ts';
import { DEFAULT_NUMBERING, NUMBER_MAX } from '../shared/print.ts';
import { NOTIFICATION_TEXT, type NotificationKind, type Participant, type RunnerPageSettings, type RunnerView } from '../shared/types.ts';

/**
 * The runners' side: their login (username + password from the registration form), their personal page
 * (barcode → bib number after check-in → certificate after check-out), notifications, and the admin's
 * settings for it (event name, certificate wording, logo, bib numbers, Google Sheet backup).
 */
export const DEFAULT_RUNNER_PAGE: Omit<RunnerPageSettings, 'bibFrom'> = {
  eventName: '5 km Run',
};
const COOKIE = 'runpass_runner';
const SECRET = `${sessionSecret}:runner`;
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60_000;
const WRONG_LOGIN = 'That login and password don’t match. Please check them and try again.';
const WRONG_DETAILS = "Those details don't match a registration. Check the phone number and date of birth you registered with, or ask at the help desk.";

type H = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => void;

/** When and where the run is (Admin → Registration form) – only what the admin filled in. */
export const eventPlace = (s?: Partial<RunnerPageSettings>) => ({
  ...(s?.eventDate ? { eventDate: s.eventDate } : {}),
  ...(s?.eventTime ? { eventTime: s.eventTime } : {}),
  ...(s?.venue ? { venue: s.venue } : {}),
  ...(s?.mapUrl ? { mapUrl: s.mapUrl } : {}),
});

export function mountRunner(app: express.Express, admin: Router, db: Db, h: H) {
  const settings = (): RunnerPageSettings => ({
    eventName: db.data.settings?.runnerPage?.eventName || DEFAULT_RUNNER_PAGE.eventName,
    ...(db.data.settings?.runnerPage?.subHeading ? { subHeading: db.data.settings.runnerPage.subHeading } : {}),
    ...(db.data.settings?.runnerPage?.bibOn === false ? { bibOn: false } : {}),
    bibFrom: { ...DEFAULT_NUMBERING, ...db.data.print?.settings?.numbering }.from,
    ...(db.data.settings?.runnerPage?.regHeading ? { regHeading: db.data.settings.runnerPage.regHeading } : {}),
    ...(db.data.settings?.runnerPage?.regEyebrow ? { regEyebrow: db.data.settings.runnerPage.regEyebrow } : {}),
    ...(db.data.settings?.runnerPage?.regEyebrowSize ? { regEyebrowSize: db.data.settings.runnerPage.regEyebrowSize } : {}),
    ...(db.data.settings?.runnerPage?.regDescription ? { regDescription: db.data.settings.runnerPage.regDescription } : {}),
    ...(db.data.settings?.runnerPage?.regDescriptions?.length ? { regDescriptions: db.data.settings.runnerPage.regDescriptions } : {}),
    ...eventPlace(db.data.settings?.runnerPage),
  });
  const rateKey = (req: Request): string => {
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
    return ipKeyGenerator(fwd || req.ip || req.socket.remoteAddress || 'unknown');
  };
  const perMinute = (max: number) => rateLimit({ windowMs: 60_000, limit: max, keyGenerator: rateKey, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many tries – wait a minute and try again.' } });
  const loginLimit = perMinute(Number(process.env.RATE_LIMIT_LOGIN ?? 300));

  // ---------- session ----------
  const sign = (res: Response, p: Participant) => {
    const token = jwt.sign({ sub: p.id, v: p.sessionVersion ?? 0 }, SECRET, { expiresIn: '60d' });
    res.cookie(COOKIE, token, { ...cookieOpts(), maxAge: 60 * 24 * 3600 * 1000 });
  };
  /** The signed-in runner (a new password signs out older sign-ins). */
  const runnerOf = (req: Request): Participant | undefined => {
    const token = req.cookies?.[COOKIE];
    if (!token) return undefined;
    try {
      const t = jwt.verify(token, SECRET) as { sub: string; v: number };
      const p = findById(db, t.sub);
      return p && !p.blockedAt && (p.sessionVersion ?? 0) === t.v ? p : undefined;
    } catch {
      return undefined;
    }
  };
  const needRunner = (req: Request, res: Response): Participant | undefined => {
    const p = runnerOf(req);
    if (!p) res.status(401).json({ error: 'Please log in' });
    return p;
  };

  // ---------- wrong tries: 5 in a row → locked for 15 minutes ----------
  // Kept for any name / phone typed, registered or not, so a lock never tells anyone whether a number is registered.
  const tries = new Map<string, { n: number; until?: number }>();
  const lockedFor = (key: string) => {
    const t = tries.get(key);
    return t?.until && t.until > Date.now() ? Math.ceil((t.until - Date.now()) / 60_000) : 0;
  };
  const wrong = (key: string) => {
    const t = tries.get(key) ?? { n: 0 };
    t.n++;
    if (t.n >= LOCK_AFTER) { t.n = 0; t.until = Date.now() + LOCK_MS; }
    tries.set(key, t);
    if (tries.size > 50_000) tries.delete(tries.keys().next().value!);
  };
  const lockMsg = (min: number) => `Too many wrong tries. Please wait ${min} minute${min === 1 ? '' : 's'} and try again.`;

  app.post('/api/runner/login', loginLimit, h(async (req, res) => {
    const typed = String(req.body?.username ?? '').trim().toLowerCase().slice(0, 60);
    const password = String(req.body?.password ?? '').trim().slice(0, 60);
    // people remember their phone number better than a username: either one works (and both count towards the same lock)
    const p = findByUsername(db, typed) ?? (indianMobile(typed) ? findByPhone(db, typed) : undefined);
    const key = `u:${p?.username ?? (indianMobile(typed) || typed)}`;
    // a lock on the account itself is kept in the data file (survives a restart)
    const savedLock = p?.lockedUntil && Date.parse(p.lockedUntil) > Date.now() ? Math.ceil((Date.parse(p.lockedUntil) - Date.now()) / 60_000) : 0;
    const min = Math.max(lockedFor(key), savedLock);
    if (min) return res.status(429).json({ error: lockMsg(min), locked: true });
    const ok = !!p?.passwordHash && !p.blockedAt && (await verifyPassword(password, p.passwordHash));
    if (!ok) {
      wrong(key);
      if (p) {
        p.loginFails = (p.loginFails ?? 0) + 1;
        if (p.loginFails >= LOCK_AFTER) { p.loginFails = 0; p.lockedUntil = new Date(Date.now() + LOCK_MS).toISOString(); }
        db.writeSoon();
      }
      const m = lockedFor(key);
      return res.status(m ? 429 : 401).json({ error: m ? lockMsg(m) : WRONG_LOGIN, ...(m ? { locked: true } : {}) });
    }
    tries.delete(key);
    if (p!.loginFails || p!.lockedUntil) { delete p!.loginFails; delete p!.lockedUntil; db.writeSoon(); }
    if (isOldRunnerHash(p!.passwordHash!)) { // an older, slow hash: replace it with the fast one (same password)
      p!.passwordHash = await hashRunnerPassword(password);
      db.journal({ p: { id: p!.id, set: { passwordHash: p!.passwordHash } } }).catch((e) => console.error('[runner] could not save the new hash', e));
    }
    sign(res, p!);
    res.json({ ok: true });
  }));
  app.post('/api/runner/logout', h(async (req, res) => {
    // Revoke server-side too: bump sessionVersion so the just-used token (60-day JWT) is dead
    // everywhere, not merely removed from this browser's cookie jar. Awaited write for durability.
    const p = runnerOf(req);
    if (p) {
      p.sessionVersion = (p.sessionVersion ?? 0) + 1;
      await db.write();
    }
    res.clearCookie(COOKIE, cookieOpts());
    res.json({ ok: true });
  }));

  /** Forgot password: phone + date of birth → the username and a NEW password (the old one stops working). */
  app.post('/api/runner/forgot', loginLimit, h(async (req, res) => {
    const phone = indianMobile(String(req.body?.phone ?? ''));
    const dob = String(req.body?.dob ?? '').trim();
    if (!phone) return res.status(400).json({ error: 'Phone number: 10 digits, e.g. 98400 12345' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return res.status(400).json({ error: 'Please choose your date of birth' });
    const key = `f:${phone}`;
    const min = lockedFor(key);
    if (min) return res.status(429).json({ error: lockMsg(min), locked: true });
    const p = findByPhone(db, phone);
    if (!p || p.blockedAt || !p.dob || p.dob !== dob) {
      wrong(key);
      const m = lockedFor(key);
      return res.status(m ? 429 : 400).json({ error: m ? lockMsg(m) : WRONG_DETAILS, ...(m ? { locked: true } : {}) });
    }
    tries.delete(key);
    const password = await issueLogin(db, p);
    await db.journal({ p: { id: p.id, set: { username: p.username, passwordHash: p.passwordHash, sessionVersion: p.sessionVersion } } });
    db.writeSoon();
    console.log(`[runner] new password for ${p.username} (forgot password)`);
    res.json({ username: p.username, password });
  }));

  // ---------- the personal page ----------
  /** The viewer's chosen language (sent by the app on every request), for rendering message texts. */
  const langOf = (req: Request): string => {
    const v = req.get('x-runpass-lang');
    return v === 'ta' || v === 'hi' ? v : 'en';
  };
  const view = (p: Participant, lang = 'en'): RunnerView => ({
    name: p.name, username: p.username ?? '', barcode: p.barcode, eventName: settings().eventName, ...eventPlace(db.data.settings?.runnerPage),
    ...(p.tshirtSize ? { tshirtSize: p.tshirtSize } : {}),
    ...(p.tshirtIssuedAt ? { checkedInAt: p.tshirtIssuedAt, ...(p.printNumber && db.data.settings?.runnerPage?.bibOn !== false ? { bib: p.printNumber } : {}) } : {}),
    ...(p.certificateIssuedAt ? { checkedOutAt: p.certificateIssuedAt } : {}),
    notifications: [...(p.notifications ?? [])].reverse().map((n) => {
      // messages sent from a template re-render in the viewer's language from their stored values;
      // older ones (no snapshot) keep the text frozen at send time, unless a translation now exists
      const key = n.kind === 'registered' ? 'barcode' as const : n.kind;
      const snap = n.tpl ?? templateSnapshotFor(p);
      const rendered = n.tpl || !n.text || localizedTemplateText(db, key, lang).trim()
        ? renderTemplate(templateVariant(db, key, lang), formatTplValues(snap, lang)).trim()
        : '';
      return { ...n, ...NOTIFICATION_TEXT[n.kind], body: rendered || n.text || NOTIFICATION_TEXT[n.kind].body };
    }),
    pushKey: vapidKeys(db).publicKey,
    pushOn: !!p.pushSubs?.length,
    bibOn: db.data.settings?.runnerPage?.bibOn !== false,
    messageTextSize: db.data.settings?.messagesTextSize ?? 'm',
    scratch: scratchFor(db, p, 'first'),
    ...(p.certificateIssuedAt ? { scratchFinish: scratchFor(db, p, 'finish') } : {}),
  });
  app.get('/api/runner/me', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    // Older runners may have no messages at all (registered before they existed): rebuild the missing
    // milestone messages once, persist them, and their page shows them like everyone else's.
    const backfilled = backfillNotifications(db, p);
    if (backfilled) {
      p.notifications = backfilled;
      await db.journal({ p: { id: p.id, set: { notifications: backfilled } } });
      db.writeSoon();
    }
    // Assign scratch cards on first sight and persist them — the shuffle sticks:
    // 'first' from the first login; 'finish' once the certificate is issued (check-out).
    const set: Partial<Participant> = {};
    const first = assignedScratchCard(db, p, 'first');
    if (first && p.scratchCardId !== first.id) { p.scratchCardId = first.id; set.scratchCardId = first.id; }
    if (p.certificateIssuedAt) {
      const finish = assignedScratchCard(db, p, 'finish');
      if (finish && p.scratchFinishCardId !== finish.id) { p.scratchFinishCardId = finish.id; set.scratchFinishCardId = finish.id; }
    }
    if (Object.keys(set).length) {
      await db.journal({ p: { id: p.id, set } });
      db.writeSoon();
    }
    // a missing Tamil/Hindi version is auto-translated (once) and stored, then the page renders it
    await ensureNotificationTranslations(db, p, langOf(req));
    res.set('cache-control', 'no-store').json(view(p, langOf(req)));
  }));
  app.post('/api/runner/notifications/read', (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    for (const n of p.notifications ?? []) n.read = true;
    db.writeSoon();
    res.json({ ok: true });
  });
  /** Scratch card: permanently reveal this runner's assigned card in a slot (first / finish). */
  app.post('/api/runner/scratch', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    const slot = req.body?.slot === 'finish' ? 'finish' as const : 'first' as const;
    if (slot === 'finish' && !p.certificateIssuedAt) return res.status(404).json({ error: 'No certificate scratch card yet' });
    const card = assignedScratchCard(db, p, slot);
    if (!card) return res.status(404).json({ error: 'No scratch card right now' });
    if (slot === 'finish') {
      if (p.scratchFinishCardId !== card.id || p.scratchFinish?.cardId !== card.id) {
        p.scratchFinishCardId = card.id;
        p.scratchFinish = { cardId: card.id, at: new Date().toISOString() };
        await db.journal({ p: { id: p.id, set: { scratchFinishCardId: card.id, scratchFinish: p.scratchFinish } } });
        db.writeSoon();
      }
    } else if (p.scratchCardId !== card.id || p.scratch?.cardId !== card.id) {
      p.scratchCardId = card.id;
      p.scratch = { cardId: card.id, at: new Date().toISOString() };
      await db.journal({ p: { id: p.id, set: { scratchCardId: card.id, scratch: p.scratch } } });
      db.writeSoon();
    }
    res.json({ ok: true, scratch: scratchFor(db, p, slot) });
  }));
  /** Cash on Delivery: order one of the products on this runner's own scratch card – it lands in the linked vendor's account. */
  app.post('/api/runner/order', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    const product = Number(req.body?.product);
    const cardId = String(req.body?.cardId ?? '');
    if (!Number.isInteger(product) || product < 0 || product > 2) return res.status(400).json({ error: 'Choose a product to order' });
    const mine = [p.scratchCardId, p.scratch?.cardId, p.scratchFinishCardId, p.scratchFinish?.cardId].filter(Boolean);
    const card = (db.data.settings?.scratchCards ?? []).find((c) => c.id === cardId && c.active);
    if (!card || !mine.includes(cardId)) return res.status(404).json({ error: 'This item is not available to order' });
    if (!card.products?.[product]) return res.status(400).json({ error: 'This item is not available to order' });
    const vendor = (card.productVendors?.[product] ?? '').trim().toLowerCase();
    if (!vendor) return res.status(400).json({ error: 'This item cannot be ordered yet' });
    if (!db.data.users.some((u) => u.role === 'vendor' && u.username === vendor && !u.disabled)) return res.status(400).json({ error: 'This item is not available to order right now' });
    const existing = (db.data.orders ?? []).find((o) => o.participantId === p.id && o.cardId === cardId && o.product === product);
    if (existing) return res.json({ ok: true, order: existing, already: true });
    const order = { id: crypto.randomUUID(), vendor, cardId, product, participantId: p.id, name: p.name, phone: p.phone, at: new Date().toISOString() };
    (db.data.orders ??= []).push(order);
    await db.write();
    res.status(201).json({ ok: true, order });
  }));
  app.get('/api/runner/bib.png', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    if (!p.tshirtIssuedAt || !p.printNumber || db.data.settings?.runnerPage?.bibOn === false) return res.status(404).json({ error: 'Your bib number appears after check-in' });
    const s = settings();
    const o = { bib: p.printNumber, name: p.name, eventName: s.eventName, subHeading: s.subHeading };
    await sendPicture(req, res, pictureKey('bib', 3, o), 'png', () => bibPicture(o));
  }));
  app.get(['/api/runner/qr.png', '/api/runner/barcode.png'], h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    if (req.query.download === '1') {
      const safe = (p.name || 'runner').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'runner';
      res.attachment(`${safe}-${p.barcode}.png`);
    }
    await sendPicture(req, res, pictureKey('qr', p.barcode, p.name), 'png', () => barcodePicture(p.barcode, p.name));
  }));
  /** The certificate designed in Printer → Bib & certificate: the uploaded picture, each field where it was placed. */
  const certKey = (p: Participant, variant: string) => pictureKey('certificate', variant, designVersion('exit'), p.name, p.printNumber, p.certificateIssuedAt, p.tshirtIssuedAt, p.age, p.gender);
  const certificate = (p: Participant) => picture(certKey(p, '4k'), () => labelPicture('exit', p));
  // what the page shows: the same certificate, phone-sized (≈ 150 KB instead of a 4K picture)
  app.get('/api/runner/certificate-view.jpg', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    if (!p.certificateIssuedAt) return res.status(404).json({ error: 'Your certificate appears after check-out' });
    await sendPicture(req, res, certKey(p, 'view'), 'jpeg', () => labelPicture('exit', p, { longest: 1600, jpeg: true }));
  }));
  /*
   * Faster for a crowd: the page shows the certificate as two stacked pictures – the design (the same for everyone,
   * drawn once, kept by the phone) and the runner's own strip (name …), which is small and quick to draw.
   */
  const VIEW_PX = 1600;
  const layerInfo = new Map<string, { width: number; height: number; box: { x: number; y: number; w: number; h: number }; bgKey: string; layered: boolean }>();
  const layers = async (p: Participant) => {
    const key = certKey(p, 'top');
    const remember = (L: Awaited<ReturnType<typeof labelLayers>>) => {
      layerInfo.set(key, { width: L.width, height: L.height, box: L.box, bgKey: L.bgKey, layered: L.layered });
      if (layerInfo.size > 300_000) layerInfo.delete(layerInfo.keys().next().value!);
    };
    const top = await picture(key, async () => { const L = await labelLayers('exit', p, VIEW_PX); remember(L); return L.top; });
    if (!layerInfo.has(key)) remember(await labelLayers('exit', p, VIEW_PX)); // the picture was kept but not its position
    return { key, top, info: layerInfo.get(key)! };
  };
  app.get('/api/runner/certificate-view.json', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    if (!p.certificateIssuedAt) return res.status(404).json({ error: 'Your certificate appears after check-out' });
    const { key, info } = await layers(p);
    if (!info?.layered) return res.json({ layered: false, picture: `/api/runner/certificate-view.jpg?v=${certKey(p, 'view')}` });
    res.set('cache-control', 'private, no-cache').json({
      layered: true, width: info.width, height: info.height, box: info.box,
      background: `/api/runner/certificate-bg.jpg?v=${info.bgKey}`, top: `/api/runner/certificate-top.png?v=${key}`,
    });
  }));
  app.get('/api/runner/certificate-top.png', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    if (!p.certificateIssuedAt) return res.status(404).json({ error: 'Your certificate appears after check-out' });
    const key = certKey(p, 'top');
    res.set({ etag: `"${key}"`, 'cache-control': 'private, max-age=86400' });
    if (req.headers['if-none-match'] === `"${key}"`) return res.status(304).end();
    res.type('png').send((await layers(p)).top);
  }));
  // the design without any runner's details – the same for every runner, so phones and the server keep it
  app.get('/api/runner/certificate-bg.jpg', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    const L0 = { bgKey: pictureKey('bg', designVersion('exit')) };
    const v = String(req.query.v ?? '');
    res.set({ etag: `"${L0.bgKey}"`, 'cache-control': v === L0.bgKey ? 'private, max-age=86400, immutable' : 'private, no-cache' });
    if (req.headers['if-none-match'] === `"${L0.bgKey}"`) return res.status(304).end();
    const buf = await picture(`certbg:${L0.bgKey}`, async () => (await labelLayers('exit', p, VIEW_PX)).background());
    res.type('jpeg').send(buf);
  }));
  const fileName = (p: Participant, ext: string) => `certificate-${(p.name || 'runner').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'runner'}.${ext}`;
  app.get('/api/runner/certificate.:ext', h(async (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    const ext = String(req.params.ext);
    if (ext !== 'png' && ext !== 'pdf') return res.status(404).json({ error: 'Not found' });
    if (!p.certificateIssuedAt) return res.status(404).json({ error: 'Your certificate appears after check-out' });
    const key = certKey(p, ext === 'pdf' ? 'pdf' : '4k');
    res.set({ etag: `"${key}"`, 'cache-control': 'private, no-cache' });
    if (req.query.download !== '1' && req.headers['if-none-match'] === `"${key}"`) return res.status(304).end();
    if (ext === 'pdf') { // drawn straight as a JPEG on a drawing thread, then wrapped in a PDF page
      if (req.query.download === '1') res.attachment(fileName(p, 'pdf'));
      return res.type('pdf').send(await picture(key, async () => pdfFromPng(await picture(certKey(p, '4k-jpeg'), () => labelPicture('exit', p, { jpeg: true })), `${settings().eventName} – ${p.name}`)));
    }
    const png = await certificate(p);
    const jpg = isJpeg(png); // a large photo design comes out as a JPEG
    if (req.query.download === '1') res.attachment(fileName(p, jpg ? 'jpg' : 'png'));
    res.type(jpg ? 'jpeg' : 'png').send(png);
  }));

  // ---------- notifications: in the list on the page, live on the open page, and as phone notifications ----------
  app.post('/api/runner/push', (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    const sub = validSubscription(req.body?.subscription);
    if (!sub) return res.status(400).json({ error: 'This browser gave an address RunPass cannot use for notifications' });
    p.pushSubs = [...(p.pushSubs ?? []).filter((x) => x.endpoint !== sub.endpoint), { ...sub, at: new Date().toISOString() }].slice(-5);
    db.writeSoon();
    res.json({ ok: true });
  });
  app.delete('/api/runner/push', (req, res) => {
    const p = needRunner(req, res);
    if (!p) return;
    const endpoint = String(req.body?.endpoint ?? '');
    p.pushSubs = (p.pushSubs ?? []).filter((x) => endpoint && x.endpoint !== endpoint);
    db.writeSoon();
    res.json({ ok: true });
  });
  // Server-sent events: the open page hears at once when this runner is checked in / out.
  const streams = new Map<string, Set<Response>>();
  // Each open page holds one connection. Above this many, pages check every minute instead (the server and the
  // internet link stay quick for everyone). A Cloudflare quick tunnel allows only ≈ 200 open requests in total.
  const STREAM_MAX = Number(process.env.RUNNER_STREAM_MAX) || 2000;
  let open = 0;
  app.get('/api/runner/stream', (req, res) => {
    if (process.env.VERCEL) return res.status(204).end(); // serverless cannot hold SSE — the page polls /api/revision instead
    const p = needRunner(req, res);
    if (!p) return;
    if (open >= STREAM_MAX) return res.status(503).json({ error: 'Busy – this page checks for news every minute instead' });
    open++;
    res.once('close', () => { open--; });
    res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const set = streams.get(p.id) ?? new Set<Response>();
    streams.set(p.id, set.add(res));
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      set.delete(res);
      if (!set.size) streams.delete(p.id);
    });
  });
  const tellPage = (id: string) => { for (const r of streams.get(id) ?? []) r.write('event: update\ndata: {}\n\n'); };

  /** Phone push shows plain text: drop the *bold* / _italic_ / ~strike~ markers there (the page renders them). */
  const plainText = (t: string) => t.replace(/\*([^*\n]+)\*/g, '$1').replace(/_([^_\n]+)_/g, '$1').replace(/~([^~\n]+)~/g, '$1');

  function notify(p: Participant, kind: NotificationKind) {
    const text = renderedMessage(db, p, kind); // Admin → Messages template, rendered with this runner's details
    if (!text) return; // template left empty by the admin: nothing is sent
    (p.notifications ??= []).push({ id: crypto.randomUUID(), kind, at: new Date().toISOString(), text, tpl: templateSnapshotFor(p) });
    if (p.notifications.length > 20) p.notifications.splice(0, p.notifications.length - 20);
    setImmediate(async () => {
      tellPage(p.id);
      const subs = p.pushSubs ?? [];
      if (!subs.length) return;
      const msg = { title: NOTIFICATION_TEXT[kind].title, body: plainText(text), url: '/me', tag: kind };
      const results = await Promise.all(subs.map((s) => sendPush(db, s, msg)));
      const gone = new Set(subs.filter((_, i) => results[i] === 'gone').map((s) => s.endpoint));
      if (gone.size) { p.pushSubs = (p.pushSubs ?? []).filter((s) => !gone.has(s.endpoint)); db.writeSoon(); }
    });
  }
  // runs inside the scan, before it is saved – the notification is saved with the scan
  onScan.push((tx, p) => {
    if (tx.type === 'ENTRY') notify(p, 'checkin');
    else if (tx.type === 'EXIT') notify(p, 'checkout');
    else setImmediate(() => tellPage(p.id));
  });
  onRegistered.push(() => backup.kick(db));
  // Duplicate entry: the already-registered runner hears about it on their page (never the new number)
  onDuplicate.push((d) => {
    const existing = (d.phone ? findByPhone(db, d.phone) : undefined) ?? (d.email ? db.data.participants.find((x) => x.email && normEmail(x.email) === normEmail(d.email)) : undefined);
    if (!existing || existing.blockedAt) return;
    if (existing.notifications?.some((n) => n.kind === 'duplicate' && !n.read)) return; // don't pile up while it's still unseen
    notify(existing, 'duplicate');
    if (existing.notifications?.length) {
      db.journal({ p: { id: existing.id, set: { notifications: existing.notifications } } }).catch((e) => console.error('[runner] could not save the duplicate message', e));
    }
  });

  // ---------- Admin ----------
  admin.get('/runner-page', (_req, res) => res.json({ settings: settings(), defaults: DEFAULT_RUNNER_PAGE, backup: backup.status(db), script: backup.APPS_SCRIPT, columns: backup.BACKUP_COLUMNS, uploadedCertificate: hasUploadedDesign('exit'), certificatePaper: paperOf('exit') }));
  admin.put('/runner-page', h(async (req, res) => {
    const b = req.body ?? {};
    const cur = settings();
    const next: Omit<RunnerPageSettings, 'bibFrom'> = {
      eventName: cur.eventName, ...eventPlace(cur),
      ...(cur.subHeading ? { subHeading: cur.subHeading } : {}),
      ...(cur.bibOn === false ? { bibOn: false } : {}),
      ...(cur.regHeading ? { regHeading: cur.regHeading } : {}),
      ...(cur.regEyebrow ? { regEyebrow: cur.regEyebrow } : {}),
      ...(cur.regEyebrowSize ? { regEyebrowSize: cur.regEyebrowSize } : {}),
      ...(cur.regDescription ? { regDescription: cur.regDescription } : {}),
      ...(cur.regDescriptions?.length ? { regDescriptions: cur.regDescriptions } : {}),
    }; // older saves also had certificate wording / a logo: dropped
    if (b.eventName !== undefined) {
      const v = String(b.eventName).replace(/\s+/g, ' ').trim();
      if (v.length > 60) return res.status(400).json({ error: 'Event name: up to 60 characters' });
      if (!v) return res.status(400).json({ error: "Event name can't be empty" });
      next.eventName = v;
    }
    if (b.subHeading !== undefined) {
      const v = String(b.subHeading).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (v) next.subHeading = v; else delete next.subHeading;
    }
    if (b.bibOn !== undefined) next.bibOn = !!b.bibOn;
    if (b.eventDate !== undefined) {
      const v = String(b.eventDate).trim();
      if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))) return res.status(400).json({ error: 'Event date: please choose a date' });
      if (v) next.eventDate = v; else delete next.eventDate;
    }
    if (b.eventTime !== undefined) {
      const v = String(b.eventTime).trim();
      if (v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return res.status(400).json({ error: 'Start time: please choose a time' });
      if (v) next.eventTime = v; else delete next.eventTime;
    }
    if (b.venue !== undefined) {
      const v = String(b.venue).replace(/\s+/g, ' ').trim().slice(0, 120);
      if (v) next.venue = v; else delete next.venue;
    }
    if (b.mapUrl !== undefined) {
      const v = String(b.mapUrl).trim();
      if (v && (v.length > 500 || !/^https:\/\/\S+$/.test(v))) return res.status(400).json({ error: 'Map link: paste the full link from Google Maps, starting with https://' });
      if (v) next.mapUrl = v; else delete next.mapUrl;
    }
    if (b.regHeading !== undefined) {
      const v = String(b.regHeading).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (v) next.regHeading = v; else delete next.regHeading;
    }
    if (b.regEyebrow !== undefined) {
      const v = String(b.regEyebrow).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (v) next.regEyebrow = v; else delete next.regEyebrow;
    }
    if (b.regEyebrowSize !== undefined) {
      const n = Number(b.regEyebrowSize);
      if (Number.isFinite(n) && n >= 10) next.regEyebrowSize = Math.min(36, Math.round(n));
      else delete next.regEyebrowSize; // 0 / invalid = default eyebrow size
    }
    if (b.regDescription !== undefined) {
      const v = String(b.regDescription).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (v) next.regDescription = v; else delete next.regDescription;
    }
    if (b.regDescriptions !== undefined) {
      if (!Array.isArray(b.regDescriptions) || b.regDescriptions.length > 500) return res.status(400).json({ error: 'Descriptions: a list of up to 500 descriptions' });
      const list = b.regDescriptions.map((x: unknown) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean);
      if (list.length) { next.regDescriptions = list; next.regDescription = list[0]; }
      else { delete next.regDescriptions; delete next.regDescription; }
    }
    if (b.bibFrom !== undefined) {
      const from = Number(b.bibFrom);
      if (!Number.isInteger(from) || from < 1 || from > NUMBER_MAX) return res.status(400).json({ error: `Bib numbers start from: a whole number from 1 to ${NUMBER_MAX}` });
      const n = { ...DEFAULT_NUMBERING, ...db.data.print?.settings?.numbering };
      const to = Math.max(n.to, Math.min(NUMBER_MAX, from + 99_999));
      db.data.print = { ...db.data.print, settings: { ...db.data.print?.settings, numbering: { ...n, from, to } } as NonNullable<NonNullable<typeof db.data.print>['settings']> };
    }
    db.data.settings = { ...db.data.settings, runnerPage: next };
    await db.write();
    res.json({ settings: settings(), defaults: DEFAULT_RUNNER_PAGE, backup: backup.status(db), script: backup.APPS_SCRIPT, columns: backup.BACKUP_COLUMNS, uploadedCertificate: hasUploadedDesign('exit'), certificatePaper: paperOf('exit') });
  }));
  const sample = { name: 'Nirmesh Kumar', bib: settings().bibFrom };
  admin.get('/runner-page/certificate-preview.png', h(async (_req, res) => {
    const pic = await samplePicture('exit'); // the same paper, design and sample runner as Printer → Bib & certificate
    res.type(isJpeg(pic) ? 'jpeg' : 'png').set('cache-control', 'no-store').send(pic);
  }));
  admin.get('/runner-page/bib-preview.png', h(async (_req, res) => {
    const s = settings();
    res.type('png').set('cache-control', 'no-store').send(await bibPicture({ bib: s.bibFrom, name: sample.name, eventName: s.eventName, subHeading: s.subHeading }));
  }));
  admin.put('/sheet-backup', h(async (req, res) => res.json(await backup.save(db, req.body ?? {}))));
  admin.post('/sheet-backup/run', h(async (_req, res) => {
    await backup.flush(db);
    res.json(backup.status(db));
  }));
  // Help desk: a new password for a runner (also gives older registrations a login)
  admin.post('/participants/:id/login', h(async (req, res) => {
    const p = findById(db, String(req.params.id));
    if (!p) return res.status(404).json({ error: 'Not found' });
    const password = await issueLogin(db, p);
    await db.journal({ p: { id: p.id, set: { username: p.username, passwordHash: p.passwordHash, sessionVersion: p.sessionVersion } } });
    db.writeSoon();
    console.log(`[runner] new password for ${p.username} by ${req.user!.username}`);
    res.json({ username: p.username, password });
  }));
  // Check in / check out by hand from Registrations (same as a volunteer's scan)
  admin.post('/participants/:id/scan/:point', h(async (req, res) => {
    const p = findById(db, String(req.params.id));
    if (!p) return res.status(404).json({ error: 'Not found' });
    const point = String(req.params.point);
    if (!scanPoints(db).some((x) => x.id === point)) return res.status(404).json({ error: 'No such scan point' });
    res.json(await scanAt(db, point, p.barcode, req.user!.username));
  }));

  backup.start(db);
}

export { ValidationError };
