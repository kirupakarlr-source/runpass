import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bwipjs from 'bwip-js/node';
import { Resvg, renderAsync, type ResvgRenderOptions } from '@resvg/resvg-js';
import { Blob, Buffer as HbBuffer, Face, Font, shape } from 'harfbuzzjs';

/**
 * The runner's name above the bars.
 *
 *  - Names in Latin letters: drawn as SVG text in Helvetica Bold by resvg.
 *  - Names with Tamil, Devanagari, Malayalam, Telugu or Kannada: resvg puts those letters in the wrong
 *    order (checked against Chrome), so HarfBuzz – the text engine Chrome and Android use – lays the name
 *    out with that script's Noto Sans font (server/fonts/), and resvg only draws the resulting shapes.
 *
 * Only these font files are loaded – scanning every font on the computer would take seconds per image.
 */
const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fonts');
const existing = (list: string[]) => list.filter((f) => fs.existsSync(f));
/** Bundled Latin sans (Inter) — hosted containers have NO system fonts, so without a bundled
 *  fallback the name on a saved QR picture rendered invisibly on Vercel. */
const INTER_BOLD = path.join(FONT_DIR, 'Inter-Bold.ttf');
const INTER_REGULAR = path.join(FONT_DIR, 'Inter-Regular.ttf');
const LATIN = existing(['/System/Library/Fonts/Helvetica.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', INTER_BOLD, INTER_REGULAR]);
const LATIN_FONT = LATIN.length ? { loadSystemFonts: false, fontFiles: LATIN, defaultFontFamily: 'Helvetica' } : { loadSystemFonts: true, defaultFontFamily: 'Helvetica' };
const LATIN_FAMILY = 'Helvetica, Inter, DejaVu Sans, sans-serif';
/** The same Latin font for HarfBuzz (face 1 of Helvetica.ttc is Helvetica Bold), for Latin letters inside a mixed name. */
const LATIN_HB: [string, number][] = [['/System/Library/Fonts/Helvetica.ttc', 1], ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 0], [INTER_BOLD, 0]];
const LATIN_HB_REGULAR: [string, number][] = [['/System/Library/Fonts/Helvetica.ttc', 0], ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 0], [INTER_REGULAR, 0]];
const noto = (script: string) => [path.join(FONT_DIR, `NotoSans${script}-Bold.ttf`), `/usr/share/fonts/truetype/noto/NotoSans${script}-Bold.ttf`];
const SCRIPTS: { id: string; re: RegExp; files: string[] }[] = [
  { id: 'Tamil', re: /[஀-௿]/, files: noto('Tamil') },
  { id: 'Devanagari', re: /[ऀ-ॿ]/, files: noto('Devanagari') },
  { id: 'Malayalam', re: /[ഀ-ൿ]/, files: noto('Malayalam') },
  { id: 'Telugu', re: /[ఀ-౿]/, files: noto('Telugu') },
  { id: 'Kannada', re: /[ಀ-೿]/, files: noto('Kannada') },
];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const STRIP_H = 84; // px – the name's band above the bars
const BASELINE = STRIP_H - 14;
const BIG = 52; // px – name size when it fits
const SMALL = 34; // px – smallest it shrinks to before being shortened with …
const INK = '#000000'; // pure black: the name on a saved QR picture must read as black

/** Shortens text to its first n letters as the reader sees them (a Tamil letter + its vowel sign stay together). */
const graphemes = (t: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)].map((g) => g.segment);

/** Fits the name in maxW px: full size, else shrunk down to SMALL, else shortened with …. */
function fit(name: string, widthAtBig: (text: string) => number, maxW: number) {
  let text = name;
  const w = widthAtBig(text);
  if (w <= maxW) return { text, size: BIG };
  const size = Math.max(SMALL, Math.floor((BIG * maxW) / w));
  const k = size / BIG;
  if (w * k <= maxW) return { text, size };
  const g = graphemes(name);
  let keep = Math.max(1, Math.floor(g.length * (maxW / (w * k))));
  text = g.slice(0, keep).join('').trimEnd() + '…';
  while (keep > 1 && widthAtBig(text) * k > maxW) text = g.slice(0, --keep).join('').trimEnd() + '…';
  return { text, size };
}

/** Latin fallback when no font file can be loaded for HarfBuzz: SVG text (resvg needs the font files then). */
function latinBody(name: string, width: number, pad: number): string {
  const textEl = (text: string, size: number) =>
    `<text x="${width / 2}" y="${BASELINE}" text-anchor="middle" font-family="${LATIN_FAMILY}" font-size="${size}" font-weight="700" fill="${INK}" xml:space="preserve">${esc(text)}</text>`;
  const widthAtBig = (text: string) =>
    new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${STRIP_H}">${textEl(text, BIG)}</svg>`, { font: LATIN_FONT }).getBBox()?.width ?? text.length * BIG * 0.6;
  const { text, size } = fit(name, widthAtBig, width - pad * 2);
  return textEl(text, size);
}

// ---- HarfBuzz (names in Indian scripts) ----
type Hb = { font: Font; upem: number };
const hbFonts = new Map<string, Hb | null>();
function hbLoad(file: string, index = 0): Hb | null {
  const key = `${file}#${index}`;
  if (!hbFonts.has(key)) {
    try {
      const face = new Face(new Blob(fs.readFileSync(file)), index);
      hbFonts.set(key, { font: new Font(face), upem: face.upem });
    } catch {
      hbFonts.set(key, null);
    }
  }
  return hbFonts.get(key)!;
}
const hbLatin = (bold = true) => (bold ? LATIN_HB : LATIN_HB_REGULAR).filter(([f]) => fs.existsSync(f)).map(([f, i]) => hbLoad(f, i)).find(Boolean) ?? null;
const hbScript = (x: (typeof SCRIPTS)[number]) => existing(x.files).map((f) => hbLoad(f)).find(Boolean) ?? null;

/** A letter's outline, made once per font and kept (every name reuses the same few hundred letters). */
const pathCache = new Map<Hb, Map<number, string>>();
function glyphPath(hb: Hb, gid: number): string {
  let m = pathCache.get(hb);
  if (!m) pathCache.set(hb, (m = new Map()));
  let d = m.get(gid);
  if (d === undefined) m.set(gid, (d = hb.font.glyphToPath(gid) ?? ''));
  return d;
}

type Glyph = { hb: Hb; gid: number; adv: number; dx: number; dy: number }; // advances/offsets in em (1 = font size)
/** Shapes the text, one run per script, each with its own font. null = a script in it has no font. */
function shapeName(text: string, bold = true): Glyph[] | null {
  const latin = hbLatin(bold);
  const runs: { hb: Hb; text: string }[] = [];
  for (const ch of text) {
    const x = SCRIPTS.find((s) => s.re.test(ch));
    const hb = x ? hbScript(x) : latin;
    if (!hb) return null;
    const last = runs[runs.length - 1];
    // spaces, punctuation and joiners stay with the run they are in, so a word is shaped as one piece
    if (last && (last.hb === hb || /[\s\p{P}\p{M}‌‍]/u.test(ch))) last.text += ch;
    else runs.push({ hb, text: ch });
  }
  const out: Glyph[] = [];
  for (const r of runs) {
    const buf = new HbBuffer();
    buf.addText(r.text);
    buf.guessSegmentProperties();
    shape(r.hb.font, buf);
    for (const g of buf.getGlyphInfosAndPositions()) {
      out.push({ hb: r.hb, gid: g.codepoint, adv: (g.xAdvance ?? 0) / r.hb.upem, dx: (g.xOffset ?? 0) / r.hb.upem, dy: (g.yOffset ?? 0) / r.hb.upem });
    }
  }
  return out;
}
const emWidth = (glyphs: Glyph[]) => glyphs.reduce((w, g) => w + g.adv, 0);
/**
 * Width of Latin text in Helvetica, in em (× font size), measured with HarfBuzz – microseconds, with the font loaded
 * once (measuring with the renderer loads the font files every time: ≈ 20 ms). null = not plain Latin / no font.
 */
export function latinWidthEm(text: string, bold: boolean): number | null {
  if (SCRIPTS.some((x) => x.re.test(text))) return null;
  const hb = hbLatin(bold);
  if (!hb) return null;
  const g = shapeName(text, bold);
  return g ? emWidth(g) : null;
}

/** The name shaped by HarfBuzz, as glyph outlines (SVG). null = no font for a script in it. */
function shapedBody(name: string, width: number, pad: number): string | null {
  const cache = new Map<string, Glyph[] | null>();
  const glyphsOf = (t: string) => { if (!cache.has(t)) cache.set(t, shapeName(t)); return cache.get(t)!; };
  if (!glyphsOf(name)) return null;
  const { text, size } = fit(name, (t) => emWidth(glyphsOf(t) ?? []) * BIG, width - pad * 2);
  const glyphs = glyphsOf(text);
  if (!glyphs) return null;
  let x = (width - emWidth(glyphs) * size) / 2;
  let paths = '';
  for (const g of glyphs) {
    const d = glyphPath(g.hb, g.gid);
    if (d) {
      const k = size / g.hb.upem;
      paths += `<path transform="translate(${(x + g.dx * size).toFixed(2)} ${(BASELINE - g.dy * size).toFixed(2)}) scale(${k.toFixed(5)} ${(-k).toFixed(5)})" d="${d}"/>`;
    }
    x += g.adv * size;
  }
  return `<g fill="${INK}">${paths}</g>`;
}

const BAR_OPTS = {
  bcid: 'qrcode', scale: 4,
  includetext: true, textxalign: 'center', textsize: 12,
  backgroundcolor: 'FFFFFF', paddingwidth: 24, paddingheight: 18,
} as const;
const CUT = 0; // a QR code needs its full quiet zone on every side – nothing is cropped
const CODE_H = 64; // band under the QR for the code text (RUN-XXXXXX-SWADESHI), as shown on screen

/**
 * QR code as a white-background PNG (the runner's "Save QR picture"): name above, QR, code below –
 * exactly as the runner sees it on their page. The QR encodes the runner's code string
 * (e.g. RUN-7K3QX9MP), exactly what the scanner resolves.
 *
 * Built as one SVG – the QR from bwip-js, the name as glyph outlines from HarfBuzz, the code as
 * SVG text (bwip ignores includetext for QR codes) – and turned into a PNG by resvg on a
 * background thread, so drawing it never holds up check-in scans (~10 ms of main-thread work).
 */
export async function barcodePicture(barcode: string, name = ''): Promise<Buffer> {
  const bars = bwipjs.toSVG({ ...BAR_OPTS, text: barcode } as Parameters<typeof bwipjs.toSVG>[0]);
  const [, w, h] = bars.match(/viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/)!.map(Number);
  const inner = bars.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 80);
  let top = clean ? shapedBody(clean, w, 48) : null;
  if (clean && top === null && !SCRIPTS.some((x) => x.re.test(clean))) top = latinBody(clean, w, 48);
  // LATIN_FONT carries the bundled Inter fallback, so the code text renders on hosted containers too.
  const font: ResvgRenderOptions['font'] = LATIN_FONT;
  const qrY = top ? STRIP_H - CUT : 0;
  const H = qrY + h + CODE_H;
  // shrink the code text to fit the width (a long RUN-…-SWADESHI at 34px overflows the canvas)
  const codeEl = (size: number) => `<text x="${w / 2}" y="${qrY + h + 44}" text-anchor="middle" font-family="Inter, ui-monospace, Menlo, Consolas, monospace" font-size="${size}" font-weight="700" fill="${INK}" xml:space="preserve">${esc(barcode)}</text>`;
  let codeSize = 34;
  const codeWidth = (size: number) => new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${CODE_H}">${codeEl(size)}</svg>`, { font }).getBBox()?.width ?? w;
  while (codeSize > 14 && codeWidth(codeSize) > w - 24) codeSize -= 2;
  const codeText = codeEl(codeSize);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${H}" viewBox="0 0 ${w} ${H}">`
    + `<rect width="${w}" height="${H}" fill="#ffffff"/>`
    + `<svg x="0" y="${qrY}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`
    + (top ? `<rect width="${w}" height="${STRIP_H}" fill="#fff"/>${top}` : '')
    + codeText
    + '</svg>';
  return (await renderAsync(svg, { background: 'white', font })).asPng();
}

/**
 * Any text (any of the supported scripts) as SVG glyph outlines – for the bib and certificate pictures.
 * Shrinks to fit maxWidth. null when a script in it has no font (the caller then uses SVG text).
 */
export function shapedText(text: string, o: { x: number; y: number; size: number; anchor?: 'start' | 'middle' | 'end'; fill?: string; bold?: boolean; maxWidth?: number }): string | null {
  const glyphs = shapeName(text, o.bold !== false);
  if (!glyphs) return null;
  const em = emWidth(glyphs);
  const size = o.maxWidth && em * o.size > o.maxWidth ? o.maxWidth / em : o.size;
  const w = em * size;
  let x = o.anchor === 'middle' ? o.x - w / 2 : o.anchor === 'end' ? o.x - w : o.x;
  let paths = '';
  for (const g of glyphs) {
    const d = glyphPath(g.hb, g.gid);
    if (d) {
      const k = size / g.hb.upem;
      paths += `<path transform="translate(${(x + g.dx * size).toFixed(2)} ${(o.y - g.dy * size).toFixed(2)}) scale(${k.toFixed(5)} ${(-k).toFixed(5)})" d="${d}"/>`;
    }
    x += g.adv * size;
  }
  return `<g fill="${o.fill ?? INK}">${paths}</g>`;
}
/** Plain SVG text fallback (Latin fonts loaded by the renderer). */
export function svgText(text: string, o: { x: number; y: number; size: number; anchor?: 'start' | 'middle' | 'end'; fill?: string; bold?: boolean }): string {
  return `<text x="${o.x}" y="${o.y}" text-anchor="${o.anchor ?? 'start'}" font-family="${LATIN_FAMILY}" font-size="${o.size}" font-weight="${o.bold === false ? 400 : 700}" fill="${o.fill ?? INK}" xml:space="preserve">${esc(text)}</text>`;
}
export const LATIN_RENDER_FONT = LATIN_FONT;
export { esc as escapeXml };
