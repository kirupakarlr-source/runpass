import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { Db } from './db.ts';
import { onScan, nextBib, resetIndex } from './logic.ts';
import { rasterize, previewPng, colorPng, elementBoxes, templateSvg, usesTemplate, FONT_OPTS, type Design, type TemplateData, type TemplateKind } from './printLayout.ts';
import { fmtTime, startOfRun } from './time.ts';
import { certificatePaper, certValues, FIRST_CERTIFICATE, mountCertificate, readyCertificate, sampleValues } from './certificate.ts';
import { picturesOf, type CertificateDesign } from '../shared/certificate.ts';
import { pdfFromPng } from './runnerImages.ts';
import { drawOnThread } from './renderPool.ts';
import { pictureKey } from './pictureCache.ts';
import { blobEnabled, storeImage, deleteStoredImage, presignedGetUrl, pathnameOfBlobUrl } from './blobImages.ts';
import { put as blobPut } from '@vercel/blob';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import {
  DEFAULT_LAYOUT, DEFAULT_NUMBERING, DEFAULT_PRINT_SETTINGS, DEFAULT_TEMPLATE, NUMBER_MAX, type NumberingSettings, LAYOUT_LIMITS, PAPER_PRESETS, TEMPLATE_FIELDS, TEMPLATE_LIMITS, TEMPLATE_MAX_BYTES, TEMPLATE_MAX_PX,
  defaultElements, defaultExitElements, bibElements, certificateElements, applyPreset, EXIT_FIELDS, type PrintTemplate, type TemplateElement, type TemplateImage,
  type AgentDevices, type PaperLayout, type PrintJob, type PrintLogEntry, type PrintOverview, type PrintSettings,
  type PrintStats, type PrinterConfig, type PrinterInfo, type PrinterRole, type PrinterState, type PrinterStatus,
} from '../shared/print.ts';
import type { Participant } from '../shared/types.ts';

/**
 * Automatic entry / exit printing.
 *
 *  successful scan ──(same write)──▶ print job PENDING ──agent claims──▶ PRINTING ──agent confirms──▶ PRINTED
 *                                                                              └──agent reports error──▶ FAILED / back to PENDING
 *
 * - One job per successful scan transaction (transactionId is unique) – a scan can never print twice.
 * - Only the print agent can mark a job PRINTED, and only with the lease it was given when it claimed it.
 * - A job whose agent went silent mid-print becomes FAILED ("not confirmed"), never auto-reprinted:
 *   the admin checks the paper and presses Retry only if nothing came out.
 * - Errors where nothing reached the printer (printer off, out of range) are retried automatically.
 */

const LEASE_MS = Number(process.env.PRINT_LEASE_MS ?? 150_000); // longer than the agent's wait for a page to come out (90 s)
const AGENT_STALE_MS = Number(process.env.PRINT_AGENT_STALE_MS ?? 10_000);
const MAX_AUTO_ATTEMPTS = 5;
const KEY_FILE = path.resolve(process.env.PRINT_AGENT_KEY_FILE ?? 'data/agent.key');
const TEMPLATE_DIR = path.resolve(process.env.PRINT_TEMPLATE_DIR ?? 'data/templates');

type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

/** Shared secret for print agents (Authorization: Bearer <key>). Created once, kept in data/agent.key (chmod 600). */
export function agentKey(regenerate = false): string {
  // Hosted/serverless: the filesystem is read-only and per-instance — use the env secret,
  // else an ephemeral per-process key (printing agents then need PRINT_AGENT_KEY set to match).
  if (process.env.VERCEL) {
    const fromEnv = (process.env.PRINT_AGENT_KEY || '').trim();
    if (fromEnv.length >= 32) return fromEnv;
    return (agentKey as any).__ephemeral ??= (() => { const k = crypto.randomBytes(24).toString('base64url'); (agentKey as any).__ephemeral = k; return k; })();
  }
  if (!regenerate && fs.existsSync(KEY_FILE)) {
    const k = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (k.length >= 32) return k;
  }
  const k = crypto.randomBytes(24).toString('base64url');
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, k + '\n', { mode: 0o600 });
  fs.chmodSync(KEY_FILE, 0o600);
  return k;
}

/** Longest side of the bib / certificate pictures: 4K. */
export const PICTURE_PX = 3840;
/**
 * The runner's bib ('entry') or certificate ('exit') as a 4K PNG – exactly the design that is printed
 * (Printer → Bib & certificate). Set once printing is mounted.
 */
export let labelPicture: (kind: 'entry' | 'exit', p: Participant, o?: PictureOptions) => Promise<Buffer> = async () => { throw new Error('Printing is not ready'); };
/** longest: longest side in px (default 4K); jpeg: a small JPEG for showing on a phone. */
export type PictureOptions = { longest?: number; jpeg?: boolean };
/** Changes whenever the bib / certificate design, its paper or the bib-number settings change (for picture caching). */
export let designVersion: (kind: 'entry' | 'exit') => unknown = () => '';
/** The bib / certificate exactly as the Printer page previews it (same paper, design and sample runner), 4K. */
export let samplePicture: (kind: 'entry' | 'exit') => Promise<Buffer> = async () => { throw new Error('Printing is not ready'); };
/**
 * A label in two pieces, for phones: the background (the same for everyone – the phone keeps it) and this runner's
 * own layer, cut to the part with anything on it, with where it goes (box, in px of a width × height picture).
 */
export let labelLayers: (kind: 'entry' | 'exit', p: Participant, longest: number) => Promise<{
  layered: boolean; bgKey: string; width: number; height: number; top: Buffer; box: { x: number; y: number; w: number; h: number }; background: () => Promise<Buffer>;
}> = async () => { throw new Error('Printing is not ready'); };
/** The paper the bib ('entry') or certificate ('exit') is designed on. */
export let paperOf: (kind: 'entry' | 'exit') => { widthMm: number; heightMm: number; preset: string } = () => ({ widthMm: 0, heightMm: 0, preset: '' });
/** True when a design picture is uploaded for the bib ('entry') or certificate ('exit') in Printer → Bib & certificate. */
export let hasUploadedDesign: (kind: 'entry' | 'exit') => boolean = () => false;

export function mountPrinting(app: express.Express, admin: Router, db: Db) {
  let key = agentKey();
  const data = db.data;
  data.printJobs ??= [];
  data.printLog ??= [];

  // ---------- settings ----------
  const settings = (): PrintSettings => {
    const saved = data.print?.settings?.layout;
    const layout = { ...DEFAULT_LAYOUT, ...saved };
    if (saved && !saved.paperPreset) {
      // saved before paper sizes existed: name the size if it is a known one
      layout.paperPreset = PAPER_PRESETS.find((p) => sameSize(p, layout.paperWidthMm, layout.paperHeightMm))?.id ?? 'custom';
    }
    const ex = data.print?.settings?.exitLayout;
    return {
      ...DEFAULT_PRINT_SETTINGS, ...data.print?.settings, layout, numbering: { ...DEFAULT_NUMBERING, ...data.print?.settings?.numbering },
      exitLayout: ex ? { ...DEFAULT_LAYOUT, ...ex } : null,
    };
  };

  // ---------- bib numbers (1001, 1002, …) – given at check-in, in check-in order (logic.ts giveBib) ----------
  const nextFree = () => nextBib(db);
  /** Checked-in runners without a number (e.g. after "Start again"): numbers in check-in order. */
  function assignNumbers(): number {
    const n = settings().numbering;
    let next = nextFree();
    let given = 0;
    const waiting = data.participants.filter((p) => p.tshirtIssuedAt && !p.printNumber).sort((a, b) => a.tshirtIssuedAt!.localeCompare(b.tshirtIssuedAt!));
    for (const p of waiting) {
      if (next > n.to) break; // range full – they print the regular barcode until the range is widened
      p.printNumber = next++;
      given++;
    }
    if (given) {
      resetIndex();
      data.print = { ...data.print, nextNumber: next };
      log('info', `Bib numbers given: ${given} (next ${next <= n.to ? next : 'none – range full'})`);
    }
    return given;
  }
  const numberingStats = () => {
    const n = settings().numbering;
    const nums = data.participants.map((p) => p.printNumber).filter((x): x is number => !!x);
    const assigned = nums.length;
    const next = nextFree();
    return {
      assigned, waiting: data.participants.filter((p) => p.tshirtIssuedAt && !p.printNumber).length, next: next <= n.to ? next : null,
      lowest: nums.length ? Math.min(...nums) : null, highest: nums.length ? Math.max(...nums) : null,
    };
  };
  if (assignNumbers()) db.write();
  // ---------- label template (one background image + placed fields) ----------
  const template = (): PrintTemplate => {
    const t = data.print?.template;
    const l = settings().layout;
    const elements = t?.elements?.length ? t.elements : defaultElements(l.paperWidthMm, l.paperHeightMm);
    // Exit label has its own fields. Saved before that existed: start from the entry label's exit-safe fields.
    const exitElements = t?.exitElements?.length
      ? t.exitElements
      : t?.elements?.length
        ? elements.filter((e) => EXIT_FIELDS.includes(e.kind)).map((e) => ({ ...e, id: `exit-${e.id}`.slice(0, 40) }))
        : defaultExitElements(l.paperWidthMm, l.paperHeightMm);
    // Every field can be switched on: add any field a saved list doesn't have yet (switched off)
    const fill = (list: TemplateElement[], allowed: TemplateElement['kind'][], defaults: TemplateElement[], prefix: string) => [
      ...list,
      ...defaults.filter((d) => d.kind !== 'text' && allowed.includes(d.kind) && !list.some((e) => e.kind === d.kind))
        .map((d) => ({ ...d, id: `${prefix}${d.id}`, enabled: false })),
    ];
    const defs = defaultElements(l.paperWidthMm, l.paperHeightMm);
    return {
      ...DEFAULT_TEMPLATE, ...t,
      elements: fill(elements, TEMPLATE_FIELDS.map((f) => f.kind), defs, ''),
      exitElements: fill(exitElements, EXIT_FIELDS, defs, 'exit-'),
    };
  };
  /** The certificate runners get: the one from Admin → Certificate – or the first sample while nothing was ever set up here. */
  const certificate = (): CertificateDesign | undefined => data.print?.template?.certificate ?? (data.print?.template ? undefined : FIRST_CERTIFICATE);
  const imageCache = new Map<string, string>();
  /** What a bib shows. Print numbers on: the barcode holds the number (1001) – scanning it works like the regular code. */
  function entryData(p: Participant, at: string, s = settings()): TemplateData {
    const nb = s.numbering;
    const num = nb.enabled && p.printNumber ? String(p.printNumber) : undefined;
    return {
      name: p.name, barcode: num && nb.entryCode === 'number' ? num : p.barcode, ...(num ? { number: num } : {}),
      ...(s.includeRegistrationId ? { registrationId: shortReg(p) } : {}),
      reg: shortReg(p), size: p.tshirtSize, phone: p.phone, email: p.email, time: fmtTime(at), // for label templates
    };
  }
  /** What a certificate shows: name only – or, if chosen, the print number (and its barcode); never the regular code or registration details. */
  function exitData(p: Participant, at: string, s = settings(), values = !!certificate()): TemplateData {
    const nb = s.numbering;
    const num = nb.enabled && p.printNumber ? String(p.printNumber) : undefined;
    return {
      name: p.name, time: fmtTime(at),
      ...(num && nb.exitShows !== 'name' ? { number: num } : {}),
      ...(num && nb.exitShows === 'name-number-barcode' ? { barcode: num } : {}),
      ...(values ? { values: certValues(db, { ...p, certificateIssuedAt: at }) } : {}),
    };
  }
  labelPicture = async (kind, p, o) => {
    const s = settings();
    return picture(kind, kind === 'entry' ? entryData(p, p.tshirtIssuedAt ?? new Date().toISOString(), s) : exitData(p, p.certificateIssuedAt ?? new Date().toISOString(), s), o);
  };
  designVersion = (kind) => [layoutFor(kind), template(), settings().numbering, settings().includeRegistrationId, kind, ...(kind === 'exit' && certificate() ? [certValues(db, { name: '' }), startOfRun(data.settings?.runnerPage)] : [])]; // (the start time changes everyone's run time)
  samplePicture = (kind) => picture(kind, sampleData(kind, settings().includeRegistrationId));
  paperOf = (kind) => {
    const cert = kind === 'exit' ? certificate() : undefined, l = layoutFor(kind), [widthMm, heightMm] = cert ? [cert.w, cert.h] : [l.paperWidthMm, l.paperHeightMm];
    return { widthMm, heightMm, preset: PAPER_PRESETS.find((x) => (cert ? sameSize(x, widthMm, heightMm) : x.id === l.paperPreset))?.label ?? '' };
  };
  /** The drawing for one label: one piece (no uploaded background), or background + this runner's layer. */
  async function drawing(kind: 'entry' | 'exit', data: TemplateData) {
    const cert = kind === 'exit' ? certificate() : undefined;
    const l = cert ? certificatePaper(cert) : layoutFor(kind);
    const lw = { ...l, printableWidthMm: l.paperWidthMm };
    const d = await design(template(), kind, cert);
    const layered = !!d.certificate || (usesTemplate(kind, d) && !!d.imageHref);
    return {
      l, layered,
      bgKey: pictureKey('bg', designVersion(kind)),
      all: () => templateSvg(kind, data, lw, { design: d }),
      bg: () => templateSvg(kind, data, lw, { design: d, layer: 'background' }),
      fg: () => templateSvg(kind, data, lw, { design: d, layer: 'foreground' }),
    };
  }
  const widthFor = (l: { paperWidthMm: number; paperHeightMm: number }, longest: number) =>
    l.paperWidthMm >= l.paperHeightMm ? longest : Math.round((longest * l.paperWidthMm) / l.paperHeightMm);
  async function picture(kind: 'entry' | 'exit', data: TemplateData, o: PictureOptions = {}): Promise<Buffer> {
    const g = await drawing(kind, data);
    const width = widthFor(g.l, o.longest ?? PICTURE_PX); // longest side 3840 px unless asked otherwise
    const draw = (format: 'png' | 'jpeg', quality?: number) => (g.layered
      ? drawOnThread({ op: 'layers', bgKey: g.bgKey, bgSvg: g.bg(), fgSvg: g.fg(), width, font: FONT_OPTS, format, quality })
      : drawOnThread({ op: 'svg', svg: g.all(), width, font: FONT_OPTS, format, quality })).then((r) => r.buf);
    if (o.jpeg) return draw('jpeg', 85); // for showing on a phone: small and quick to send
    const png = await draw('png');
    if (png.length <= 4_800_000) return png; // pictures up to 5 MB
    return draw('jpeg', 88); // a large photo background: a high-quality JPEG instead (rare)
  }
  labelLayers = async (kind, p, longest) => {
    const s = settings();
    const data = kind === 'entry' ? entryData(p, p.tshirtIssuedAt ?? new Date().toISOString(), s) : exitData(p, p.certificateIssuedAt ?? new Date().toISOString(), s);
    const g = await drawing(kind, data);
    const width = widthFor(g.l, longest);
    const top = await drawOnThread({ op: 'overlay', fgSvg: g.fg(), width, font: FONT_OPTS });
    return { layered: g.layered, bgKey: g.bgKey, width: top.w, height: top.h, top: top.buf, box: top.box!, background: () => drawOnThread({ op: 'svg', svg: g.bg(), width, font: FONT_OPTS, format: 'jpeg', quality: 85 }).then((r) => r.buf) };
  };
  hasUploadedDesign = (kind) => {
    if (kind === 'exit' && certificate()) return true;
    const img = kind === 'exit' ? template().exitImage : template().image;
    return !!img && (Boolean(img.url) || fs.existsSync(path.join(TEMPLATE_DIR, img.file)));
  };
  /** The design for one label: bib image for entry, certificate image for exit.
   *  Hosted (Blob) designs are fetched server-side and embedded as data URLs — resvg cannot
   *  fetch private blob URLs itself (that was the blank-certificate bug). */
  async function design(t = template(), kind: TemplateKind = 'entry', cert = kind === 'exit' && t.enabled && t.useForExit ? t.certificate : undefined): Promise<Design> {
    if (cert) return { template: t, certificate: await readyCertificate(cert, TEMPLATE_DIR) };
    const img = kind === 'exit' ? t.exitImage : t.image;
    const fit = kind === 'exit' ? t.exitFit ?? t.fit : t.fit;
    if (!img) return { template: t, fit };
    if (img.url) {
      const cacheKey = `url:${img.url}`;
      if (!imageCache.has(cacheKey)) {
        try {
          const signed = await presignedGetUrl(img.url);
          const target = signed ?? img.url;
          const res = await fetch(target);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          if (imageCache.size > 4) imageCache.clear();
          imageCache.set(cacheKey, `data:${img.mime};base64,${buf.toString('base64')}`);
        } catch (e) {
          console.warn('[print] design fetch failed, printing without background:', (e as Error).message);
          return { template: t, fit };
        }
      }
      return { template: t, imageHref: imageCache.get(cacheKey), fit };
    }
    if (!imageCache.has(img.file)) {
      try {
        if (imageCache.size > 4) imageCache.clear();
        imageCache.set(img.file, `data:${img.mime};base64,${fs.readFileSync(path.join(TEMPLATE_DIR, img.file)).toString('base64')}`);
      } catch {
        return { template: t, fit }; // file missing (or read-only serverless fs): print without the background
      }
    }
    return { template: t, imageHref: imageCache.get(img.file), fit };
  }
  /** Paper for a label: exit labels (certificates) can have their own. */
  const layoutFor = (kind: TemplateKind, s = settings()) => (kind === 'exit' && s.exitLayout ? s.exitLayout : s.layout);

  // Printing starts stopped every time RunPass starts: nothing goes to a printer until an admin presses Start printing.
  if (process.env.PRINT_START_STOPPED !== '0' && !data.print?.settings?.paused) {
    data.print = { ...data.print, settings: { ...settings(), paused: true } };
    db.write();
  }

  // ---------- printers (any number) ----------
  const newPrinterId = () => `PR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  if (data.print?.printer) {
    // one-printer setup from before → first entry of the list
    const old = data.print.printer;
    data.print.printers = [{ id: newPrinterId(), role: 'both', transport: old.transport, address: old.address, name: old.name, enabled: old.enabled }, ...(data.print.printers ?? [])];
    delete data.print.printer;
    db.write();
  }
  const printers = (): PrinterConfig[] => data.print?.printers ?? [];
  const findPrinter = (id: string) => printers().find((p) => p.id === id);
  /** True when every label this printer takes is printed as an office sheet (Printer type → Office printer). */
  const officeOnly = (p: PrinterConfig, s = settings()) =>
    (p.role === 'exit' ? [layoutFor('exit', s)] : p.role === 'entry' ? [layoutFor('entry', s)] : [layoutFor('entry', s), layoutFor('exit', s)]).every((l) => l.commandSet === 'driver');
  const takes = (p: PrinterConfig, j: PrintJob) =>
    j.targetPrinterId ? j.targetPrinterId === p.id : j.event === 'TEST' || p.role === 'both' || (p.role === 'entry' ? j.event === 'ENTRY' : j.event === 'EXIT');

  function log(level: PrintLogEntry['level'], msg: string, jobId?: string) {
    data.printLog!.unshift({ at: new Date().toISOString(), level, msg, ...(jobId ? { jobId } : {}) });
    if (data.printLog!.length > 1000) data.printLog!.length = 1000;
    (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`[print] ${msg}`);
  }

  // ---------- agents (memory; each agent reports every few seconds) ----------
  type AgentSeen = { id: string; host: string; version: string; lastSeenAt: number; printers: Record<string, { state: PrinterState; error?: string }>; devices?: AgentDevices };
  const agents = new Map<string, AgentSeen>();
  const fresh = () => [...agents.values()].filter((a) => Date.now() - a.lastSeenAt < AGENT_STALE_MS);
  const RANK: Record<string, number> = { online: 4, standby: 3, error: 2, offline: 1 };

  function printerInfo(p: PrinterConfig): PrinterInfo {
    const jobs = data.printJobs!;
    const base = {
      ...p,
      printed: jobs.filter((j) => j.printerId === p.id && j.status === 'PRINTED').length,
      printing: jobs.find((j) => j.printerId === p.id && j.status === 'PRINTING')?.data.name,
    };
    if (!p.enabled) return { ...base, state: 'disconnected' };
    const live = fresh();
    if (!live.length) return { ...base, state: 'no-agent', error: 'The print agent is not running on the printer computer.' };
    // The best report wins: a USB printer is "online" on the one computer it is plugged into.
    const best = live
      .map((a) => ({ a, r: a.printers[p.id] }))
      .filter((x) => x.r)
      .sort((x, y) => (RANK[y.r.state] ?? 0) - (RANK[x.r.state] ?? 0))[0];
    if (!best) return { ...base, state: 'offline', error: 'Connecting…' };
    return { ...base, state: best.r.state, error: best.r.state === 'online' ? undefined : best.r.error, agentHost: best.a.host };
  }

  function status(): PrinterStatus {
    const list = printers().map(printerInfo);
    const live = fresh();
    const seen = [...agents.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    const asInfo = (a: AgentSeen) => ({ host: a.host, version: a.version, lastSeenAt: new Date(a.lastSeenAt).toISOString(), online: Date.now() - a.lastSeenAt < AGENT_STALE_MS });
    // devices from every agent (one list)
    const devices: AgentDevices = { serial: [], cups: [] };
    for (const a of live) {
      for (const d of a.devices?.serial ?? []) if (!devices.serial.some((x) => x.path === d.path)) devices.serial.push(d);
      for (const c of a.devices?.cups ?? []) if (!devices.cups.some((x) => x.name === c.name)) devices.cups.push(c);
    }
    const s = settings();
    const connected = list.filter((p) => p.enabled);
    const uncovered = (['ENTRY', 'EXIT'] as const).filter((ev) =>
      s.auto && (ev === 'ENTRY' ? s.entry : s.exit) && list.length > 0 && !connected.some((p) => p.role === 'both' || p.role === (ev === 'ENTRY' ? 'entry' : 'exit')));
    let state: PrinterState = 'not-set-up';
    let error: string | undefined;
    if (list.length) {
      if (list.some((p) => p.state === 'online')) state = 'online';
      else if (list.some((p) => p.state === 'standby')) state = 'standby';
      else if (!connected.length) state = 'disconnected';
      else if (!live.length) { state = 'no-agent'; error = 'The print agent is not running on the printer computer.'; }
      else { state = connected.some((p) => p.state === 'error') ? 'error' : 'offline'; error = connected.find((p) => p.error)?.error; }
    }
    return { printers: list, state, error, uncovered, agent: seen[0] ? asInfo(seen[0]) : undefined, agents: seen.map(asInfo), devices: live.length ? devices : undefined };
  }

  function stats(): PrintStats {
    const jobs = data.printJobs!;
    const last = jobs.filter((j) => j.status === 'PRINTED' && j.printedAt).sort((a, b) => b.printedAt!.localeCompare(a.printedAt!))[0];
    return {
      entries: data.participants.filter((p) => p.tshirtIssuedAt).length,
      exits: data.participants.filter((p) => p.certificateIssuedAt).length,
      jobs: jobs.length,
      printed: jobs.filter((j) => j.status === 'PRINTED').length,
      failed: jobs.filter((j) => j.status === 'FAILED').length,
      pending: jobs.filter((j) => j.status === 'PENDING').length,
      held: jobs.filter((j) => j.status === 'HELD').length,
      printing: jobs.filter((j) => j.status === 'PRINTING').length,
      lastPrinted: last ? { name: last.data.name || last.template, event: last.event, at: last.printedAt! } : undefined,
    };
  }

  // ---------- jobs ----------
  const shortReg = (p: Participant) => p.id.replace(/-/g, '').slice(0, 8).toUpperCase();

  let jobTxSet: Set<string> | null = null;
  const jobTx = () => (jobTxSet ??= new Set(data.printJobs!.map((j) => j.transactionId)));
  /**
   * Each runner's jobs per label (bib / certificate) – so "already queued / printed?" is one look-up, not a search
   * through every job (with 100 000 runners that search made each check-in slower than the last).
   * Rebuilt by itself if the queue is replaced or shortened (jobs removed).
   */
  let runnerJobs: { arr: PrintJob[]; len: number; map: Map<string, PrintJob[]> } | null = null;
  const jobKey = (participantId: string, template: string) => `${participantId}|${template}`;
  const jobsOf = (participantId: string, template: string): PrintJob[] => {
    const arr = data.printJobs!;
    if (!runnerJobs || runnerJobs.arr !== arr || runnerJobs.len !== arr.length) {
      const map = new Map<string, PrintJob[]>();
      for (const j of arr) if (j.participantId) { const k = jobKey(j.participantId, j.template); const l = map.get(k); if (l) l.push(j); else map.set(k, [j]); }
      runnerJobs = { arr, len: arr.length, map };
    }
    return runnerJobs.map.get(jobKey(participantId, template)) ?? [];
  };
  function newJob(j: Pick<PrintJob, 'transactionId' | 'participantId' | 'registrationId' | 'event' | 'template' | 'data' | 'createdBy'> & { reprintOf?: string; targetPrinterId?: string; status?: PrintJob['status'] }): PrintJob {
    const job: PrintJob = { id: `PJ-${crypto.randomUUID()}`, createdAt: new Date().toISOString(), printerId: '', status: 'PENDING', attempts: 0, ...j };
    const fresh = runnerJobs && runnerJobs.arr === data.printJobs && runnerJobs.len === data.printJobs!.length;
    data.printJobs!.push(job);
    jobTx().add(job.transactionId);
    if (fresh && job.participantId) { // keep the look-up current (instead of rebuilding it)
      const k = jobKey(job.participantId, job.template);
      const l = runnerJobs!.map.get(k);
      if (l) l.push(job); else runnerJobs!.map.set(k, [job]);
      runnerJobs!.len++;
    }
    log('info', `Job created: ${job.event} ${job.template} for ${job.data.name || '(test)'}`, job.id);
    return job;
  }

  /** One bib and one certificate per runner: true when another job for the same runner and label is printed or printing. */
  const alreadyPrinted = (job: PrintJob) =>
    !job.reprintOf && job.event !== 'TEST' && !!job.participantId &&
    jobsOf(job.participantId, job.template).some((o) => o !== job && (o.status === 'PRINTED' || o.status === 'PRINTING'));
  /** A label for this runner is already in the queue (waiting, printing or printed). */
  const queued = (participantId: string, template: TemplateKind) =>
    jobsOf(participantId, template).some((o) => !o.reprintOf && o.status !== 'FAILED');

  // Successful scans only (hook runs before the scan's own write → saved together).
  onScan.push((tx, p) => {
    const s = settings();
    if (tx.type !== 'ENTRY' && tx.type !== 'EXIT') return; // added scan points print nothing
    if (!s.auto || !(tx.type === 'ENTRY' ? s.entry : s.exit)) return;
    if (jobTx().has(tx.id)) return; // one job per transaction, ever (a Set: instant even with 100 000 jobs)
    if (queued(p.id, tx.type === 'ENTRY' ? 'entry' : 'exit')) return; // no duplicate bib / certificate (e.g. scanned again after Undo)
    newJob({
      transactionId: tx.id,
      participantId: p.id,
      registrationId: p.id,
      event: tx.type,
      template: tx.type === 'ENTRY' ? 'entry' : 'exit',
      data: tx.type === 'ENTRY' ? entryData(p, tx.at, s) : exitData(p, tx.at, s, !!template().certificate),
      createdBy: tx.by,
      ...(s.askFirst ? { status: 'HELD' as const } : {}), // "Ask before printing": waits for Print in the queue
    });
  });

  /** PRINTING jobs whose agent never confirmed → FAILED (not retried automatically: it may have printed). */
  function expireLeases() {
    const now = Date.now();
    let changed = false;
    for (const j of data.printJobs!) {
      if (j.status === 'PRINTING' && j.claimedAt && now - Date.parse(j.claimedAt) > LEASE_MS) {
        j.status = 'FAILED';
        j.error = 'No confirmation from the print agent. Check the printer: press Retry only if nothing printed.';
        log('error', `Not confirmed in time: ${j.data.name || j.template}`, j.id);
        changed = true;
      }
    }
    return changed;
  }
  setInterval(() => { if (expireLeases()) db.write(); }, 5000).unref();

  // ---------- print agent API (Bearer key) ----------
  const agentApi = express.Router();
  agentApi.use(rateLimit({ windowMs: 60_000, limit: 2000, keyGenerator: (req) => ipKeyGenerator(String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim() || req.ip || req.socket.remoteAddress || 'unknown'), standardHeaders: 'draft-8', legacyHeaders: false }));
  agentApi.use((req, res, next) => {
    const got = Buffer.from(String(req.get('authorization') ?? '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(key);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(401).json({ error: 'Bad print agent key' });
    next();
  });

  agentApi.post('/heartbeat', h(async (req, res) => {
    const b = req.body ?? {};
    const id = String(b.agentId ?? b.host ?? 'agent').slice(0, 80);
    const prev = agents.get(id);
    const reports: AgentSeen['printers'] = {};
    if (b.printers && typeof b.printers === 'object') {
      for (const [pid, r] of Object.entries(b.printers as Record<string, { state?: string; error?: string }>)) {
        if (!findPrinter(pid)) continue;
        const state = (['online', 'standby', 'offline', 'error'] as PrinterState[]).includes(r?.state as PrinterState) ? (r.state as PrinterState) : 'offline';
        reports[pid] = { state, error: r?.error ? String(r.error).slice(0, 300) : undefined };
      }
    }
    const seen: AgentSeen = {
      id,
      host: String(b.host ?? '').slice(0, 80),
      version: String(b.version ?? '').slice(0, 20),
      lastSeenAt: Date.now(),
      printers: reports,
      devices: sanitizeDevices(b.devices),
    };
    agents.set(id, seen);
    if (agents.size > 20) agents.delete([...agents.values()].sort((a, c) => a.lastSeenAt - c.lastSeenAt)[0].id);
    if (!prev || Date.now() - prev.lastSeenAt > AGENT_STALE_MS) log('info', `Print agent connected (${seen.host})`);
    let changed = false;
    for (const [pid, r] of Object.entries(reports)) {
      const before = prev?.printers[pid];
      if (before && before.state !== r.state) {
        log(r.state === 'online' ? 'info' : 'warn', `${findPrinter(pid)?.name ?? pid}: ${r.state}${r.error ? ` – ${r.error}` : ''}`);
        changed = true;
      }
    }
    if (changed) await db.write();
    // office: every label this printer takes goes on office paper (A4 …) – the agent must never send it thermal bytes
    // active: printing is started AND this printer has a bib / certificate waiting (a Test page goes out even when stopped). Otherwise the agent leaves the
    // printer completely alone (no status checks, no connections) until a label arrives or Start printing is pressed.
    const paused = !!settings().paused;
    res.json({ printers: printers().map((p) => ({ ...p, office: officeOnly(p), active: p.enabled && data.printJobs!.some((j) => j.status === 'PENDING' && takes(p, j) && (!paused || j.event === 'TEST')) })) });
  }));

  agentApi.post('/claim', h(async (req, res) => {
    expireLeases();
    const p = findPrinter(String(req.body?.printerId ?? ''));
    if (!p?.enabled) return res.status(204).end();
    const paused = !!settings().paused; // Stop printing: only Test pages (pressed by an admin) still go out
    const now = Date.now();
    // Oldest first, among the jobs this printer takes (its role, or test prints sent to it).
    let job: PrintJob | undefined;
    for (;;) {
      job = data.printJobs!.find((j) => j.status === 'PENDING' && (!paused || j.event === 'TEST') && (!j.notBefore || Date.parse(j.notBefore) <= now) && takes(p, j));
      if (!job || !alreadyPrinted(job)) break;
      // the same runner's bib (or certificate) is already printed / printing – never a second copy by itself
      job.status = 'FAILED';
      job.error = 'Duplicate – already printed for this runner (use Reprint for another copy)';
      log('warn', `Skipped duplicate ${job.template === 'entry' ? 'bib' : 'certificate'} for ${job.data.name}`, job.id);
    }
    if (!job) return res.status(204).end();
    const s = { layout: layoutFor(job.template) };
    let raster;
    let image: Buffer | undefined;
    try {
      const d = await design(template(), job.template);
      if (d.certificate && !job.data.values) { // queued before the certificate was made
        const who = data.participants.find((x) => x.id === job!.participantId);
        job.data = { ...job.data, values: who ? certValues(db, who) : { ...sampleValues(db, settings().numbering.from), name: job.data.name } };
      }
      if (s.layout.commandSet === 'driver') {
        // Office printers: the whole page in full colour at the printer's resolution
        image = colorPng(job.template, job.data, { ...s.layout, printableWidthMm: s.layout.paperWidthMm }, { offset: true, design: d });
      } else {
        raster = rasterize(job.template, job.data, s.layout, { offset: true, design: d });
      }
    } catch (e) {
      job.status = 'FAILED';
      job.error = `Could not build the label: ${(e as Error).message}`;
      log('error', job.error, job.id);
      await db.write();
      return res.status(204).end();
    }
    // Claimed synchronously → two printers (or agents) can never get the same job.
    job.status = 'PRINTING';
    job.leaseId = crypto.randomUUID();
    job.claimedAt = new Date().toISOString();
    job.attempts += 1;
    job.printerId = p.id;
    delete job.notBefore;
    log('info', `Printing (attempt ${job.attempts}) on ${p.name}: ${job.data.name || job.template}`, job.id);
    await db.write();
    res.json({
      job: { id: job.id, leaseId: job.leaseId, event: job.event, template: job.template, attempt: job.attempts },
      ...(raster ? { raster: { widthDots: raster.widthDots, heightDots: raster.heightDots, bits: raster.bits.toString('base64') } } : {}),
      ...(image ? { image: image.toString('base64') } : {}),
      paper: {
        dpi: s.layout.dpi, darkness: s.layout.darkness, feedMm: s.layout.feedMm, cut: s.layout.cut, commandSet: s.layout.commandSet,
        widthMm: s.layout.paperWidthMm, heightMm: s.layout.paperHeightMm,
        officePaper: settings().officePaper ?? 'tray', // office printers: the sheet in the tray (label at actual size on it) or exactly the label's size
      },
      printer: p,
    });
  }));

  agentApi.post('/jobs/:id/result', h(async (req, res) => {
    const job = data.printJobs!.find((j) => j.id === req.params.id);
    if (!job) return res.status(404).json({ error: 'Unknown job' });
    const { leaseId, ok, sent, error } = req.body ?? {};
    if (!leaseId || leaseId !== job.leaseId) return res.status(409).json({ error: 'Stale lease – this attempt was replaced' });
    if (job.status === 'PRINTED') return res.json({ status: job.status }); // repeated confirmation: nothing to do
    if (ok === true) {
      if (job.status !== 'PRINTING' && job.status !== 'FAILED') return res.status(409).json({ error: `Job is ${job.status}` });
      // FAILED + same lease = a late confirmation after a timeout: it did print.
      job.status = 'PRINTED';
      job.printedAt = new Date().toISOString();
      delete job.error;
      log('info', `Printed: ${job.data.name || job.template}`, job.id);
    } else {
      if (job.status !== 'PRINTING') return res.status(409).json({ error: `Job is ${job.status}` });
      const msg = String(error ?? 'Printer error').slice(0, 300);
      if (sent === false && job.attempts < MAX_AUTO_ATTEMPTS) {
        // Nothing reached the printer → safe to try again automatically.
        job.status = 'PENDING';
        job.notBefore = new Date(Date.now() + 2000 * job.attempts).toISOString();
        job.error = msg;
        log('warn', `Will retry (nothing was printed): ${msg}`, job.id);
      } else {
        job.status = 'FAILED';
        job.error = msg;
        log('error', `Failed: ${msg}`, job.id);
      }
    }
    await db.write();
    res.json({ status: job.status });
  }));
  app.use('/api/agent', agentApi);

  // ---------- admin ----------
  const overview = (): PrintOverview => {
    expireLeases();
    return {
      rev: (db as { docVersion?: number }).docVersion ?? db.rev,
      numbering: numberingStats(),
      template: { ...template(), certificate: undefined },
      hasCertificate: !!data.print?.template?.certificate,
      settings: settings(),
      status: status(),
      stats: stats(),
      jobs: [...data.printJobs!].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200),
      log: data.printLog!.slice(0, 100),
      agentKeyHint: key.slice(-4),
    };
  };
  admin.get('/print', (_req, res) => res.json(overview()));

  admin.put('/print/settings', h(async (req, res) => {
    const b = req.body ?? {};
    const next = settings();
    for (const k of ['auto', 'askFirst', 'paused', 'entry', 'exit', 'includeRegistrationId'] as const) if (b[k] !== undefined) next[k] = !!b[k];
    if (b.officePaper === 'tray' || b.officePaper === 'exact') next.officePaper = b.officePaper;
    const was = settings();
    if (b.paused !== undefined && !!b.paused !== !!was.paused) log(b.paused ? 'warn' : 'info', `Printing ${b.paused ? 'stopped' : 'started'} by ${req.user!.username}`);
    if (b.askFirst !== undefined && !!b.askFirst !== !!was.askFirst) log('info', `Ask before printing ${b.askFirst ? 'on' : 'off'} (${req.user!.username})`);
    if (b.numbering !== undefined) {
      const r = parseNumbering(b.numbering, next.numbering);
      if ('error' in r) return res.status(400).json({ error: r.error });
      next.numbering = r.numbering;
    }
    if (b.exitLayout !== undefined) {
      if (b.exitLayout === null) next.exitLayout = null; // exit label back to the same paper as entry
      else {
        const r = parseLayout(b.exitLayout, next.exitLayout ?? next.layout);
        if ('error' in r) return res.status(400).json({ error: `Certificate paper – ${r.error}` });
        next.exitLayout = r.layout;
      }
    }
    if (b.layout !== undefined) {
      const r = parseLayout(b.layout, next.layout);
      if ('error' in r) return res.status(400).json({ error: r.error });
      next.layout = r.layout;
    }
    data.print = { ...data.print, settings: next };
    log('info', `Settings saved by ${req.user!.username}`);
    assignNumbers();
    await db.write();
    res.json(overview());
  }));

  admin.get('/print/preview', h(async (req, res) => {
    const kind = String(req.query.template ?? 'entry') as TemplateKind;
    if (!['entry', 'exit', 'calibration'].includes(kind)) return res.status(400).json({ error: 'template: entry, exit or calibration' });
    let layout = layoutFor(kind);
    if (req.query.layout) {
      let raw: unknown;
      try {
        raw = JSON.parse(String(req.query.layout));
      } catch {
        return res.status(400).json({ error: 'Bad layout' });
      }
      const r = parseLayout(raw, layout);
      if ('error' in r) return res.status(400).json({ error: r.error });
      layout = r.layout;
    }
    const withReg = req.query.reg !== undefined ? req.query.reg === '1' : settings().includeRegistrationId;
    let tpl = template();
    if (req.query.tpl) { // the template as it is being edited (not saved yet)
      let raw: unknown;
      try {
        raw = JSON.parse(String(req.query.tpl));
      } catch {
        return res.status(400).json({ error: 'Bad template' });
      }
      const r = parseTemplate(raw, tpl);
      if ('error' in r) return res.status(400).json({ error: r.error });
      tpl = r.template;
    }
    const sample = sampleData(kind, withReg);
    if (layout.commandSet === 'driver') layout = { ...layout, printableWidthMm: layout.paperWidthMm };
    if (req.query.boxes === '1') return res.set('cache-control', 'no-store').json({ boxes: kind === 'calibration' ? [] : elementBoxes(kind, sample, layout, await design(tpl, kind)) });
    res.type('png').set('cache-control', 'no-store').send(previewPng(kind, sample, layout, await design(tpl, kind), req.query.shift === '1'));
  }));

  // Start the numbers again from "from", in check-in order (labels already printed will no longer match).
  admin.post('/print/numbering/renumber', h(async (req, res) => {
    const n = settings().numbering;
    if (!n.enabled) return res.status(400).json({ error: 'Switch print numbers on first' });
    for (const p of data.participants) delete p.printNumber;
    resetIndex();
    data.print = { ...data.print, nextNumber: n.from };
    const given = assignNumbers();
    log('warn', `Print numbers restarted from ${n.from} by ${req.user!.username} (${given} given)`);
    await db.write();
    res.json(overview());
  }));

  // ---------- one-click setup: BIB at check-in, CERTIFICATE at check-out ----------
  admin.post('/print/quick-setup', h(async (req, res) => {
    const s = settings();
    const preset = (v: unknown) => (typeof v === 'string' && PAPER_PRESETS.some((p) => p.id === v) ? v : null);
    const bibPaper = preset(req.body?.bibPaper);
    const certPaper = preset(req.body?.certificatePaper);
    let layout = bibPaper ? applyPreset(s.layout, bibPaper) : s.layout;
    if (layout.paperWidthMm < layout.paperHeightMm) { // bibs are worn landscape
      layout = { ...layout, paperWidthMm: layout.paperHeightMm, paperHeightMm: layout.paperWidthMm, printableWidthMm: layout.commandSet === 'driver' ? layout.paperHeightMm : Math.min(layout.printableWidthMm, layout.paperHeightMm) };
    }
    let exitLayout = certPaper ? applyPreset(s.exitLayout ?? layout, certPaper) : s.exitLayout ?? { ...layout };
    if (exitLayout.paperWidthMm < exitLayout.paperHeightMm) { // certificates are landscape
      exitLayout = { ...exitLayout, paperWidthMm: exitLayout.paperHeightMm, paperHeightMm: exitLayout.paperWidthMm, printableWidthMm: exitLayout.commandSet === 'driver' ? exitLayout.paperHeightMm : exitLayout.printableWidthMm };
    }
    const t = template();
    data.print = {
      ...data.print,
      settings: { ...s, auto: true, entry: true, exit: true, layout, exitLayout, numbering: { ...s.numbering, enabled: true, entryCode: 'number', exitShows: 'name' } },
      template: {
        ...t, enabled: true, useForEntry: true, useForExit: true,
        elements: bibElements(layout.paperWidthMm, layout.paperHeightMm),
        exitElements: certificateElements(exitLayout.paperWidthMm, exitLayout.paperHeightMm),
      },
    };
    assignNumbers();
    log('info', `Bib & certificate set up by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));

  // ---------- template routes ----------
  admin.put('/print/template', h(async (req, res) => {
    const r = parseTemplate(req.body, template());
    if ('error' in r) return res.status(400).json({ error: r.error });
    data.print = { ...data.print, template: r.template };
    log('info', `Label template saved by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));
  // One image per label at a time (bib design for entry, certificate design for exit); uploading replaces it.
  // PNG or JPEG, up to 30 MB (4K / 8K artwork).  ?for=exit → the certificate.
  /** The certificate may have been started from this picture: then it stays. */
  const onCertificate = (i: TemplateImage) => picturesOf(data.print?.template?.certificate).some((x) => x.file === i.file);
  const imgKey = (req: Request) => (req.query.for === 'exit' ? 'exitImage' : 'image') as 'image' | 'exitImage';
  /** Redirect browsers to a short-lived signed URL for private blobs; public blobs redirect directly. */
  const redirectHostedImage = async (req: Request, res: Response, url: string) => {
    const isPrivate = /\.private\.blob\.vercel-storage\.com/.test(url) || Boolean(pathnameOfBlobUrl(url));
    if (isPrivate && blobEnabled()) {
      const signed = await presignedGetUrl(url);
      if (signed) return res.redirect(302, signed);
      // Fallback: stream through the function (authenticated route).
      try {
        const { get } = await import('@vercel/blob');
        const got = await get(url, { access: 'private', ifNoneMatch: req.headers['if-none-match'] as string | undefined });
        if (!got) return res.status(404).json({ error: 'Not found' });
        if (got.statusCode === 304) return res.status(304).set({ etag: got.blob.etag, 'cache-control': 'private, no-cache' }).end();
        res.set({ 'content-type': got.blob.contentType, 'cache-control': 'private, no-cache', etag: got.blob.etag, 'x-content-type-options': 'nosniff' });
        const { Readable } = await import('node:stream');
        return Readable.fromWeb(got.stream as never).pipe(res);
      } catch (e) {
        return res.status(502).json({ error: 'Image unavailable', detail: (e as Error).message });
      }
    }
    return res.redirect(302, url);
  };
  admin.post('/print/template/image', express.raw({ type: ['image/png', 'image/jpeg'], limit: TEMPLATE_MAX_BYTES + 1024 }), h(async (req, res) => {
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'Upload a PNG or JPEG image' });
    const info = imageInfo(buf);
    if (!info) return res.status(400).json({ error: 'That file is not a PNG or JPEG image' });
    if (info.width > TEMPLATE_MAX_PX || info.height > TEMPLATE_MAX_PX) return res.status(400).json({ error: `Image too large (${info.width} × ${info.height} px) – up to ${TEMPLATE_MAX_PX} px a side` });
    const name = decodeURIComponent(String(req.get('x-file-name') ?? 'template')).replace(/[^\w .()-]/g, '').slice(0, 100) || 'template';
    const k = imgKey(req);
    const t = template();
    const old = t[k];
    const other = t[k === 'image' ? 'exitImage' : 'image'];
    let image: TemplateImage;
    if (blobEnabled()) {
      const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
      const pathname = `print-templates/${k === 'exitImage' ? 'exit' : 'entry'}/${hash}.${info.mime === 'image/png' ? 'png' : 'jpg'}`;
      const blob = await blobPut(pathname, buf, { access: 'private', contentType: info.mime, addRandomSuffix: false, cacheControlMaxAge: 3600 });
      image = { file: pathname, url: blob.url, mime: info.mime, name, widthPx: info.width, heightPx: info.height, bytes: buf.length, uploadedAt: new Date().toISOString() };
      if (old?.url && old.url !== blob.url && other?.url !== old.url && !onCertificate(old)) void deleteStoredImage(old.url);
    } else {
      fs.mkdirSync(TEMPLATE_DIR, { recursive: true });
      const file = `tpl-${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}.${info.mime === 'image/png' ? 'png' : 'jpg'}`;
      fs.writeFileSync(path.join(TEMPLATE_DIR, file), buf);
      if (old && old.file !== file && other?.file !== old.file && !onCertificate(old)) fs.rmSync(path.join(TEMPLATE_DIR, old.file), { force: true });
      image = { file, mime: info.mime, name, widthPx: info.width, heightPx: info.height, bytes: buf.length, uploadedAt: new Date().toISOString() };
    }
    data.print = { ...data.print, template: { ...t, [k]: image, enabled: true, ...(k === 'exitImage' ? { useForExit: true } : { useForEntry: true }) } };
    log('info', `${k === 'exitImage' ? 'Certificate' : 'Bib'} design uploaded: ${name} (${info.width} × ${info.height} px) by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));
  admin.get('/print/template/image', (req, res) => {
    const img = template()[imgKey(req)];
    if (!img) return res.status(404).json({ error: 'No image' });
    if (img.url) return void redirectHostedImage(req, res, img.url);
    res.type(img.mime).set('cache-control', 'no-store').sendFile(path.join(TEMPLATE_DIR, img.file));
  });
  admin.delete('/print/template/image', h(async (req, res) => {
    const k = imgKey(req);
    const t = template();
    const img = t[k];
    const other = t[k === 'image' ? 'exitImage' : 'image'];
    // Skip unlinking only when the OTHER design literally shares this image (same hosted URL or same file).
    const shared = Boolean(other && ((other.url && other.url === img?.url) || (other.file && other.file === img?.file)));
    if (img && !shared && !onCertificate(img)) {
      if (img.url) void deleteStoredImage(img.url);
      else fs.rmSync(path.join(TEMPLATE_DIR, img.file), { force: true });
    }
    data.print = { ...data.print, template: { ...t, [k]: undefined } };
    log('info', `${k === 'exitImage' ? 'Certificate' : 'Bib'} design removed by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));

  mountCertificate(admin, db, {
    dir: TEMPLATE_DIR, imageInfo, template, paper: () => layoutFor('exit'), bibFrom: () => settings().numbering.from, log: (m) => log('info', m),
    draw: async (d, values, as) => {
      const l = certificatePaper(d), svg = templateSvg('exit', { name: values.name, values }, l, { design: { template: template(), certificate: await readyCertificate(d, TEMPLATE_DIR) } });
      const { buf } = await drawOnThread({ op: 'svg', svg, width: widthFor(l, as === 'pdf' ? PICTURE_PX : 1600), font: FONT_OPTS, format: as === 'pdf' ? 'jpeg' : 'png', quality: 90 });
      return as === 'pdf' ? pdfFromPng(buf, 'Sample certificate') : buf;
    },
  });

  const parseRole = (v: unknown): PrinterRole | null => (v === undefined ? 'both' : ['both', 'entry', 'exit'].includes(String(v)) ? (v as PrinterRole) : null);
  const sameDevice = (a: Pick<PrinterConfig, 'transport' | 'address'>, b: Pick<PrinterConfig, 'transport' | 'address'>) =>
    a.transport === b.transport && a.address.toLowerCase() === b.address.toLowerCase();

  // Add a printer (any number of them)
  admin.post('/print/printers', h(async (req, res) => {
    const r = parsePrinter(req.body);
    if ('error' in r) return res.status(400).json({ error: r.error });
    const role = parseRole(req.body?.role);
    if (!role) return res.status(400).json({ error: 'role: both, entry or exit' });
    if (printers().some((x) => sameDevice(x, r.printer))) return res.status(409).json({ error: 'That printer is already in the list' });
    if (printers().length >= 50) return res.status(400).json({ error: 'Up to 50 printers' });
    const p: PrinterConfig = { id: newPrinterId(), ...r.printer, role, enabled: true, reconnectAt: new Date().toISOString() };
    data.print = { ...data.print, printers: [...printers(), p] };
    log('info', `Printer added: ${p.name} (${p.transport} ${p.address}, ${p.role}) by ${req.user!.username}`);
    await db.write();
    res.status(201).json(overview());
  }));
  // Change a printer: connection, name or which labels it takes
  admin.put('/print/printers/:id', h(async (req, res) => {
    const p = findPrinter(String(req.params.id));
    if (!p) return res.status(404).json({ error: 'Unknown printer' });
    const r = parsePrinter({ transport: p.transport, address: p.address, name: p.name, ...req.body });
    if ('error' in r) return res.status(400).json({ error: r.error });
    const role = req.body?.role === undefined ? p.role : parseRole(req.body.role);
    if (!role) return res.status(400).json({ error: 'role: both, entry or exit' });
    if (printers().some((x) => x.id !== p.id && sameDevice(x, r.printer))) return res.status(409).json({ error: 'That printer is already in the list' });
    const moved = !sameDevice(p, r.printer);
    Object.assign(p, r.printer, { role }, moved ? { reconnectAt: new Date().toISOString(), enabled: true } : {});
    log('info', `Printer ${p.name} updated by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));
  admin.post('/print/printers/:id/:action', h(async (req, res) => {
    const p = findPrinter(String(req.params.id));
    if (!p) return res.status(404).json({ error: 'Unknown printer' });
    const action = String(req.params.action);
    if (action === 'disconnect') p.enabled = false;
    else if (action === 'reconnect') {
      p.enabled = true;
      p.reconnectAt = new Date().toISOString();
    } else return res.status(404).json({ error: 'Unknown action' });
    log('info', `${p.name} ${action}ed by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));
  admin.delete('/print/printers/:id', h(async (req, res) => {
    const p = findPrinter(String(req.params.id));
    if (!p) return res.status(404).json({ error: 'Unknown printer' });
    data.print = { ...data.print, printers: printers().filter((x) => x.id !== p.id) };
    // Test prints waiting for this printer only: cancel them; everything else stays for the other printers.
    for (const j of data.printJobs!) {
      if (j.status === 'PENDING' && j.targetPrinterId === p.id) { j.status = 'FAILED'; j.error = 'Cancelled – printer removed'; }
    }
    log('info', `Printer removed: ${p.name} by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));

  // Test / calibration print (works even when automatic printing is off)
  admin.post('/print/test', h(async (req, res) => {
    const template = String(req.body?.template ?? 'calibration') as TemplateKind;
    if (!['entry', 'exit', 'calibration'].includes(template)) return res.status(400).json({ error: 'template: entry, exit or calibration' });
    if (!printers().length) return res.status(400).json({ error: 'Add a printer first' });
    // A test goes to the printer it was asked for (or the first connected one).
    const target = req.body?.printerId ? findPrinter(String(req.body.printerId)) : printers().find((p) => p.enabled) ?? printers()[0];
    if (!target) return res.status(404).json({ error: 'Unknown printer' });
    newJob({
      targetPrinterId: target.id,
      transactionId: `TEST:${crypto.randomUUID()}`,
      participantId: '',
      registrationId: '',
      event: 'TEST',
      template,
      data: sampleData(template, settings().includeRegistrationId),
      createdBy: req.user!.username,
    });
    await db.write();
    res.json(overview());
  }));

  // Remove jobs from the queue – one or many. Not while printing (the agent is sending it right now).
  // The scan itself (entry / exit record) stays; only the print job goes.
  admin.post('/print/jobs/remove', express.json({ limit: '1mb' }), h(async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 10_000 || !ids.every((x) => typeof x === 'string')) return res.status(400).json({ error: 'Choose at least one job' });
    const set = new Set(ids as string[]);
    const busy = data.printJobs!.filter((j) => set.has(j.id) && j.status === 'PRINTING').length;
    const before = data.printJobs!.length;
    data.printJobs = data.printJobs!.filter((j) => !set.has(j.id) || j.status === 'PRINTING');
    const removed = before - data.printJobs.length;
    log('info', `${removed} print job${removed === 1 ? '' : 's'} removed by ${req.user!.username}${busy ? ` (${busy} printing now – kept)` : ''}`);
    await db.write();
    res.json({ ...overview(), removed, kept: busy });
  }));
  // "Print" on held jobs (Ask before printing): one, the ticked ones, or all of them.
  admin.post('/print/jobs/release', express.json({ limit: '1mb' }), h(async (req, res) => {
    const ids = req.body?.ids;
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 100_000 || !ids.every((x) => typeof x === 'string'))) return res.status(400).json({ error: 'ids: a list of job ids' });
    const set = ids ? new Set(ids as string[]) : null;
    let n = 0;
    for (const j of data.printJobs!) if (j.status === 'HELD' && (!set || set.has(j.id))) { j.status = 'PENDING'; n++; }
    log('info', `${n} held label${n === 1 ? '' : 's'} sent to print by ${req.user!.username}`);
    await db.write();
    res.json({ ...overview(), released: n });
  }));
  admin.post('/print/jobs/:id/:action', h(async (req, res) => {
    const job = data.printJobs!.find((j) => j.id === req.params.id);
    if (!job) return res.status(404).json({ error: 'Unknown job' });
    const action = String(req.params.action);
    const by = req.user!.username;
    if (action === 'retry') {
      // Same job again – only when it FAILED. A PRINTED job is never retried (use Reprint on purpose).
      if (job.status !== 'FAILED') return res.status(409).json({ error: job.status === 'PRINTED' ? 'Already printed – use Reprint for another copy' : `Job is ${job.status}` });
      job.status = 'PENDING';
      delete job.notBefore;
      delete job.leaseId; // a late answer from the old attempt can no longer touch this job
      log('info', `Retry requested by ${by}`, job.id);
    } else if (action === 'reprint') {
      // A deliberate extra copy: a NEW job, linked to the original; the original record stays as it was.
      const copy = newJob({
        transactionId: `REPRINT:${crypto.randomUUID()}`,
        participantId: job.participantId,
        registrationId: job.registrationId,
        event: job.event,
        template: job.template,
        data: job.data,
        createdBy: by,
        reprintOf: job.id,
      });
      log('info', `Reprint of ${job.id} requested by ${by}`, copy.id);
    } else if (action === 'print') {
      if (job.status !== 'HELD') return res.status(409).json({ error: `Only held jobs wait for Print (this one is ${job.status})` });
      job.status = 'PENDING';
      log('info', `Print pressed by ${by}`, job.id);
    } else if (action === 'cancel') {
      if (job.status !== 'PENDING' && job.status !== 'HELD') return res.status(409).json({ error: `Only waiting jobs can be cancelled (this one is ${job.status})` });
      job.status = 'FAILED';
      job.error = `Cancelled by ${by}`;
      log('info', `Cancelled by ${by}`, job.id);
    } else return res.status(404).json({ error: 'Unknown action' });
    await db.write();
    res.json(overview());
  }));
  admin.post('/print/retry-failed', h(async (req, res) => {
    let n = 0;
    for (const j of data.printJobs!) {
      // Skips cancelled jobs and "not confirmed" ones (those may have printed – check, then Retry one by one).
      if (j.status === 'FAILED' && !/^(Cancelled|No confirmation)/.test(String(j.error ?? ''))) {
        j.status = 'PENDING';
        delete j.notBefore;
        delete j.leaseId;
        n++;
      }
    }
    log('info', `Retry all failed (${n}) by ${req.user!.username}`);
    await db.write();
    res.json(overview());
  }));

  // Agent key – for running the print agent on another computer
  admin.get('/print/agent-key', (_req, res) => res.json({ key }));
  admin.post('/print/agent-key', h(async (req, res) => {
    key = agentKey(true);
    agents.clear();
    log('warn', `Print agent key changed by ${req.user!.username} – agents must use the new key`);
    await db.write();
    res.json({ key });
  }));

  function sampleData(template: TemplateKind, withReg: boolean): TemplateData {
    const p = [...data.participants].reverse().find((x) => x.name) ?? null;
    const name = p?.name ?? 'Sample Runner';
    const time = fmtTime(new Date().toISOString());
    if (template === 'calibration') return { name: '' };
    const nb = settings().numbering;
    const num = nb.enabled ? String(p?.printNumber ?? nb.from) : undefined;
    if (template === 'exit') {
      return { name, time, ...(num && nb.exitShows !== 'name' ? { number: num } : {}), ...(num && nb.exitShows === 'name-number-barcode' ? { barcode: num } : {}), ...(certificate() ? { values: sampleValues(db, nb.from) } : {}) };
    }
    const reg = p ? shortReg(p) : 'A1B2C3D4';
    const regular = p?.barcode ?? `${data.settings?.barcodePrefix || 'RUN'}-SAMPLE23${data.settings?.barcodeSuffix ? `-${data.settings.barcodeSuffix}` : ''}`;
    return {
      name, barcode: num && nb.entryCode === 'number' ? num : regular, ...(num ? { number: num } : {}), ...(withReg ? { registrationId: reg } : {}),
      reg, size: p?.tshirtSize || 'M', phone: p?.phone || '9840012345', email: p?.email || 'runner@example.com', time,
    };
  }
}

function sanitizeDevices(d: unknown): AgentDevices | undefined {
  if (!d || typeof d !== 'object') return undefined;
  const x = d as AgentDevices;
  return {
    serial: (Array.isArray(x.serial) ? x.serial : []).slice(0, 50).map((s) => ({ path: String(s.path).slice(0, 200), kind: s.kind === 'usb' ? 'usb' : 'bluetooth' })),
    cups: (Array.isArray(x.cups) ? x.cups : []).slice(0, 50).map((c) => ({
      name: String(c.name).slice(0, 120), uri: String(c.uri).slice(0, 300), usb: !!c.usb,
      ...(c.description ? { description: String(c.description).slice(0, 120) } : {}),
      ...(typeof c.ready === 'boolean' ? { ready: c.ready } : {}),
    })),
  };
}

function parsePrinter(b: unknown): { printer: Pick<PrinterConfig, 'transport' | 'address' | 'name'> } | { error: string } {
  const x = (b ?? {}) as Record<string, unknown>;
  const transport = String(x.transport ?? '');
  let address = String(x.address ?? '').trim();
  // 192.168.001.159 (as some printers show it) → 192.168.1.159
  if (transport === 'wifi') address = address.replace(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?=$|:)/, (_m, ...o) => o.slice(0, 4).map((n: string) => String(Number(n))).join('.'));
  const name = String(x.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!['wifi', 'bluetooth', 'usb'].includes(transport)) return { error: 'Choose Wi-Fi, Bluetooth or USB' };
  if (transport === 'wifi') {
    const m = address.match(/^([a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/);
    if (!m || (m[2] && (Number(m[2]) < 1 || Number(m[2]) > 65535))) return { error: 'Wi-Fi printer: enter its IP address, e.g. 192.168.1.50 or 192.168.1.50:9100' };
    if (/^0+\.0+\.0+\.0+$/.test(m[1])) return { error: '0.0.0.0 means the printer is not on the Wi-Fi yet – connect it to the Wi-Fi first (printer menu → Network → WLAN)' };
  } else if (transport === 'bluetooth') {
    if (!/^\/dev\/[\w.\-]+$/.test(address)) return { error: 'Bluetooth printer: pick it from the list (pair it in System Settings → Bluetooth first)' };
  } else if (!/^\/dev\/[\w.\-/]+$/.test(address) && !/^[\w.\-@]{1,127}$/.test(address)) {
    return { error: 'USB printer: pick it from the list' };
  }
  return { printer: { transport: transport as PrinterConfig['transport'], address, name: name || address } };
}

function parseLayout(raw: unknown, base: PaperLayout): { layout: PaperLayout } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Bad layout' };
  const x = raw as Record<string, unknown>;
  const next: PaperLayout = { ...base };
  for (const [k, [min, max]] of Object.entries(LAYOUT_LIMITS)) {
    if (x[k] === undefined || x[k] === '') continue;
    const n = Number(x[k]);
    if (!Number.isFinite(n) || n < min || n > max) return { error: `${k}: ${min}–${max}` };
    (next as unknown as Record<string, number>)[k] = k === 'dpi' || k === 'darkness' ? Math.round(n) : Math.round(n * 100) / 100;
  }
  const pick = <T extends string>(k: keyof PaperLayout, allowed: T[]) => {
    if (x[k] === undefined) return null;
    if (!allowed.includes(x[k] as T)) return `${k}: one of ${allowed.join(', ')}`;
    (next as unknown as Record<string, unknown>)[k] = x[k];
    return null;
  };
  const err =
    pick('hAlign', ['left', 'center', 'right']) ??
    pick('vAlign', ['top', 'middle', 'bottom']) ??
    pick('barcodePosition', ['below-name', 'above-name']) ??
    pick('fontFamily', ['sans', 'serif', 'mono', 'cursive']) ??
    pick('commandSet', ['generic', 'epson', 'driver']) ??
    pick('unit', ['mm', 'cm', 'in', 'm']) ??
    pick('paperPreset', ['custom', ...PAPER_PRESETS.map((p) => p.id)]);
  if (err) return { error: err };
  for (const k of ['barcodeText', 'nameBold', 'cut'] as const) if (x[k] !== undefined) next[k] = !!x[k];
  if ((x.paperWidthMm !== undefined || x.paperHeightMm !== undefined) && x.paperPreset === undefined) {
    // size changed without naming it: name it if it is a listed size, else "custom"
    next.paperPreset = PAPER_PRESETS.find((p) => sameSize(p, next.paperWidthMm, next.paperHeightMm))?.id ?? 'custom';
  }
  if (next.printableWidthMm > next.paperWidthMm) next.printableWidthMm = next.paperWidthMm;
  if (next.marginLeftMm + next.marginRightMm >= next.paperWidthMm - 5) return { error: 'Left + right margins leave no room on the paper' };
  if (next.marginTopMm + next.marginBottomMm >= next.paperHeightMm - 3) return { error: 'Top + bottom margins leave no room on the paper' };
  return { layout: next };
}

/** PNG / JPEG: type and pixel size from the file header (no decoding). */
function imageInfo(b: Buffer): { mime: 'image/png' | 'image/jpeg'; width: number; height: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR') {
    return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      // SOF0–SOF15, except DHT (C4), JPG (C8), DAC (CC)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { mime: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

function parseTemplate(raw: unknown, base: PrintTemplate): { template: PrintTemplate } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Bad template' };
  const x = raw as Record<string, unknown>;
  const next: PrintTemplate = { ...base, elements: base.elements.map((e) => ({ ...e })), exitElements: (base.exitElements ?? []).map((e) => ({ ...e })) };
  for (const k of ['enabled', 'useForEntry', 'useForExit'] as const) if (x[k] !== undefined) next[k] = !!x[k];
  for (const k of ['fit', 'exitFit'] as const) {
    if (x[k] === undefined) continue;
    if (!['fill', 'contain', 'cover'].includes(String(x[k]))) return { error: 'fit: fill, contain or cover' };
    next[k] = x[k] as PrintTemplate['fit'];
  }
  for (const listKey of ['elements', 'exitElements'] as const) {
  if (x[listKey] !== undefined) {
    if (!Array.isArray(x[listKey]) || (x[listKey] as unknown[]).length > 40) return { error: 'Up to 40 fields' };
    const kinds = TEMPLATE_FIELDS.map((f) => f.kind);
    const seen = new Set<string>();
    const out: TemplateElement[] = [];
    for (const r of x[listKey] as Record<string, unknown>[]) {
      const kind = String(r?.kind ?? '') as TemplateElement['kind'];
      if (!kinds.includes(kind)) return { error: `Unknown field: ${kind}` };
      if (listKey === 'exitElements' && !EXIT_FIELDS.includes(kind)) return { error: `The exit label can't show ${kind}` };
      const id = String(r.id ?? '').slice(0, 40);
      if (!/^[\w-]{1,40}$/.test(id) || seen.has(id)) return { error: 'Each field needs its own id' };
      if (kind !== 'text' && out.some((e) => e.kind === kind)) return { error: `Only one ${kind} field` };
      seen.add(id);
      const num = (k: string, [min, max]: readonly [number, number], dflt: number) => {
        if (r[k] === undefined || r[k] === '') return dflt;
        const n = Number(r[k]);
        if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${kind} ${k}: ${min}–${max}`);
        return Math.round(n * 100) / 100;
      };
      try {
        const color = String(r.color ?? '#000000');
        if (!/^#[0-9a-fA-F]{6}$/.test(color)) return { error: `${kind}: colour like #000000` };
        const align = String(r.align ?? 'center');
        if (!['left', 'center', 'right'].includes(align)) return { error: `${kind}: align left, center or right` };
        out.push({
          id, kind, enabled: !!r.enabled,
          xMm: num('xMm', TEMPLATE_LIMITS.pos, 0), yMm: num('yMm', TEMPLATE_LIMITS.pos, 0),
          align: align as TemplateElement['align'],
          fontPt: num('fontPt', TEMPLATE_LIMITS.fontPt, 12), bold: !!r.bold, color,
          widthMm: num('widthMm', TEMPLATE_LIMITS.widthMm, 0), heightMm: num('heightMm', TEMPLATE_LIMITS.heightMm, 12),
          showText: r.showText === undefined ? true : !!r.showText,
          showBars: r.showBars === undefined ? true : !!r.showBars,
          textPt: num('textPt', [0, 300], 0),
          whiteBox: r.whiteBox === undefined ? kind === 'barcode' : !!r.whiteBox,
          rotate: ([0, 90, 180, 270] as const).find((d) => d === Number(r.rotate ?? 0)) ?? 0,
          text: String(r.text ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300),
        });
      } catch (e) {
        return { error: (e as Error).message };
      }
    }
    next[listKey] = out;
  }
  }
  return { template: next };
}

/** A listed paper size in either orientation (A4 landscape is still A4). */
function sameSize(p: { widthMm: number; heightMm: number }, w: number, h: number) {
  return (p.widthMm === w && p.heightMm === h) || (p.widthMm === h && p.heightMm === w);
}

function parseNumbering(raw: unknown, base: NumberingSettings): { numbering: NumberingSettings } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Bad print number settings' };
  const x = raw as Record<string, unknown>;
  const next = { ...base };
  if (x.enabled !== undefined) next.enabled = !!x.enabled;
  for (const k of ['from', 'to'] as const) {
    if (x[k] === undefined) continue;
    const n = Number(x[k]);
    if (!Number.isInteger(n) || n < 0 || n > NUMBER_MAX) return { error: `Numbers: whole numbers from 0 to ${NUMBER_MAX}` };
    next[k] = n;
  }
  if (next.from > next.to) return { error: '"From" must be less than or equal to "to"' };
  if (x.entryCode !== undefined) {
    if (!['number', 'barcode'].includes(String(x.entryCode))) return { error: 'entryCode: number or barcode' };
    next.entryCode = x.entryCode as NumberingSettings['entryCode'];
  }
  if (x.exitShows !== undefined) {
    if (!['name', 'name-number', 'name-number-barcode'].includes(String(x.exitShows))) return { error: 'exitShows: name, name-number or name-number-barcode' };
    next.exitShows = x.exitShows as NumberingSettings['exitShows'];
  }
  return { numbering: next };
}
