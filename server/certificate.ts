import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import * as harfbuzz from 'harfbuzzjs';
import { put as blobPut } from '@vercel/blob';
import type { Db } from './db.ts';
import type { Participant } from '../shared/types.ts';
import { DEFAULT_LAYOUT, DEFAULT_TEMPLATE, TEMPLATE_MAX_BYTES, TEMPLATE_MAX_PX, type PaperLayout, type PrintTemplate, type TemplateImage } from '../shared/print.ts';
import { CERT_FONT_FILES, textEngine } from '../shared/certText.ts';
import { CERT_DETAILS, certificateBody, parseCertificate, picturesOf, type CertificateDesign, type CertValues } from '../shared/certificate.ts';
import { CERT_SAMPLES, fromTemplate } from '../shared/certSamples.ts';
import { fmtRunTime, nameOfRun, runTime } from '../shared/runTime.ts';
import { blobEnabled, pathnameOfBlobUrl, presignedGetUrl } from './blobImages.ts';
import { fmtClock, fmtDate, startOfRun } from './time.ts';

/** The certificate made in Admin → Certificate: its fonts and pictures, what it says about a runner, and its routes. */

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fonts');
const engine = textEngine(harfbuzz, (file) => { try { return fs.readFileSync(path.join(FONT_DIR, file)); } catch { return undefined; } });

/** A design together with the pictures on it (as data: URLs – the renderer fetches nothing itself). */
export interface ReadyCertificate { design: CertificateDesign; picture: (i: TemplateImage) => string | undefined }

const loaded = new Map<string, string>(); // file → data: URL
async function loadPicture(i: TemplateImage, dir: string): Promise<string | undefined> {
  const known = loaded.get(i.file);
  if (known) return known;
  let bytes: Buffer;
  try {
    if (i.url) {
      if (!pathnameOfBlobUrl(i.url)) return undefined; // only from our own picture store
      const res = await fetch((await presignedGetUrl(i.url)) ?? i.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      bytes = Buffer.from(await res.arrayBuffer());
    } else bytes = fs.readFileSync(path.join(dir, path.basename(i.file)));
  } catch (e) {
    console.warn('[certificate] picture left out:', (e as Error).message);
    return undefined;
  }
  if (loaded.size > 24) loaded.clear();
  loaded.set(i.file, `data:${i.mime};base64,${bytes.toString('base64')}`);
  return loaded.get(i.file);
}
export async function readyCertificate(design: CertificateDesign, dir: string): Promise<ReadyCertificate> {
  const found = new Map(await Promise.all(picturesOf(design).map(async (i) => [i.file, await loadPicture(i, dir)] as const)));
  return { design, picture: (i) => found.get(i.file) };
}

/** The certificate as SVG on a sheet of W × H mm: as large as fits, turned when the sheet lies the other way. */
export function certificateOn(W: number, H: number, c: ReadyCertificate, values: CertValues, layer: 'all' | 'shared' | 'personal'): string {
  const d = c.design, body = certificateBody(d, values, engine, { layer, picture: c.picture });
  if (W === d.w && H === d.h) return body;
  const turn = W !== H && d.w !== d.h && W > H !== d.w > d.h, [w, h] = turn ? [H, W] : [W, H], s = Math.min(w / d.w, h / d.h);
  const fitted = `<g transform="translate(${(w - d.w * s) / 2} ${(h - d.h * s) / 2}) scale(${s})">${body}</g>`;
  return turn ? `<g transform="translate(${W} 0) rotate(90)">${fitted}</g>` : fitted;
}
/** The paper of the certificate itself (the picture and PDF runners download). */
export const certificatePaper = (d: CertificateDesign): PaperLayout => ({
  ...DEFAULT_LAYOUT, paperPreset: 'custom', paperWidthMm: d.w, paperHeightMm: d.h, printableWidthMm: d.w, dpi: 300, commandSet: 'driver',
  marginLeftMm: 0, marginRightMm: 0, marginTopMm: 0, marginBottomMm: 0,
});

/** "5 Kms", "5KM" → "5 km" */
const tidyDistance = (s?: string) => (s?.trim() || '5 km').replace(/^(\d+(?:\.\d+)?)\s*(?:k\.?\s?m\.?s?|kilomet(?:er|re)s?)\.?$/i, '$1 km');
/** What the certificate can say about this runner. */
export function certValues(db: Db, p: Pick<Participant, 'name' | 'printNumber' | 'tshirtIssuedAt' | 'certificateIssuedAt' | 'age' | 'gender'>): CertValues {
  const s = db.data.settings?.runnerPage, t = p.certificateIssuedAt ? runTime(p, startOfRun(s)) : null;
  return {
    name: p.name.trim().replace(/\s+/g, ' ') || '(no name)',
    bib: p.printNumber ? String(p.printNumber) : '',
    runtime: t && t.ms >= 60_000 ? fmtRunTime(t.ms) : '', // two scans in the same minute were not a run
    finish: fmtClock(p.certificateIssuedAt),
    age: p.age === undefined ? '' : String(p.age),
    gender: p.gender ?? '',
    date: s?.eventDate ? fmtDate(`${s.eventDate}T12:00:00Z`) : fmtDate(p.certificateIssuedAt),
    event: nameOfRun(s?.regHeading),
    distance: tidyDistance(s?.regDescriptions?.find((d) => d.trim()) ?? s?.regDescription),
    place: s?.venue ?? '',
  };
}
/** For looking at a design: the newest runner, with an example for everything not known about them yet. */
export function sampleValues(db: Db, bibFrom: number): CertValues {
  const p = [...db.data.participants].reverse().find((x) => x.name);
  const v = certValues(db, p ?? { name: 'Sample Runner' });
  const example = { ...Object.fromEntries(CERT_DETAILS.map((d) => [d.key, d.example])), bib: String(bibFrom), date: fmtDate(new Date().toISOString()), place: '' } as CertValues;
  return Object.fromEntries(CERT_DETAILS.map(({ key }) => [key, v[key] || example[key]])) as CertValues;
}
/** Before an organiser has set anything up, runners get the first sample. */
export const FIRST_CERTIFICATE = CERT_SAMPLES[0].build(297, 210);

/** PNG or JPEG, and its size, from the first bytes. */
type ImageInfo = (b: Buffer) => { mime: 'image/png' | 'image/jpeg'; width: number; height: number } | null;
const PICTURE_FILE = /^(?:(?:cert|tpl)-[0-9a-f]{16}\.(?:png|jpg)|print-templates\/(?:exit|certificate)\/[0-9a-f]{24}\.(?:png|jpg))$/;

export function mountCertificate(admin: Router, db: Db, o: {
  dir: string; imageInfo: ImageInfo; template: () => PrintTemplate; paper: () => PaperLayout; bibFrom: () => number; log: (msg: string) => void;
  draw: (d: CertificateDesign, v: CertValues, as: 'png' | 'pdf') => Promise<Buffer>;
}) {
  const data = db.data;
  const h = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

  admin.get('/certificate', (_req, res) => {
    const saved = data.print?.template, design = saved?.certificate ?? null;
    // made in Printer → Bib & certificate, before there was this page
    const earlier = saved?.exitImage || saved?.exitElements?.length ? fromTemplate(o.template(), o.paper()) : null;
    res.set('cache-control', 'no-store').json({ design, earlier, values: sampleValues(db, o.bibFrom()) });
  });
  admin.put('/certificate', h(async (req, res) => {
    if (req.body?.design === null) { // none: the design from Printer → Bib & certificate counts again
      if (data.print?.template) data.print = { ...data.print, template: { ...data.print.template, certificate: undefined } };
      await db.write();
      return res.json({ design: null });
    }
    const r = parseCertificate(req.body?.design);
    if ('error' in r) return res.status(400).json({ error: r.error });
    data.print = { ...data.print, template: { ...DEFAULT_TEMPLATE, ...data.print?.template, certificate: r.design } };
    o.log(`Certificate saved by ${req.user!.username}`);
    await db.write();
    tidyUp(r.design);
    res.json({ design: r.design });
  }));

  /** A picture goes a day after it was last on a saved certificate (until then "Undo" can bring it back). */
  function tidyUp(d: CertificateDesign) {
    const used = new Set(picturesOf(d).map((i) => i.file)), now = new Date();
    try {
      for (const f of fs.readdirSync(o.dir)) {
        const file = path.join(o.dir, f);
        if (!f.startsWith('cert-')) continue;
        if (used.has(f)) fs.utimesSync(file, now, now); // its date = when it was last used
        else if (now.getTime() - fs.statSync(file).mtimeMs > 86_400_000) fs.rmSync(file, { force: true });
      }
    } catch { /* no folder yet, or hosted (pictures live in the picture store) */ }
  }
  admin.post('/certificate/picture', express.raw({ type: ['image/png', 'image/jpeg'], limit: TEMPLATE_MAX_BYTES + 1024 }), h(async (req, res) => {
    const buf = req.body as Buffer, info = Buffer.isBuffer(buf) && buf.length ? o.imageInfo(buf) : null;
    if (!info) return res.status(400).json({ error: 'Choose a PNG or JPEG picture' });
    if (info.width > TEMPLATE_MAX_PX || info.height > TEMPLATE_MAX_PX) return res.status(400).json({ error: `Picture too large (${info.width} × ${info.height}) – up to ${TEMPLATE_MAX_PX} a side` });
    const name = decodeURIComponent(String(req.get('x-file-name') ?? 'picture')).replace(/[^\w .()-]/g, '').slice(0, 100) || 'picture';
    const hash = crypto.createHash('sha256').update(buf).digest('hex'), ext = info.mime === 'image/png' ? 'png' : 'jpg';
    let file = `cert-${hash.slice(0, 16)}.${ext}`, url: string | undefined;
    if (blobEnabled()) {
      file = `print-templates/certificate/${hash.slice(0, 24)}.${ext}`;
      url = (await blobPut(file, buf, { access: 'private', contentType: info.mime, addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 3600 })).url;
    } else {
      fs.mkdirSync(o.dir, { recursive: true });
      fs.writeFileSync(path.join(o.dir, file), buf);
    }
    const image: TemplateImage = { file, ...(url ? { url } : {}), mime: info.mime, name, widthPx: info.width, heightPx: info.height, bytes: buf.length, uploadedAt: new Date().toISOString() };
    res.status(201).json({ image });
  }));
  admin.get('/certificate/picture', h(async (req, res) => {
    const file = String(req.query.file ?? '');
    if (!PICTURE_FILE.test(file)) return res.status(404).json({ error: 'No such picture' });
    if (!file.includes('/')) return res.type(path.extname(file)).set('cache-control', 'private, max-age=86400').sendFile(path.join(o.dir, file), (e) => { if (e && !res.headersSent) res.status(404).json({ error: 'No such picture' }); });
    const known = [...picturesOf(data.print?.template?.certificate), data.print?.template?.exitImage].find((i) => i?.file === file)?.url ?? String(req.query.url ?? '');
    const signed = pathnameOfBlobUrl(known) === file ? await presignedGetUrl(known) : null;
    if (!signed) return res.status(404).json({ error: 'No such picture' });
    res.set('cache-control', 'private, max-age=300').redirect(302, signed);
  }));

  // the same font files the server draws with, for the editor
  admin.get('/certificate/font', (req, res) => {
    const file = String(req.query.file ?? '');
    if (!CERT_FONT_FILES.includes(file)) return res.status(404).json({ error: 'No such font' });
    res.type('font/ttf').set('cache-control', 'private, max-age=604800').sendFile(path.join(FONT_DIR, file));
  });

  /** One certificate exactly as runners get it, for a design that need not be saved. */
  admin.post('/certificate/sample', h(async (req, res) => {
    const r = parseCertificate(req.body?.design);
    if ('error' in r) return res.status(400).json({ error: r.error });
    const as = req.body?.as === 'png' ? 'png' as const : 'pdf' as const, name = String(req.body?.name ?? '').trim().slice(0, 100);
    res.type(as).set('cache-control', 'no-store').send(await o.draw(r.design, { ...sampleValues(db, o.bibFrom()), ...(name ? { name } : {}) }, as));
  }));
}
