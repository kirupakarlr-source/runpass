import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg, renderAsync } from '@resvg/resvg-js';
import { latinWidthEm } from './barcodeImage.ts';
import QRCode from 'qrcode';
import { PNG } from 'pngjs';
import { certificateOn, type ReadyCertificate } from './certificate.ts';
import { EXIT_FIELDS, type PaperLayout, type PrintJob, type PrintTemplate, type TemplateElement } from '../shared/print.ts';

/**
 * Turns a print template into exactly what the printer will print.
 *
 * Everything is laid out in millimetres on the paper, drawn as an SVG and rasterised at the
 * printer's resolution (203 dpi = 8 dots per mm). The same 1-bit raster is used for the print
 * job AND for the Admin preview, so the preview is what comes out of the printer.
 */

const FONT: Record<PaperLayout['fontFamily'], string> = {
  sans: 'Helvetica, Inter, DejaVu Sans, Arial, sans-serif',
  serif: 'Times, Times New Roman, DejaVu Serif, serif',
  mono: 'Menlo, DejaVu Sans Mono, Courier New, monospace',
  cursive: "'Cattalague', 'Great Vibes', 'Snell Roundhand', cursive",
};
const PT_TO_MM = 25.4 / 72;
/**
 * Fonts: load just the three label fonts. Letting the renderer scan every font on the computer
 * takes seconds per label and would freeze the server, so that is only the fallback.
 */
const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fonts');
export const CURSIVE_FONT_FILE = path.join(FONT_DIR, 'GreatVibes-Regular.ttf');
const CATTALAGUE_FILE = path.join(FONT_DIR, 'Cattalague.ttf'); // handwriting script for certificates (preferred cursive; Great Vibes remains the fallback) — licence: Cattalague-EULA.txt
const bundledFonts = [CATTALAGUE_FILE, CURSIVE_FONT_FILE, path.join(FONT_DIR, 'Inter-Regular.ttf'), path.join(FONT_DIR, 'Inter-Bold.ttf'), path.join(FONT_DIR, 'NotoSansTamil-Bold.ttf'), path.join(FONT_DIR, 'NotoSansDevanagari-Bold.ttf')]
  .filter((f) => fs.existsSync(f));
const FONT_FILES = [...bundledFonts, ...(process.env.PRINT_FONT_FILES?.split(',') ?? [
  '/System/Library/Fonts/Helvetica.ttc',
  '/System/Library/Fonts/Times.ttc',
  '/System/Library/Fonts/Menlo.ttc',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
])].filter((f, i, a) => fs.existsSync(f) && a.indexOf(f) === i);
export const FONT_OPTS = FONT_FILES.length
  ? { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: 'Helvetica' }
  : { loadSystemFonts: true, defaultFontFamily: 'Helvetica' };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export const dotsPerMm = (l: PaperLayout) => l.dpi / 25.4;
/** Where the print head starts on the paper (heads are centred on the roll). */
export const headLeftMm = (l: PaperLayout) => Math.max(0, (l.paperWidthMm - l.printableWidthMm) / 2);

export type TemplateData = PrintJob['data'];
export type TemplateKind = PrintJob['template'];

interface Item {
  h: number; // height in mm
  w: number; // width in mm
  draw: (x: number, y: number) => string;
}

const widthCache = new Map<string, number>();
/**
 * Text width in mm. Latin text in the sans font (Helvetica): HarfBuzz with the font loaded once – ≈ 50 µs, and
 * 0.5–1.5 % wider than the ink, so a name always fits (thousands of new names a minute on event day).
 * Anything else: measured with the same renderer and fonts that print it (≈ 20 ms: it loads the font files).
 */
function measure(text: string, sizeMm: number, bold: boolean, family: string): number {
  const key = `${family}|${bold}|${sizeMm}|${text}`;
  let w = widthCache.get(key);
  if (w === undefined && family === FONT.sans && FONT_FILES.some((f) => f.endsWith('Helvetica.ttc'))) {
    const em = latinWidthEm(text, bold);
    if (em !== null) {
      w = em * sizeMm;
      if (widthCache.size > 2000) widthCache.clear();
      widthCache.set(key, w);
    }
  }
  if (w === undefined) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400mm" height="${sizeMm * 2}mm" viewBox="0 0 400 ${sizeMm * 2}"><text x="0" y="${sizeMm}" font-family="${family}" font-size="${sizeMm}" font-weight="${bold ? 700 : 400}">${esc(text)}</text></svg>`;
    const box = new Resvg(svg, { font: FONT_OPTS }).getBBox();
    w = box ? box.width : text.length * sizeMm * 0.6;
    if (widthCache.size > 2000) widthCache.clear();
    widthCache.set(key, w);
  }
  return w;
}

/** One line of text; shrinks the font (never the margins) when the line is too long. */
function textItem(text: string, sizeMm: number, bold: boolean, family: string, maxW: number): Item {
  let size = sizeMm;
  let w = measure(text, size, bold, family);
  if (w > maxW) {
    size = Math.floor(((sizeMm * maxW) / w) * 0.98 * 100) / 100;
    w = measure(text, size, bold, family);
  }
  return {
    h: sizeMm * 1.2, // keep the line height, so shrinking a long name doesn't move the rest
    w,
    draw: (x, y) =>
      `<text x="${r3(x)}" y="${r3(y + sizeMm * 0.6 + size * 0.36)}" font-family="${family}" font-size="${r3(size)}" font-weight="${bold ? 700 : 400}">${esc(text)}</text>`,
  };
}

/** A QR code item: square modules snapped to whole printer dots (incl. the 2-module quiet zone). */
function qrItem(code: string, l: PaperLayout, maxW: number, size: { widthMm?: number; heightMm?: number; showText?: boolean; textPt?: number; showBars?: boolean } = {}): Item {
  const showBars = size.showBars !== false;
  const wantW = size.widthMm ?? l.barcodeWidthMm;
  const wantH = size.heightMm ?? l.barcodeHeightMm;
  const showText = size.showText ?? l.barcodeText;
  const { modules } = QRCode.create(code, { errorCorrectionLevel: 'M' });
  const n = modules.size;
  const total = n + 4; // + 2-module quiet zone each side
  // A QR is square: take the smaller of the requested width and a height-derived cap (the old
  // barcode height setting was for wide-short bars; a QR needs height ≈ width to scan reliably).
  const sideWant = Math.min(Math.min(wantW, maxW), Math.max(wantH * 1.8, 16));
  const dpm = dotsPerMm(l);
  const moduleDots = Math.max(1, Math.floor((sideWant * dpm) / total));
  const mod = moduleDots / dpm;
  const side = total * mod;
  const w = side;
  const textPt = size.textPt ?? l.barcodeTextPt ?? 0;
  const textMm = textPt > 0 ? textPt * PT_TO_MM : Math.max(2.4, Math.min(8, w / 16)); // set by the admin, or scales with the code
  const h = (showBars ? side : 0) + (showText ? textMm * 1.3 + (showBars ? 0.6 : 0) : 0);
  // One path for all dark modules, offset by the quiet zone.
  let d = '';
  if (showBars) {
    for (let yy = 0; yy < n; yy++) for (let xx = 0; xx < n; xx++) {
      if (modules.data[yy * n + xx]) d += `M${r3((xx + 2) * mod)} ${r3((yy + 2) * mod)}h${r3(mod)}v${r3(mod)}h${r3(-mod)}z`;
    }
  }
  return {
    h,
    w,
    draw: (x0, y) => {
      const x = Math.round(x0 * dpm) / dpm;
      const qr = showBars ? `<g transform="translate(${r3(x)} ${r3(y)})"><path d="${d}"/></g>` : '';
      const txt = showText
        ? `<text x="${r3(x + w / 2)}" y="${r3(y + (showBars ? side + 0.6 : 0) + textMm)}" text-anchor="middle" font-family="${FONT.mono}" font-size="${r3(textMm)}">${esc(code)}</text>`
        : '';
      return qr + txt;
    },
  };
}
/** Backwards-compatible internal name (print settings/layout keys still say “barcode”). */
const barcodeItem = qrItem;

type Layer = 'all' | 'background' | 'foreground';
/** A label template to use: the saved settings plus its image as a data: URL. */
export interface Design {
  template: PrintTemplate;
  imageHref?: string; // this label's background (bib design for entry, certificate for exit)
  certificate?: ReadyCertificate; // exit: the certificate made in Admin → Certificate, instead of the fields
  fit?: PrintTemplate['fit'];
}
export const usesTemplate = (kind: TemplateKind, d?: Design) =>
  !!d?.template.enabled && (kind === 'entry' ? d.template.useForEntry : kind === 'exit' ? d.template.useForExit : false);

const PLACEHOLDER = /\{(name|barcode|number|regId|size|phone|email|time)\}/g;
function fieldValue(kind: TemplateElement['kind'], data: TemplateData): string {
  switch (kind) {
    case 'name': return data.name || '(no name)';
    case 'registrationId': return data.reg ?? data.registrationId ?? '';
    case 'size': return data.size ?? '';
    case 'phone': return data.phone ?? '';
    case 'email': return data.email ?? '';
    case 'time': return data.time ?? '';
    case 'number': return data.number ?? '';
    default: return '';
  }
}
function fill(text: string, data: TemplateData, exit: boolean): string {
  return text.replace(PLACEHOLDER, (_m, k: string) => {
    if (exit && !['name', 'time', 'number', 'barcode'].includes(k)) return ''; // exit labels: name (+ number when chosen)
    if (k === 'barcode') return data.barcode ?? '';
    if (k === 'regId') return data.reg ?? data.registrationId ?? '';
    return fieldValue(k as TemplateElement['kind'], data);
  }).trim();
}

/** Template mode: the background image, then every switched-on field at its own position. */
export type ElementBox = { id: string; kind: string; x: number; y: number; w: number; h: number; rotate: number };

function designBody(kind: TemplateKind, data: TemplateData, l: PaperLayout, d: Design, family: string, layer: Layer = 'all', boxes?: ElementBox[]): string {
  const W = l.paperWidthMm;
  const H = l.paperHeightMm;
  const t = d.template;
  let body = '';
  if (d.imageHref && layer !== 'foreground') {
    const fit = d.fit ?? t.fit;
    const par = fit === 'fill' ? 'none' : fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice';
    body += `<image href="${d.imageHref}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="${par}"/>`;
  }
  if (layer === 'background') return body;
  const exit = kind === 'exit';
  const pad = Math.max(1, Math.min(W, H) / 60);
  const box = (x: number, y: number, w: number, h: number) => `<rect x="${r3(x - pad)}" y="${r3(y - pad)}" width="${r3(w + 2 * pad)}" height="${r3(h + 2 * pad)}" rx="${r3(pad)}" fill="#ffffff"/>`;
  // Entry and exit labels each have their own fields
  for (const e of exit ? (t.exitElements?.length ? t.exitElements : t.elements) : t.elements) {
    if (!e.enabled || (exit && !EXIT_FIELDS.includes(e.kind))) continue;
    if (e.kind === 'barcode') {
      if (!data.barcode) continue;
      if (e.showBars === false && !e.showText) continue;
      const it = barcodeItem(data.barcode, l, Math.max(5, W), { widthMm: e.widthMm || l.barcodeWidthMm, heightMm: e.heightMm || l.barcodeHeightMm, showText: e.showText, textPt: e.textPt || 0, showBars: e.showBars !== false });
      const rawBx = e.align === 'left' ? e.xMm : e.align === 'right' ? e.xMm - it.w : e.xMm - it.w / 2;
      const x = Math.min(Math.max(rawBx, 0), Math.max(0, W - it.w)); // keep on the paper after paper changes
      const by = Math.min(Math.max(e.yMm, 0), Math.max(0, H - it.h));
      boxes?.push({ id: e.id, kind: e.kind, x: r3(x), y: r3(by), w: r3(it.w), h: r3(it.h), rotate: 0 });
      let part = e.whiteBox ? box(x, by, it.w, it.h) : '';
      part += `<g fill="${esc(e.color || '#000000')}">${it.draw(x, by)}</g>`;
      body += part; // barcodes are never turned (scanners read them straight)
      continue;
    }
    const text = e.kind === 'text' ? fill(e.text, data, exit) : fieldValue(e.kind, data);
    if (!text) continue; // nothing to print (e.g. no phone given)
    // The name on a certificate is set in cursive (bundled Great Vibes); elsewhere the chosen font.
    const fieldFamily = e.kind === 'name' && exit ? FONT.cursive : family;
    const sizeMm = e.fontPt * PT_TO_MM;
    let size = sizeMm;
    // never wider than the field (if set) or than the space inside the paper margins on each side of where it is placed –
    // a long name shrinks instead of being cut off
    const sideways = e.rotate === 90 || e.rotate === 270;
    const lo = sideways ? l.marginTopMm : l.marginLeftMm;
    const hi = sideways ? H - l.marginBottomMm : W - l.marginRightMm;
    // Clamp the anchor onto the paper first: a field left off-page by a paper change (e.g. the
    // certificate name at X=227mm on a 210mm sheet) must render at the edge, not vanish.
    const at = Math.min(Math.max(sideways ? e.yMm + sizeMm * 0.6 : e.xMm, lo), hi);
    const room = Math.max(5, e.align === 'left' ? hi - at : e.align === 'right' ? at - lo : 2 * Math.min(at - lo, hi - at));
    const maxW = e.widthMm > 0 ? Math.min(Math.min(e.widthMm, room), W) : room;
    const w0 = measure(text, size, e.bold, fieldFamily);
    if (w0 > maxW) size = Math.max(6 * PT_TO_MM, Math.floor(((size * maxW) / w0) * 0.98 * 100) / 100);
    const anchor = e.align === 'left' ? 'start' : e.align === 'right' ? 'end' : 'middle';
    const tw = measure(text, size, e.bold, fieldFamily);
    const rawTx = e.align === 'left' ? at : e.align === 'right' ? at - tw : at - tw / 2;
    const tx = sideways ? e.xMm : Math.min(Math.max(rawTx, 0), Math.max(0, W - tw));
    const topY = Math.min(Math.max(e.yMm, 0), Math.max(0, H - sizeMm * 1.2));
    const anchorX = e.align === 'left' ? tx : e.align === 'right' ? tx + tw : tx + tw / 2;
    boxes?.push({ id: e.id, kind: e.kind, x: r3(tx), y: r3(topY), w: r3(tw), h: r3(sizeMm * 1.2), rotate: e.rotate ?? 0 });
    let part = e.whiteBox ? box(tx, topY, tw, sizeMm * 1.2) : '';
    part += `<text x="${r3(anchorX)}" y="${r3(topY + sizeMm * 0.6 + size * 0.36)}" text-anchor="${anchor}" font-family="${fieldFamily}" font-size="${r3(size)}" font-weight="${e.bold && e.kind !== 'name' ? 700 : 400}" fill="${esc(e.color || '#000000')}">${esc(text)}</text>`;
    body += turn(part, e.rotate, tx + tw / 2, topY + sizeMm * 0.6);
  }
  return body;
}

/** Turns a field around its own centre (90° = clockwise), so it stays where it was placed. */
function turn(svg: string, deg: number | undefined, cx: number, cy: number) {
  return deg ? `<g transform="rotate(${deg} ${r3(cx)} ${r3(cy)})">${svg}</g>` : svg;
}

/** Where each field lands on the label, in paper mm (for dragging fields on the preview). */
export function elementBoxes(kind: TemplateKind, data: TemplateData, l: PaperLayout, d: Design): ElementBox[] {
  const boxes: ElementBox[] = [];
  if (kind === 'exit' && d.certificate) return boxes; // edited on its own page
  designBody(kind, data, l, { ...d, imageHref: undefined }, FONT[l.fontFamily] ?? FONT.sans, 'foreground', boxes);
  return boxes;
}

/** The label as an SVG in paper millimetres (no calibration offset unless asked). */
export function templateSvg(kind: TemplateKind, data: TemplateData, l: PaperLayout, opts: { offset?: boolean; design?: Design; guides?: boolean; layer?: Layer } = {}): string {
  const W = l.paperWidthMm;
  const H = l.paperHeightMm;
  // Content area = inside the margins AND under the print head (a head can't print past its width).
  const left = Math.max(l.marginLeftMm, headLeftMm(l));
  const right = Math.min(W - l.marginRightMm, headLeftMm(l) + l.printableWidthMm);
  const box = { x: left, y: l.marginTopMm, w: Math.max(1, right - left), h: Math.max(1, H - l.marginTopMm - l.marginBottomMm) };
  const family = FONT[l.fontFamily] ?? FONT.sans;
  let body = '';

  if (kind === 'calibration') {
    const s = 0.3;
    body += `<rect x="${box.x + s / 2}" y="${box.y + s / 2}" width="${box.w - s}" height="${box.h - s}" fill="none" stroke="#000" stroke-width="${s}"/>`;
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    body += `<path d="M${cx - 4} ${cy}H${cx + 4}M${cx} ${cy - 4}V${cy + 4}" stroke="#000" stroke-width="${s}"/>`;
    for (let x = 0; x <= W; x += 5) body += `<rect x="${r3(x - 0.15)}" y="0" width="0.3" height="${x % 10 === 0 ? 3 : 1.6}"/>`;
    for (let y = 0; y <= H; y += 5) body += `<rect x="0" y="${r3(y - 0.15)}" width="${y % 10 === 0 ? 3 : 1.6}" height="0.3"/>`;
    body += `<rect x="${box.x + 1.5}" y="${box.y + 1.5}" width="10" height="10" fill="none" stroke="#000" stroke-width="${s}"/>`;
    const t = (y: number, txt: string, size = 2.6) => `<text x="${r3(cx)}" y="${r3(y)}" text-anchor="middle" font-family="${family}" font-size="${size}" font-weight="700">${esc(txt)}</text>`;
    body += t(cy - 6, `CALIBRATION ${W}×${H} mm`);
    body += t(cy + 9, `margins L${l.marginLeftMm} R${l.marginRightMm} T${l.marginTopMm} B${l.marginBottomMm}`, 2.2);
    body += t(cy + 12, `offset X${l.offsetXMm} Y${l.offsetYMm} · square = 10 mm`, 2.2);
  } else if (kind === 'exit' && opts.design?.certificate && data.values) {
    body += certificateOn(W, H, opts.design.certificate, data.values, opts.layer === 'background' ? 'shared' : opts.layer === 'foreground' ? 'personal' : 'all');
  } else if (usesTemplate(kind, opts.design)) {
    body += designBody(kind, data, l, opts.design!, family, opts.layer);
  } else {
    const items: Item[] = [];
    const nameMm = l.nameFontPt * PT_TO_MM;
    const name = textItem(data.name || '(no name)', nameMm, l.nameBold, kind === 'exit' ? FONT.cursive : family, box.w);
    if (kind === 'exit') {
      // EXIT: the name – plus the print number (or its barcode) only when "Exit label shows" says so
      items.push(name);
      if (data.barcode) items.push(barcodeItem(data.barcode, l, box.w));
      else if (data.number) items.push(textItem(`No. ${data.number}`, nameMm * 0.8, true, family, box.w));
    }
    else {
      const code = data.barcode ? barcodeItem(data.barcode, l, box.w) : null;
      if (code && l.barcodePosition === 'above-name') items.push(code, name);
      else items.push(name, ...(code ? [code] : []));
      if (data.registrationId) items.push(textItem(`Reg ID: ${data.registrationId}`, 2.6, false, family, box.w));
    }
    const total = items.reduce((a, it) => a + it.h, 0) + l.gapMm * (items.length - 1);
    let y = l.vAlign === 'top' ? box.y : l.vAlign === 'bottom' ? box.y + box.h - total : box.y + (box.h - total) / 2;
    for (const it of items) {
      const x = l.hAlign === 'left' ? box.x : l.hAlign === 'right' ? box.x + box.w - it.w : box.x + (box.w - it.w) / 2;
      body += it.draw(x, y);
      y += it.h + l.gapMm;
    }
  }
  const shift = opts.offset ? ` transform="translate(${l.offsetXMm} ${l.offsetYMm})"` : '';
  const guides = opts.guides
    ? `<rect x="${l.marginLeftMm}" y="${l.marginTopMm}" width="${Math.max(0, W - l.marginLeftMm - l.marginRightMm)}" height="${Math.max(0, H - l.marginTopMm - l.marginBottomMm)}" fill="none" stroke="#38bdf8" stroke-width="${r3(Math.max(0.2, W / 700))}" stroke-dasharray="${r3(W / 120)} ${r3(W / 120)}"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}"><g fill="#000"${shift}>${body}</g>${guides}</svg>`;
}

export interface Raster {
  widthDots: number; // multiple of 8
  heightDots: number;
  bits: Buffer; // 1 bit per dot, rows top to bottom, MSB = leftmost dot, 1 = black
}

function renderGray(svg: string, l: PaperLayout) {
  const dpm = dotsPerMm(l);
  const img = new Resvg(svg, {
    fitTo: { mode: 'width', value: Math.round(l.paperWidthMm * dpm) },
    font: FONT_OPTS,
    shapeRendering: 2,
    textRendering: 1,
  }).render();
  return { w: img.width, h: img.height, px: img.pixels };
}

/** 1-bit raster of the printable strip under the print head – what is sent to the printer. */
export function rasterize(kind: TemplateKind, data: TemplateData, l: PaperLayout, opts: { offset?: boolean; design?: Design } = { offset: true }): Raster {
  // A photo / artwork background on a black-and-white printer: the image is dithered (keeps its shading),
  // the fields are drawn solid on top – so names stay sharp and barcodes scan.
  const dither = (kind === 'exit' && !!opts.design?.certificate) || (usesTemplate(kind, opts.design) && !!opts.design?.imageHref);
  const g = renderGray(templateSvg(kind, data, l, { ...opts, layer: dither ? 'background' : 'all' }), l);
  const dpm = dotsPerMm(l);
  const x0 = Math.round(headLeftMm(l) * dpm);
  const width = Math.min(Math.round(l.printableWidthMm * dpm), g.w - x0);
  const widthDots = Math.ceil(width / 8) * 8;
  const threshold = 60 + l.darkness * 20; // darker setting → more grey becomes black
  const bytesPerRow = widthDots / 8;
  const bits = Buffer.alloc(bytesPerRow * g.h);
  const lumAt = (x: number, y: number) => {
    const i = (y * g.w + x0 + x) * 4;
    const a = g.px[i + 3] / 255;
    return 255 - a * (255 - (0.299 * g.px[i] + 0.587 * g.px[i + 1] + 0.114 * g.px[i + 2]));
  };
  if (!dither) {
    for (let y = 0; y < g.h; y++) for (let x = 0; x < width; x++) if (lumAt(x, y) < threshold) bits[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
  } else {
    // Floyd–Steinberg; darkness shifts the mid-point
    let cur = new Float32Array(width);
    let next = new Float32Array(width);
    const mid = 128 + (l.darkness - 4) * 12;
    for (let y = 0; y < g.h; y++) {
      for (let x = 0; x < width; x++) cur[x] += lumAt(x, y);
      for (let x = 0; x < width; x++) {
        const v = cur[x];
        const black = v < mid;
        if (black) bits[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
        const err = v - (black ? 0 : 255);
        if (x + 1 < width) cur[x + 1] += (err * 7) / 16;
        if (x > 0) next[x - 1] += (err * 3) / 16;
        next[x] += (err * 5) / 16;
        if (x + 1 < width) next[x + 1] += err / 16;
      }
      [cur, next] = [next, cur];
      next.fill(0);
    }
    const fg = renderGray(templateSvg(kind, data, l, { ...opts, layer: 'foreground' }), l);
    for (let y = 0; y < fg.h && y < g.h; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * fg.w + x0 + x) * 4;
        if (fg.px[i + 3] < 128) continue; // nothing drawn here
        const lum = 0.299 * fg.px[i] + 0.587 * fg.px[i + 1] + 0.114 * fg.px[i + 2];
        const k = y * bytesPerRow + (x >> 3);
        const m = 0x80 >> (x & 7);
        if (lum < threshold) bits[k] |= m;
        else bits[k] &= ~m; // white box / light text clears the shading
      }
    }
  }
  return { widthDots, heightDots: g.h, bits };
}

/**
 * Preview PNG of the whole paper: white paper, grey strips where the print head can't reach,
 * blue dashed margins, and the black dots exactly as they will print.
 */
/**
 * Office printers: the page in full colour at the printer's resolution (300 dpi A4 = 2480 × 3508 px,
 * 600 dpi = 4960 × 7016) – photos and artwork keep their quality.
 */
export function colorPng(kind: TemplateKind, data: TemplateData, l: PaperLayout, opts: { offset?: boolean; design?: Design; guides?: boolean; widthPx?: number } = {}): Buffer {
  const svg = templateSvg(kind, data, l, opts);
  return new Resvg(svg, {
    fitTo: { mode: 'width', value: opts.widthPx ?? Math.round(l.paperWidthMm * dotsPerMm(l)) },
    background: 'white',
    font: FONT_OPTS,
  }).render().asPng();
}

/** The same full-colour label, rendered off the main thread (big pictures never hold up scans). */
export async function colorPngAsync(kind: TemplateKind, data: TemplateData, l: PaperLayout, opts: { design?: Design; widthPx: number }): Promise<Buffer> {
  const svg = templateSvg(kind, data, l, { design: opts.design });
  return (await renderAsync(svg, { fitTo: { mode: 'width', value: opts.widthPx }, background: 'white', font: FONT_OPTS })).asPng();
}

export function previewPng(kind: TemplateKind, data: TemplateData, l: PaperLayout, design?: Design, shift = false): Buffer {
  // Office printer: show the real colours (sized for the screen)
  if (l.commandSet === 'driver') {
    return colorPng(kind, data, l, { design, guides: true, offset: shift, widthPx: Math.min(1400, Math.round(l.paperWidthMm * dotsPerMm(l))) });
  }
  // Screen preview only: rasterise at a capped resolution for big sheets (A3 at 300 dpi would
  // render ~5000 px wide just to shrink it to 1400 — seconds of serverless time per keystroke
  // in the editor). Actual printing uses rasterize() at full resolution, untouched.
  const fullW = Math.round(l.paperWidthMm * dotsPerMm(l));
  const rl = fullW > 1800 ? { ...l, dpi: Math.max(72, Math.round((l.dpi * 1800) / fullW)) } : l;
  const r = rasterize(kind, data, rl, { offset: shift, design }); // shift: show "Shift print" X/Y too
  const dpm = dotsPerMm(rl);
  const W = Math.round(rl.paperWidthMm * dpm);
  const H = r.heightDots;
  // Small labels are drawn 2× for sharpness; big sheets (A4, A3) are shrunk to ~1400 px wide.
  // When shrinking, a screen pixel is black if ANY printer dot under it is black, so thin lines stay visible.
  const outW = Math.max(1, Math.min(W * 2, 1400));
  const f = W / outW; // printer dots per screen pixel
  const outH = Math.max(1, Math.round(H / f));
  const png = new PNG({ width: outW, height: outH });
  const x0 = Math.round(headLeftMm(rl) * dpm);
  const xEnd = x0 + Math.round(rl.printableWidthMm * dpm);
  const m = { l: rl.marginLeftMm * dpm, r: W - rl.marginRightMm * dpm, t: rl.marginTopMm * dpm, b: H - rl.marginBottomMm * dpm };
  const bpr = r.widthDots / 8;
  const black = (x: number, y: number) => {
    const hx = x - x0;
    return hx >= 0 && hx < r.widthDots && (r.bits[y * bpr + (hx >> 3)] & (0x80 >> (hx & 7))) !== 0;
  };
  const tol = Math.max(0.6, f * 0.6);
  for (let oy = 0; oy < outH; oy++) {
    const ya = Math.floor(oy * f);
    const yb = Math.min(H, Math.max(ya + 1, Math.floor((oy + 1) * f)));
    for (let ox = 0; ox < outW; ox++) {
      const xa = Math.floor(ox * f);
      const xb = Math.min(W, Math.max(xa + 1, Math.floor((ox + 1) * f)));
      const x = (xa + xb) / 2;
      const y = (ya + yb) / 2;
      let c = x < x0 || x >= xEnd ? [226, 232, 240] : [255, 255, 255];
      const onGuide =
        ((Math.abs(x - m.l) < tol || Math.abs(x - m.r) < tol) && y >= m.t && y <= m.b && Math.floor(y / (6 * Math.max(1, f))) % 2 === 0) ||
        ((Math.abs(y - m.t) < tol || Math.abs(y - m.b) < tol) && x >= m.l && x <= m.r && Math.floor(x / (6 * Math.max(1, f))) % 2 === 0);
      if (onGuide) c = [56, 189, 248];
      let dot = false;
      for (let yy = ya; yy < yb && !dot; yy++) for (let xx = xa; xx < xb && !dot; xx++) dot = black(xx, yy);
      if (dot) c = [15, 23, 42];
      const i = (oy * outW + ox) * 4;
      png.data[i] = c[0];
      png.data[i + 1] = c[1];
      png.data[i + 2] = c[2];
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}
