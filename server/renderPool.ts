import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';

/**
 * Drawing pictures (bibs, certificates) on separate threads, so a rush of certificate views on event day never slows
 * check-ins. The main thread only builds the drawing instructions (SVG text) and gets finished file bytes back.
 *
 * Certificates are drawn in two layers:
 *  - the background (the uploaded design) – the same for every runner: drawn once per thread and kept;
 *  - the runner's own layer (name, time, number …) – small and quick.
 * They are put together here, or – for a phone screen – sent separately and stacked by the phone (see overlay).
 */
const req = createRequire(import.meta.url);
const paths = { resvg: req.resolve('@resvg/resvg-js'), png: req.resolve('pngjs'), jpeg: req.resolve('jpeg-js') };
const SIZE = Math.max(1, Math.min(Number(process.env.RENDER_WORKERS) || os.availableParallelism() - 2, 12));

const code = `
const { parentPort } = require('node:worker_threads');
const { Resvg } = require(${JSON.stringify(paths.resvg)});
const { PNG } = require(${JSON.stringify(paths.png)});
const jpegLib = require(${JSON.stringify(paths.jpeg)});
const jpeg = jpegLib.default || jpegLib;
const bgs = new Map(); // background key → { w, h, px (opaque RGBA) }
function draw(svg, width, font, white) {
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: width }, font, ...(white ? { background: 'white' } : {}) }).render();
  const px = r.pixels; // premultiplied RGBA (already a Buffer – no copy)
  return { w: r.width, h: r.height, px: Buffer.isBuffer(px) ? px : Buffer.from(px) };
}
function background(job) {
  const k = job.bgKey + ':' + job.width;
  let b = bgs.get(k);
  if (!b) {
    b = draw(job.bgSvg, job.width, job.font, true);
    bgs.set(k, b);
    if (bgs.size > 4) bgs.delete(bgs.keys().next().value);
  }
  return b;
}
function straight(px) { // premultiplied → straight alpha (for PNG)
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a && a < 255) { px[i] = Math.min(255, Math.round(px[i] * 255 / a)); px[i + 1] = Math.min(255, Math.round(px[i + 1] * 255 / a)); px[i + 2] = Math.min(255, Math.round(px[i + 2] * 255 / a)); }
  }
  return px;
}
function encode(img, format, quality) {
  if (format === 'jpeg') return Buffer.from(jpeg.encode({ data: img.px, width: img.w, height: img.h }, quality || 85).data);
  if (format === 'rgba') return img.px;
  const png = new PNG({ width: img.w, height: img.h, colorType: 6 });
  img.px.copy(png.data);
  return PNG.sync.write(png, { deflateLevel: 6 });
}
function run(job) {
  if (job.op === 'svg') { // one picture, drawn as is
    const img = draw(job.svg, job.width, job.font, job.white !== false);
    return { buf: encode(img, job.format, job.quality), w: img.w, h: img.h };
  }
  if (job.op === 'layers') { // background (kept) + this runner's layer → one picture
    const bg = background(job);
    const fg = draw(job.fgSvg, job.width, job.font, false);
    const out = Buffer.from(bg.px);
    const a = fg.px;
    for (let i = 0; i < out.length; i += 4) {
      const al = a[i + 3];
      if (!al) continue;
      const k = 255 - al;
      out[i] = a[i] + ((out[i] * k + 127) / 255 | 0);
      out[i + 1] = a[i + 1] + ((out[i + 1] * k + 127) / 255 | 0);
      out[i + 2] = a[i + 2] + ((out[i + 2] * k + 127) / 255 | 0);
      out[i + 3] = 255;
    }
    return { buf: encode({ w: bg.w, h: bg.h, px: out }, job.format, job.quality), w: bg.w, h: bg.h };
  }
  if (job.op === 'overlay') { // only this runner's layer, cut to the part that has anything on it
    const fg = draw(job.fgSvg, job.width, job.font, false);
    const { w, h, px } = fg;
    const a32 = new Uint32Array(px.buffer, px.byteOffset, px.length >> 2); // one number per pixel: 0 = nothing there
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let first = -1, last = -1;
      for (let x = 0; x < w; x++) if (a32[row + x]) { first = x; break; }
      if (first < 0) continue;
      for (let x = w - 1; x >= first; x--) if (a32[row + x]) { last = x; break; }
      if (first < x0) x0 = first;
      if (last > x1) x1 = last;
      if (y < y0) y0 = y;
      y1 = y;
    }
    if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; }
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const cut = Buffer.alloc(cw * ch * 4);
    for (let y = 0; y < ch; y++) px.copy(cut, y * cw * 4, ((y0 + y) * w + x0) * 4, ((y0 + y) * w + x1 + 1) * 4);
    straight(cut);
    return { buf: encode({ w: cw, h: ch, px: cut }, 'png'), w, h, box: { x: x0, y: y0, w: cw, h: ch } };
  }
  throw new Error('unknown job ' + job.op);
}
parentPort.on('message', ({ id, job }) => {
  try { const r = run(job); parentPort.postMessage({ id, r }, [r.buf.buffer].filter((b) => b.byteLength === r.buf.length)); }
  catch (e) { parentPort.postMessage({ id, e: String((e && e.message) || e) }); }
});
parentPort.postMessage({ ready: true });`;

export type Font = { loadSystemFonts: boolean; fontFiles?: string[]; defaultFontFamily: string };
export type Drawn = { buf: Buffer; w: number; h: number; box?: { x: number; y: number; w: number; h: number } };
type Job =
  | { op: 'svg'; svg: string; width: number; font: Font; format: 'png' | 'jpeg' | 'rgba'; quality?: number; white?: boolean }
  | { op: 'layers'; bgKey: string; bgSvg: string; fgSvg: string; width: number; font: Font; format: 'png' | 'jpeg' | 'rgba'; quality?: number }
  | { op: 'overlay'; fgSvg: string; width: number; font: Font };
type Task = { id: number; job: Job; resolve: (d: Drawn) => void; reject: (e: Error) => void };

const queue: Task[] = [];
const idle: Worker[] = [];
const busy = new Map<Worker, Task>();
let started = false;
let nextId = 1;
function spawn() {
  const w = new Worker(code, { eval: true });
  w.unref();
  w.on('message', (m: { ready?: boolean; id?: number; r?: Drawn & { buf: Uint8Array }; e?: string }) => {
    if (m.ready) { idle.push(w); pump(); return; }
    const t = busy.get(w);
    busy.delete(w);
    idle.push(w);
    if (t) (m.e ? t.reject(new Error(m.e)) : t.resolve({ ...m.r!, buf: Buffer.from(m.r!.buf.buffer, m.r!.buf.byteOffset, m.r!.buf.byteLength) }));
    pump();
  });
  w.on('error', (e) => {
    const t = busy.get(w);
    busy.delete(w);
    const at = idle.indexOf(w);
    if (at >= 0) idle.splice(at, 1);
    t?.reject(e instanceof Error ? e : new Error(String(e)));
    spawn();
  });
}
function pump() {
  while (idle.length && queue.length) {
    const w = idle.pop()!;
    const t = queue.shift()!;
    busy.set(w, t);
    w.postMessage({ id: t.id, job: t.job });
  }
}
const INLINE = Boolean(process.env.VERCEL); // serverless: no worker_threads — draw inline via resvg

function drawInline(job: Job): Drawn {
  // Reuse the worker code path by evaluating the same draw functions locally.
  const { Resvg } = req('@resvg/resvg-js') as typeof import('@resvg/resvg-js');
  const PNGjs = req('pngjs') as typeof import('pngjs');
  const jpegLib = req('jpeg-js') as any;
  const jpeg = jpegLib.default || jpegLib;
  const draw = (svg: string, width: number, font: Font, white?: boolean) => {
    const r = new Resvg(svg, { fitTo: { mode: 'width', value: width }, font, ...(white ? { background: 'white' } : {}) }).render();
    const px = r.pixels as Buffer;
    return { w: r.width, h: r.height, px: Buffer.isBuffer(px) ? px : Buffer.from(px) };
  };
  const encode = (img: { w: number; h: number; px: Buffer }, format: string, quality?: number): Buffer => {
    if (format === 'jpeg') return Buffer.from(jpeg.encode({ data: img.px, width: img.w, height: img.h }, quality || 85).data);
    if (format === 'rgba') return img.px;
    const png = new PNGjs.PNG({ width: img.w, height: img.h, colorType: 6 });
    img.px.copy(png.data);
    return PNGjs.PNG.sync.write(png, { deflateLevel: 6 });
  };
  if (job.op === 'svg') {
    const img = draw(job.svg, job.width, job.font, job.white !== false);
    return { buf: encode(img, job.format, job.quality), w: img.w, h: img.h };
  }
  if (job.op === 'layers') {
    const bg = draw(job.bgSvg, job.width, job.font, true);
    const fg = draw(job.fgSvg, job.width, job.font, false);
    const out = Buffer.from(bg.px);
    const a = fg.px;
    for (let i = 0; i < out.length; i += 4) {
      const al = a[i + 3];
      if (!al) continue;
      const k = 255 - al;
      out[i] = a[i] + ((out[i] * k + 127) / 255 | 0);
      out[i + 1] = a[i + 1] + ((out[i + 1] * k + 127) / 255 | 0);
      out[i + 2] = a[i + 2] + ((out[i + 2] * k + 127) / 255 | 0);
      out[i + 3] = 255;
    }
    return { buf: encode({ w: bg.w, h: bg.h, px: out }, job.format, job.quality), w: bg.w, h: bg.h };
  }
  // overlay
  const fg = draw(job.fgSvg, job.width, job.font, false);
  const { w, h, px } = fg;
  const a32 = new Uint32Array(px.buffer, px.byteOffset, px.length >> 2);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (a32[row + x]) { first = x; break; }
    if (first < 0) continue;
    for (let x = w - 1; x >= first; x--) if (a32[row + x]) { last = x; break; }
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; }
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const cut = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) px.copy(cut, y * cw * 4, ((y0 + y) * w + x0) * 4, ((y0 + y) * w + x1 + 1) * 4);
  for (let i = 0; i < cut.length; i += 4) {
    const a = cut[i + 3];
    if (a && a < 255) { cut[i] = Math.min(255, Math.round(cut[i] * 255 / a)); cut[i + 1] = Math.min(255, Math.round(cut[i + 1] * 255 / a)); cut[i + 2] = Math.min(255, Math.round(cut[i + 2] * 255 / a)); }
  }
  return { buf: encode({ w: cw, h: ch, px: cut }, 'png'), w, h, box: { x: x0, y: y0, w: cw, h: ch } }; // w, h: the whole sheet – the page places the strip on it
}

/** Draws on a free drawing thread (waits in line when all are busy). Inline on Vercel. */
export function drawOnThread(job: Job): Promise<Drawn> {
  if (INLINE) {
    try { return Promise.resolve(drawInline(job)); } catch (e) { return Promise.reject(e); }
  }
  if (!started) { started = true; for (let i = 0; i < SIZE; i++) spawn(); }
  return new Promise((resolve, reject) => { queue.push({ id: nextId++, job, resolve, reject }); pump(); });
}
/** For the status line / tests. */
export const renderQueue = () => ({ threads: SIZE, busy: busy.size, waiting: queue.length });
