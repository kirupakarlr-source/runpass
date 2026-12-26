import type * as HarfBuzz from 'harfbuzzjs';

/**
 * Text on certificates, drawn as outlines by HarfBuzz – the text engine Chrome and Android use – with the same font
 * files on the server and in the editor. So the editor shows exactly what runners download and what is printed, every
 * width is known, and Tamil and Hindi letters are joined correctly (the picture renderer puts them in the wrong order).
 */
export interface FontFiles { regular: string; bold?: string; italic?: string; boldItalic?: string }
/** All free to use, print and pass on (SIL Open Font License; the licence texts are in server/fonts). */
export const CERT_FONTS = {
  classic: { label: 'Classic', regular: 'certificate/EBGaramond-Regular.ttf', bold: 'certificate/EBGaramond-Bold.ttf', italic: 'certificate/EBGaramond-Italic.ttf', boldItalic: 'certificate/EBGaramond-BoldItalic.ttf' },
  capitals: { label: 'Capitals', regular: 'certificate/Cinzel-Regular.ttf', bold: 'certificate/Cinzel-Bold.ttf' },
  modern: { label: 'Modern', regular: 'certificate/AnekLatin-Regular.ttf', bold: 'certificate/AnekLatin-Bold.ttf' },
  poster: { label: 'Poster', regular: 'certificate/AnekLatin-ExtraBold.ttf' },
  handwriting: { label: 'Handwriting', regular: 'GreatVibes-Regular.ttf' },
} satisfies Record<string, FontFiles & { label: string }>;
export type CertFont = keyof typeof CERT_FONTS;

/** Letters the chosen font does not have come from these. */
const SCRIPTS: { re: RegExp; files: FontFiles }[] = [
  { re: /[஀-௿]/, files: { regular: 'certificate/AnekTamil-Regular.ttf', bold: 'certificate/AnekTamil-Bold.ttf' } },
  { re: /[ऀ-ॿ]/, files: { regular: 'certificate/AnekDevanagari-Regular.ttf', bold: 'certificate/AnekDevanagari-Bold.ttf' } },
  { re: /[ഀ-ൿ]/, files: { regular: 'NotoSansMalayalam-Bold.ttf' } },
  { re: /[ఀ-౿]/, files: { regular: 'NotoSansTelugu-Bold.ttf' } },
  { re: /[ಀ-೿]/, files: { regular: 'NotoSansKannada-Bold.ttf' } },
];
const ANYTHING: FontFiles = { regular: 'Inter-Regular.ttf', bold: 'Inter-Bold.ttf' };
const JOINER = /[‌‍]/; // belongs to the letters around it

export const CERT_FONT_FILES = [...new Set([...Object.values(CERT_FONTS), ...SCRIPTS.map((s) => s.files), ANYTHING].flatMap((f: FontFiles) => [f.regular, f.bold, f.italic, f.boldItalic]).filter((f): f is string => !!f))];

export interface Glyph { file: string; gid: number; adv: number; dx: number; dy: number; slant: boolean } // in em (1 = the font size)
export interface Shaped { glyphs: Glyph[]; width: number } // em, without letter spacing
export interface TextEngine {
  shape(text: string, font: CertFont, bold?: boolean, italic?: boolean): Shaped;
  /** One letter's outline in the font's own units, and how many of them make 1 em. */
  outline(file: string, gid: number): string;
  upem(file: string): number;
  /** Font files that were needed but are not there yet (the editor fetches them and draws again). */
  missing(): string[];
}

type Face = { font: HarfBuzz.Font; upem: number; outlines: Map<number, string> };

export function textEngine(hb: typeof HarfBuzz, load: (file: string) => Uint8Array | undefined): TextEngine {
  const faces = new Map<string, Face>(), missing = new Set<string>(), shaped = new Map<string, Shaped>();
  const face = (file: string): Face | undefined => {
    let f = faces.get(file);
    if (f) return f;
    const bytes = load(file);
    if (!bytes) { missing.add(file); return undefined; }
    const hbFace = new hb.Face(new hb.Blob(bytes as Uint8Array<ArrayBuffer>), 0);
    f = { font: new hb.Font(hbFace), upem: hbFace.upem, outlines: new Map() };
    faces.set(file, f);
    missing.delete(file);
    shaped.clear(); // texts measured without it
    return f;
  };
  const has = (file: string, ch: string) => { const f = face(file); return !!f && !!f.font.nominalGlyph(ch.codePointAt(0)!); };

  function shape(text: string, font: CertFont, bold = false, italic = false): Shaped {
    const key = `${font}|${bold}|${italic}|${text}`;
    const known = shaped.get(key);
    if (known) return known;
    const own: FontFiles = CERT_FONTS[font];
    const pick = (f: FontFiles): { file: string; slant: boolean } => {
      const real = italic ? (bold ? f.boldItalic : f.italic) : undefined; // a real italic, else the upright letters leaning
      return { file: real ?? (bold ? f.bold : undefined) ?? f.regular, slant: italic && !real };
    };
    const mine = pick(own), any = pick(ANYTHING);
    const runs: { file: string; slant: boolean; text: string }[] = [];
    for (const ch of text) {
      const last = runs[runs.length - 1];
      if (last && JOINER.test(ch)) { last.text += ch; continue; }
      const script = SCRIPTS.find((s) => s.re.test(ch));
      const use = script ? pick(script.files) : ch === ' ' || has(mine.file, ch) || !has(any.file, ch) ? mine : any;
      if (last && last.file === use.file) last.text += ch; else runs.push({ ...use, text: ch });
    }
    const glyphs: Glyph[] = [];
    let whole = true;
    for (const r of runs) {
      const f = face(r.file);
      if (!f) { whole = false; continue; }
      const buf = new hb.Buffer();
      buf.addText(r.text);
      buf.guessSegmentProperties();
      hb.shape(f.font, buf);
      for (const g of buf.getGlyphInfosAndPositions()) glyphs.push({ file: r.file, slant: r.slant, gid: g.codepoint, adv: (g.xAdvance ?? 0) / f.upem, dx: (g.xOffset ?? 0) / f.upem, dy: (g.yOffset ?? 0) / f.upem });
    }
    const out = { glyphs, width: glyphs.reduce((w, g) => w + g.adv, 0) };
    if (whole) { if (shaped.size > 5000) shaped.clear(); shaped.set(key, out); }
    return out;
  }
  return {
    shape,
    outline(file, gid) {
      const f = face(file);
      if (!f) return '';
      let d = f.outlines.get(gid);
      if (d === undefined) f.outlines.set(gid, (d = f.font.glyphToPath(gid) ?? ''));
      return d;
    },
    upem: (file) => face(file)?.upem ?? 1000,
    missing: () => [...missing],
  };
}
