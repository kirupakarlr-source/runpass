import { DRAWINGS, drawingOf, type DrawingId } from './certDrawings.ts';
import { CERT_FONTS, type CertFont, type Glyph, type TextEngine } from './certText.ts';
import type { HAlign, TemplateImage } from './print.ts';

/**
 * The certificate: a sheet of paper with parts on it – words, drawings, pictures and lines – each of which can be
 * changed, moved or removed (Admin → Certificate). The same code draws it in the editor, for the runner's page, for the
 * download and for the printer, so all of them look alike. All lengths are millimetres on the paper.
 */

/** '#rrggbb', or 'p0' … 'p5': one of the certificate's own colours. Changing that one changes every part that uses it. */
export type Colour = string;

interface PartBase {
  id: string;
  x: number; // left edge of the part's box
  y: number; // top edge
  w: number;
  turn?: number; // degrees, clockwise around its middle
  locked?: boolean; // the background: a click goes through to what is on top
}
export interface TextPart extends PartBase {
  type: 'text';
  text: string; // may hold {name}, {bib} … (CERT_DETAILS) and line breaks
  font: CertFont;
  size: number; // pt
  bold?: boolean;
  italic?: boolean;
  caps?: boolean; // ALL IN CAPITALS
  colour: Colour;
  align: HAlign;
  spacing?: number; // between letters, in hundredths of the size
  line?: number; // line height (1.2 = normal)
  /** One line that gets smaller when it is too long (names), instead of going on in a second line. */
  oneLine?: boolean;
}
export interface PicturePart extends PartBase { type: 'picture'; h: number; image?: TemplateImage; fit?: 'contain' | 'cover' | 'fill'; hint?: string /* what belongs here, shown in the editor only */ }
export interface DrawingPart extends PartBase { type: 'drawing'; h: number; drawing: DrawingId; colours: Colour[]; see?: number /* 5–100 %: how strong it is drawn */; flip?: boolean /* mirrored */ }
export interface LinePart extends PartBase { type: 'line'; thick: number; colour: Colour; dashed?: boolean }
export type Part = TextPart | PicturePart | DrawingPart | LinePart;

export interface CertificateDesign {
  v: 1;
  sample?: string; // the sample it started from
  w: number; // the paper
  h: number;
  paper: Colour;
  palette: string[];
  parts: Part[]; // from the bottom to the top
}

/** What a certificate can say about the runner and the run. '' = not known (yet). */
export type CertValues = Record<CertDetail, string>;
export type CertDetail = 'name' | 'bib' | 'runtime' | 'finish' | 'age' | 'gender' | 'date' | 'event' | 'distance' | 'place';
export const CERT_DETAILS: { key: CertDetail; label: string; example: string; everyone?: boolean }[] = [
  { key: 'name', label: 'Name', example: 'Meenakshi Sundaram' },
  { key: 'bib', label: 'Bib number', example: '1016' },
  { key: 'runtime', label: 'Run time', example: '42 min' },
  { key: 'finish', label: 'Finish time', example: '6:42 am' },
  { key: 'date', label: 'Date of the run', example: '12 January 2027' },
  { key: 'distance', label: 'Distance', example: '5 km', everyone: true },
  { key: 'event', label: 'Name of the run', example: 'Swadeshi Run', everyone: true },
  { key: 'place', label: 'Place', example: 'Gandhi Stadium, Salem', everyone: true },
  { key: 'age', label: 'Age', example: '34' },
  { key: 'gender', label: 'Male / Female', example: 'Female' },
];
const DETAIL = new RegExp(`\\{(${CERT_DETAILS.map((d) => d.key).join('|')})\\}`, 'g');
const EVERYONE = new Set(CERT_DETAILS.filter((d) => d.everyone).map((d) => d.key));

/** The words with the details filled in. null = it is about details nobody knows for this runner, so it is left out. */
export function fillDetails(text: string, values: CertValues): string | null {
  const asked = [...text.matchAll(DETAIL)].map((m) => values[m[1] as CertDetail]);
  if (asked.length && asked.every((v) => !v)) return null;
  return text.replace(DETAIL, (_m, k: CertDetail) => values[k] ?? '');
}
/** Different on every runner's certificate? (The rest is drawn once for everybody.) */
export const isPersonal = (p: Part) => p.type === 'text' && [...p.text.matchAll(DETAIL)].some((m) => !EVERYONE.has(m[1] as CertDetail));

// ---------- drawing ----------
const PT = 25.4 / 72; // mm per point
const n = (x: number) => String(Math.round(x * 1000) / 1000);
export const colourOf = (c: Colour, d: Pick<CertificateDesign, 'palette'>) => (/^p\d$/.test(c) ? d.palette[Number(c[1])] ?? '#000000' : c);

interface TextLine { glyphs: Glyph[]; x: number; y: number; w: number } // y = the line the letters stand on
interface TextLayout { size: number; lines: TextLine[]; h: number; gap: number }

/** Where every letter of a text goes. */
function layoutText(p: TextPart, text: string, engine: TextEngine): TextLayout {
  const full = p.size * PT, gap = (p.spacing ?? 0) / 100, lead = p.line ?? 1.2;
  const shape = (t: string) => { const s = engine.shape(t, p.font, p.bold, p.italic); return { glyphs: s.glyphs, em: s.width + gap * Math.max(0, s.glyphs.length - 1) }; };
  const words = (p.caps ? text.toLocaleUpperCase('en-IN') : text).split('\n').map((l) => l.replace(/\s+/g, ' ').trim());
  // too wide even so (one line, or a single long word): everything a little smaller
  const widest = Math.max(0, ...words.flatMap((l) => (p.oneLine ? [l] : l.split(' '))).map((t) => shape(t).em));
  const size = widest * full > p.w && widest > 0 ? Math.max(4 * PT, p.w / widest) : full;
  const room = p.w / size + 1e-6;
  const rows: { glyphs: Glyph[]; em: number }[] = [];
  for (const l of words) {
    if (p.oneLine) { rows.push(shape(l)); continue; }
    let row = '';
    for (const word of l.split(' ')) {
      const next = row ? `${row} ${word}` : word;
      if (row && shape(next).em > room) { rows.push(shape(row)); row = word; } else row = next;
    }
    rows.push(shape(row));
  }
  const step = (p.oneLine ? full : size) * lead; // a name that shrinks stays on its line
  return {
    size, gap, h: step * rows.length,
    lines: rows.map((r, i) => {
      const w = r.em * size;
      return { glyphs: r.glyphs, w, x: p.align === 'left' ? p.x : p.align === 'right' ? p.x + p.w - w : p.x + (p.w - w) / 2, y: p.y + i * step + step / 2 + size * 0.36 };
    }),
  };
}

const turned = (svg: string, p: PartBase, h: number) => (p.turn ? `<g transform="rotate(${n(p.turn)} ${n(p.x + p.w / 2)} ${n(p.y + h / 2)})">${svg}</g>` : svg);
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface DrawOptions {
  /** 'shared' = what is the same for every runner · 'personal' = only this runner's words (always on top) */
  layer?: 'all' | 'shared' | 'personal';
  /** The address (or data: URL) of a picture; undefined = not there. */
  picture: (image: TemplateImage) => string | undefined;
  /** In the editor: show where a picture still has to be chosen. */
  empty?: boolean;
  /** Several certificates on one web page: each needs its own letter shapes. */
  prefix?: string;
  /** false = only the parts, without the sheet of paper under them. */
  sheet?: boolean;
}

/** The parts as SVG, in millimetres (without the <svg> around them). */
export function certificateBody(d: CertificateDesign, values: CertValues, engine: TextEngine, o: DrawOptions): string {
  const layer = o.layer ?? 'all', letters = new Map<string, string>(), pre = o.prefix ?? 'c';
  const letter = (g: Glyph) => { const k = `${g.file}#${g.gid}`; let id = letters.get(k); if (id === undefined) letters.set(k, (id = engine.outline(g.file, g.gid) ? `${pre}${letters.size.toString(36)}` : '')); return id; };
  const col = (c: Colour) => colourOf(c, d);
  const draw = (p: Part): string => {
    if (p.type === 'text') {
      const text = fillDetails(p.text, values);
      if (!text?.trim()) return '';
      const t = layoutText(p, text, engine);
      let uses = '';
      for (const l of t.lines) {
        let x = l.x;
        for (const g of l.glyphs) {
          const id = letter(g), k = t.size / engine.upem(g.file);
          if (id) uses += `<use href="#${id}" transform="matrix(${k.toFixed(6)} 0 ${g.slant ? (k * 0.21).toFixed(6) : 0} ${(-k).toFixed(6)} ${n(x + g.dx * t.size)} ${n(l.y - g.dy * t.size)})"/>`;
          x += (g.adv + t.gap) * t.size;
        }
      }
      return turned(`<g fill="${col(p.colour)}">${uses}</g>`, p, t.h);
    }
    if (p.type === 'line') return turned(`<path d="M${n(p.x)} ${n(p.y)}H${n(p.x + p.w)}" stroke="${col(p.colour)}" stroke-width="${n(p.thick)}"${p.dashed ? ` stroke-dasharray="${n(p.thick * 4)} ${n(p.thick * 3)}"` : ''}/>`, p, 0);
    if (p.type === 'drawing') return turned(`<g transform="${p.flip ? `translate(${n(p.x + p.w)} ${n(p.y)}) scale(-1 1)` : `translate(${n(p.x)} ${n(p.y)})`}"${p.see !== undefined && p.see < 100 ? ` opacity="${p.see / 100}"` : ''}>${drawingOf(p.drawing).draw(p.w, p.h, drawingOf(p.drawing).defaults.map((c, i) => col(p.colours[i] ?? c)))}</g>`, p, p.h);
    const href = p.image && o.picture(p.image);
    if (href) return turned(`<image href="${escape(href)}" x="${n(p.x)}" y="${n(p.y)}" width="${n(p.w)}" height="${n(p.h)}" preserveAspectRatio="${p.fit === 'fill' ? 'none' : p.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'}"/>`, p, p.h);
    const hint = o.empty ? engine.shape(p.hint || 'Picture', 'modern', true) : null, fs = Math.min(p.h * 0.34, (p.w * 0.8) / Math.max(1, hint?.width ?? 1)), y0 = p.y + p.h / 2 + fs * 0.33;
    let hx = p.x + (p.w - (hint?.width ?? 0) * fs) / 2;
    const words = hint?.glyphs.map((g) => { const id = letter(g), k = fs / engine.upem(g.file), at = hx; hx += g.adv * fs; return id ? `<use href="#${id}" transform="matrix(${k.toFixed(6)} 0 0 ${(-k).toFixed(6)} ${n(at)} ${n(y0)})"/>` : ''; }).join('') ?? '';
    return o.empty ? turned(`<g fill="#5a6390">${words}</g><rect x="${n(p.x)}" y="${n(p.y)}" width="${n(p.w)}" height="${n(p.h)}" rx="1.5" fill="#8f97bd" fill-opacity="0.14" stroke="#5a6390" stroke-width="0.4" stroke-dasharray="2 1.5"/>`, p, p.h) : '';
  };
  const shared = layer === 'personal' ? '' : `${o.sheet === false ? '' : `<rect width="${n(d.w)}" height="${n(d.h)}" fill="${col(d.paper)}"/>`}${d.parts.filter((p) => !isPersonal(p)).map(draw).join('')}`;
  const own = layer === 'shared' ? '' : d.parts.filter(isPersonal).map(draw).join('');
  const defs = [...letters].filter(([, id]) => id).map(([k, id]) => { const at = k.lastIndexOf('#'); return `<path id="${id}" d="${engine.outline(k.slice(0, at), Number(k.slice(at + 1)))}"/>`; }).join('');
  return `<defs>${defs}</defs>${shared}${own}`;
}
export const certificateSvg = (d: CertificateDesign, values: CertValues, engine: TextEngine, o: DrawOptions) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(d.w)} ${n(d.h)}" width="${n(d.w)}mm" height="${n(d.h)}mm">${certificateBody(d, values, engine, o)}</svg>`;

/** The box of a part (words can be several lines high) and, inside it, from where to where there is really something. */
export function partBox(p: Part, values: CertValues, engine: TextEngine): { x: number; y: number; w: number; h: number; inkX: number; inkW: number } {
  if (p.type === 'line') return { x: p.x, y: p.y - p.thick / 2, w: p.w, h: p.thick, inkX: p.x, inkW: p.w };
  if (p.type !== 'text') return { x: p.x, y: p.y, w: p.w, h: p.h, inkX: p.x, inkW: p.w };
  const text = fillDetails(p.text, values), t = layoutText(p, text?.trim() ? text : p.text.trim() ? p.text : '…', engine);
  const from = Math.min(...t.lines.map((l) => l.x)), to = Math.max(...t.lines.map((l) => l.x + l.w));
  return { x: p.x, y: p.y, w: p.w, h: t.h, inkX: from, inkW: Math.max(2, to - from) };
}
/** Bottom to top, as they are drawn: a runner's own words are always above the rest. */
export const drawnOrder = (parts: Part[]) => [...parts.filter((p) => !isPersonal(p)), ...parts.filter(isPersonal)];

// ---------- another paper ----------
export const CERT_PAPERS = [{ id: 'a4', label: 'A4', w: 297, h: 210 }, { id: 'a3', label: 'A3', w: 420, h: 297 }, { id: 'a5', label: 'A5', w: 210, h: 148 }, { id: 'letter', label: 'US Letter', w: 279.4, h: 215.9 }] as const;
const r2 = (x: number) => Math.round(x * 100) / 100;
/** Moves everything onto a sheet of another size: positions follow the paper, letters and pictures keep their shape. */
export function onPaper(d: CertificateDesign, w: number, h: number): CertificateDesign {
  if (w === d.w && h === d.h) return d;
  const fx = w / d.w, fy = h / d.h, f = Math.min(fx, fy);
  return {
    ...d, w, h,
    parts: d.parts.map((p) => {
      const wide = p.type === 'drawing' && !drawingOf(p.drawing).ratio, keep = (p.type === 'drawing' && !wide) || (p.type === 'picture' && !p.locked);
      const pw = keep ? p.w * f : p.w * fx, base = { ...p, x: r2(p.x * fx + (p.w * fx - pw) / 2), y: r2(p.y * fy), w: r2(pw) };
      if (p.type === 'text') return { ...base, size: Math.max(4, Math.round(p.size * f * 10) / 10) } as Part;
      if (p.type === 'line') return { ...base, thick: r2(Math.max(0.05, p.thick * f)) } as Part;
      return { ...base, h: r2(p.h * (keep ? f : fy)) } as Part;
    }),
  };
}

// ---------- checking what comes from outside ----------
export const CERT_LIMITS = { parts: 80, text: 600, size: [4, 400], paper: [20, 600], pos: [-600, 1200] } as const;

/** A design as saved: only what is known, everything within its limits. */
export function parseCertificate(raw: unknown): { design: CertificateDesign } | { error: string } {
  const x = raw as Partial<CertificateDesign> | null;
  if (!x || typeof x !== 'object' || !Array.isArray(x.parts)) return { error: 'Not a certificate' };
  if (x.parts.length > CERT_LIMITS.parts) return { error: `Up to ${CERT_LIMITS.parts} parts on one certificate` };
  const hex = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const colour = (v: unknown, dflt = '#000000'): Colour => (hex(v) || (typeof v === 'string' && /^p[0-5]$/.test(v)) ? (v as string) : dflt);
  const num = (v: unknown, lo: number, hi: number, dflt: number) => { const q = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(q) ? dflt : r2(Math.min(hi, Math.max(lo, q))); };
  const w = num(x.w, ...CERT_LIMITS.paper, 297), h = num(x.h, ...CERT_LIMITS.paper, 210);
  const seen = new Set<string>(), parts: Part[] = [];
  for (const p of x.parts as unknown as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') return { error: 'A part of the certificate is damaged' };
    let id = String(p.id ?? '');
    if (!/^[\w-]{1,24}$/.test(id) || seen.has(id)) { let i = parts.length; while (seen.has(`part-${i}`)) i++; id = `part-${i}`; }
    seen.add(id);
    const turn = num(p.turn, -360, 360, 0);
    const base: PartBase = { id, x: num(p.x, ...CERT_LIMITS.pos, 0), y: num(p.y, ...CERT_LIMITS.pos, 0), w: num(p.w, 1, 1200, 50), ...(turn % 360 ? { turn } : {}), ...(p.locked ? { locked: true } : {}) };
    const high = () => num(p.h, 0.5, 1200, 20);
    if (p.type === 'text') {
      const font = Object.hasOwn(CERT_FONTS, String(p.font)) ? (p.font as CertFont) : 'classic';
      parts.push({
        ...base, type: 'text', font, text: String(p.text ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').slice(0, CERT_LIMITS.text), size: num(p.size, ...CERT_LIMITS.size, 14),
        ...(p.bold ? { bold: true } : {}), ...(p.italic ? { italic: true } : {}), ...(p.caps ? { caps: true } : {}), colour: colour(p.colour),
        align: ['left', 'center', 'right'].includes(String(p.align)) ? (p.align as HAlign) : 'center',
        ...(num(p.spacing, -10, 100, 0) ? { spacing: num(p.spacing, -10, 100, 0) } : {}), ...(p.line !== undefined ? { line: num(p.line, 0.7, 3, 1.2) } : {}), ...(p.oneLine ? { oneLine: true } : {}),
      });
    } else if (p.type === 'line') parts.push({ ...base, type: 'line', thick: num(p.thick, 0.05, 20, 0.4), colour: colour(p.colour), ...(p.dashed ? { dashed: true } : {}) });
    else if (p.type === 'drawing') {
      if (!Object.hasOwn(DRAWINGS, String(p.drawing))) return { error: 'Unknown drawing' };
      const drawing = p.drawing as DrawingId, given = Array.isArray(p.colours) ? p.colours : [], see = num(p.see, 5, 100, 100);
      parts.push({ ...base, type: 'drawing', h: high(), drawing, colours: drawingOf(drawing).defaults.map((c, i) => colour(given[i], c)), ...(see < 100 ? { see } : {}), ...(p.flip ? { flip: true } : {}) });
    } else if (p.type === 'picture') {
      const i = p.image as Partial<TemplateImage> | undefined;
      const image = i && typeof i.file === 'string' && /^[\w./-]{1,200}$/.test(i.file) && !i.file.includes('..') && (i.mime === 'image/png' || i.mime === 'image/jpeg')
        ? { file: i.file, ...(typeof i.url === 'string' && /^https:\/\/[^\s"'<>]{1,500}$/.test(i.url) ? { url: i.url } : {}), mime: i.mime, name: String(i.name ?? '').slice(0, 100), widthPx: num(i.widthPx, 1, 20000, 1), heightPx: num(i.heightPx, 1, 20000, 1), bytes: num(i.bytes, 0, 1e9, 0), uploadedAt: String(i.uploadedAt ?? '').slice(0, 40) }
        : undefined;
      parts.push({ ...base, type: 'picture', h: high(), ...(image ? { image } : {}), ...(p.fit === 'cover' || p.fit === 'fill' ? { fit: p.fit } : {}), ...(typeof p.hint === 'string' && p.hint.trim() ? { hint: p.hint.trim().slice(0, 30) } : {}) });
    } else return { error: 'Unknown part' };
  }
  const palette = (Array.isArray(x.palette) ? x.palette : []).filter(hex).slice(0, 6) as string[];
  return { design: { v: 1, ...(typeof x.sample === 'string' && /^[\w-]{1,20}$/.test(x.sample) ? { sample: x.sample } : {}), w, h, paper: colour(x.paper, '#ffffff'), palette: palette.length ? palette : ['#1f2a5a', '#e8772e'], parts } };
}
export const picturesOf = (d?: CertificateDesign): TemplateImage[] => (d?.parts ?? []).flatMap((p) => (p.type === 'picture' && p.image ? [p.image] : []));
