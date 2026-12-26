import type { DrawingId } from './certDrawings.ts';
import { onPaper, type CertificateDesign, type Colour, type DrawingPart, type LinePart, type Part, type PicturePart, type TextPart } from './certificate.ts';
import type { PaperLayout, PrintTemplate, TemplateImage } from './print.ts';

/**
 * Sample certificates for this run. Each is an ordinary design: every word, colour and drawing on it can be changed.
 *
 * What they are made of comes from the event: "Swadeshi" stands for things made at home – hand-woven cloth and the
 * spinning wheel; such runs are held around National Youth Day, Swami Vivekananda's birthday; Salem is known for its
 * white silk veshtis with a woven border, its hills and its mangoes; and kolams are drawn at every door there.
 */
export interface CertSample { id: string; label: string; about: string; build: (w: number, h: number) => CertificateDesign }

type Box = [x: number, y: number, w: number];
const text = (id: string, words: string, [x, y, w]: Box, size: number, o: Partial<TextPart> = {}): TextPart => ({ id, type: 'text', text: words, x, y, w, size, font: 'classic', colour: 'p0', align: 'center', ...o });
const art = (id: string, drawing: DrawingId, [x, y, w, h]: [number, number, number, number], colours: Colour[], o: Partial<DrawingPart> = {}): DrawingPart => ({ id, type: 'drawing', drawing, x, y, w, h, colours, ...o });
const rule = (id: string, [x, y, w]: Box, thick: number, colour: Colour, o: Partial<LinePart> = {}): LinePart => ({ id, type: 'line', x, y, w, thick, colour, ...o });
/** A place to sign: room for a picture of the signature, the line, and who signs. */
const sign = (id: string, who: string, [x, y, w]: Box, ink: Colour, size = 11): Part[] => [
  { id: `${id}-picture`, type: 'picture', x: x + w * 0.12, y: y - 16, w: w * 0.76, h: 14.5, hint: 'Signature' } satisfies PicturePart,
  rule(`${id}-line`, [x, y, w], 0.35, ink), text(`${id}-name`, who, [x, y + 1.2, w], size, { font: 'modern', colour: ink }),
];

/** Whole hundredths of a millimetre, as they are saved. */
const tidy = (p: Part): Part => ({ ...p, x: r2(p.x), y: r2(p.y), w: r2(p.w), ...('h' in p ? { h: r2(p.h) } : {}) });
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Every sample is drawn for A4, lying or standing, and then moved onto the paper that is wanted. */
const sample = (id: string, label: string, about: string, make: (W: number, H: number, tall: boolean) => Omit<CertificateDesign, 'v' | 'w' | 'h' | 'sample'>): CertSample => ({
  id, label, about,
  build: (w, h) => {
    const tall = h > w, [W, H] = tall ? [210, 297] : [297, 210], d = make(W, H, tall);
    return onPaper({ v: 1, sample: id, w: W, h: H, ...d, parts: d.parts.map(tidy) }, w, h);
  },
});

const FOR = 'for completing the {distance} run in Salem on {date}.';

export const CERT_SAMPLES: CertSample[] = [
  sample('handloom', 'Handloom', 'A woven border like the edge of a Salem silk veshti, with mangoes', (W, H, tall) => {
    const c = W / 2, y = (a: number, b: number) => (tall ? b : a), m = 34;
    return {
      paper: '#fffaf0', palette: ['#7b1e2b', '#d9a441', '#1f6b45', '#33201a'],
      parts: [
        art('frame', 'weave-frame', [0, 0, W, H], ['p0', 'p1', 'p2'], { locked: true }),
        art('mango-left', 'mango', [c - (tall ? 72 : 84), y(37, 47), 12.5, 16], ['p0', 'p1'], { flip: true }), art('mango-right', 'mango', [c + (tall ? 59.5 : 71.5), y(37, 47), 12.5, 16], ['p0', 'p1']),
        text('run', '{event} · Salem', [m, y(26, 33), W - 2 * m], 12.5, { font: 'modern', bold: true, caps: true, spacing: 12, colour: 'p2' }),
        text('title', 'Certificate', [c - 66, y(34, 43), 132], 42, { font: 'capitals', bold: true, spacing: 4, oneLine: true }),
        text('sub', 'of completion', [m, y(54, 64), W - 2 * m], 20, { italic: true, colour: 'p3' }),
        art('divider', 'divider', [c - 45, y(65, 80), 90, 4], ['p1']),
        text('to', 'This certificate is proudly presented to', [m, y(73, 96), W - 2 * m], 15, { colour: 'p3' }),
        text('name', '{name}', [m, y(80, 108), W - 2 * m], 52, { font: 'handwriting', oneLine: true }),
        rule('name-line', [c - 72, y(104, 134), 144], 0.4, 'p1'),
        text('for', FOR, [tall ? m : 50, y(108, 142), tall ? W - 2 * m : W - 100], 17, { colour: 'p3', line: 1.3 }),
        text('motto', 'Run for Swadeshi', [m, y(119, 164), W - 2 * m], 16, { italic: true, bold: true, colour: 'p2' }),
        text('bib', 'Bib number\n{bib}', [c - 42, y(140, 190), 40], 13, { font: 'modern', bold: true, line: 1.25 }), text('time', 'Run time\n{runtime}', [c + 2, y(140, 190), 40], 13, { font: 'modern', bold: true, line: 1.25 }),
        ...sign('left', 'Organiser', [tall ? 32 : 38, y(172, 251), tall ? 58 : 62], 'p3'), ...sign('right', 'Chief guest', [W - (tall ? 90 : 100), y(172, 251), tall ? 58 : 62], 'p3'),
      ],
    };
  }),
  sample('wheel', 'Spinning wheel', 'The wheel of the Swadeshi movement and words of Swami Vivekananda', (W, H, tall) => {
    const X = tall ? 26 : 114, wide = tall ? W - 52 : 166, align = tall ? 'center' as const : 'left' as const, Y = tall ? 87 : 0, end = tall ? 262 : 174;
    const panel: [number, number, number, number] = tall ? [0, 0, W, 86] : [0, 0, 92, H];
    return {
      paper: '#ffffff', palette: ['#1f2a5a', '#e8772e', '#2e7d4f', '#f7efe2'],
      parts: [
        art('panel', 'panel', panel, ['p3'], { locked: true }),
        ...(tall ? [art('band-1', 'panel', [0, 86, W, 2.4], ['p1'], { locked: true }), art('band-2', 'panel', [0, 90.8, W, 2.4], ['p2'], { locked: true })]
          : [art('band-1', 'panel', [92, 0, 2.4, H], ['p1'], { locked: true }), art('band-2', 'panel', [96.8, 0, 2.4, H], ['p2'], { locked: true })]),
        art('wheel', 'wheel', tall ? [22, 13, 72, 60] : [10, 38, 72, 60], ['p0', 'p1']),
        text('quote', '“Arise, awake, and stop not till the goal is reached.”', tall ? [108, 25, 80] : [11, 114, 70], 17, { italic: true, line: 1.25 }),
        text('quote-by', 'Swami Vivekananda', tall ? [108, 49, 80] : [11, 135, 70], 10.5, { font: 'modern', bold: true }),
        text('run', '{event} · Salem', [X, Y + 24, wide], 12.5, { font: 'modern', bold: true, caps: true, spacing: 10, colour: 'p2', align }),
        text('title', 'Certificate', [X, Y + 31, wide], 58, { bold: true, align, oneLine: true, line: 1.1 }),
        text('sub', 'of completion', [X, Y + 54, wide], 23, { italic: true, align }),
        text('to', 'Proudly presented to', [X, Y + 75, wide], 14.5, { align }),
        text('name', '{name}', [X, Y + 82, wide], 34, { bold: true, align, oneLine: true, colour: 'p0' }),
        rule('name-line', [X, Y + 98.5, wide], 0.8, 'p1'),
        text('for', FOR, [X, Y + 103, wide], 16, { align, line: 1.3 }),
        text('bib', 'Bib number\n{bib}', [X, Y + 122, 46], 13, { font: 'modern', bold: true, line: 1.25, align }), text('time', 'Run time\n{runtime}', [tall ? W - X - 46 : X + 50, Y + 122, 46], 13, { font: 'modern', bold: true, line: 1.25, align }),
        ...sign('left', 'Organiser', [X, end, tall ? 62 : 68], 'p0'), ...sign('right', 'Chief guest', [X + wide - (tall ? 62 : 68), end, tall ? 62 : 68], 'p0'),
      ],
    };
  }),
  sample('hills', 'Hills of Salem', 'Sunrise over the hills, runners of every age, bold letters', (W, H, tall) => {
    const c = W / 2, low = tall ? 186 : 122, y = (a: number, b: number) => (tall ? b : a), m = 20, side = tall ? 56 : 62;
    return {
      paper: '#fff8e8', palette: ['#222f8a', '#ffb81f', '#141a3c', '#5a68cf'],
      parts: [
        art('hills', 'hills', [0, low, W, H - low], ['p1', '#aab4ef', 'p3', 'p0'], { locked: true }),
        art('runners', 'runners', tall ? [40, 234, 107, 39] : [92, 164, 82.5, 30], ['#ffffff', 'p1']),
        text('title', 'Finisher', [m, y(9, 17), W - 2 * m], tall ? 64 : 58, { font: 'poster', caps: true, spacing: 2, oneLine: true, line: 1.1 }),
        text('sub', '{event} · Salem', [m, y(33, 45), W - 2 * m], 15, { font: 'modern', bold: true, spacing: 4, colour: 'p2' }),
        text('to', 'This is to certify that', [m, y(46, 66), W - 2 * m], 14, { font: 'modern', colour: 'p2' }),
        text('name', '{name}', [m, y(52, 74), W - 2 * m], 38, { font: 'poster', oneLine: true }),
        text('for', 'finished the {distance} run on {date}.', [m, y(70, 95), W - 2 * m], 16, { font: 'modern', colour: 'p2', line: 1.3 }),
        text('bib', 'Bib number\n{bib}', [c - 42, y(86, 116), 40], 14, { font: 'poster', line: 1.2, colour: 'p2' }), text('time', 'Run time\n{runtime}', [c + 2, y(86, 116), 40], 14, { font: 'poster', line: 1.2, colour: 'p2' }),
        ...sign('left', 'Organiser', [tall ? 28 : 24, y(108, 164), side], 'p2'), ...sign('right', 'Chief guest', [W - (tall ? 28 : 24) - side, y(108, 164), side], 'p2'),
      ],
    };
  }),
  sample('kolam', 'Kolam', 'Hand-drawn lines of a kolam, with Tamil and English words', (W, H, tall) => {
    const c = W / 2, y = (a: number, b: number) => (tall ? b : a), m = 36;
    return {
      paper: '#fffdf6', palette: ['#a63d1e', '#3b1f14', '#c8962e'],
      parts: [
        art('frame', 'kolam-frame', [0, 0, W, H], ['p0', 'p1'], { locked: true }),
        text('title-tamil', 'சான்றிதழ்', [m + 14, y(26, 40), W - 2 * m - 28], 28, { font: 'modern', bold: true, line: 1.3 }),
        text('title', 'Certificate of Completion', [m, y(40, 57), W - 2 * m], tall ? 28 : 33, { bold: true, colour: 'p1', oneLine: true }),
        text('run', '{event} · சுதேசி ஓட்டம், சேலம்', [m, y(55, 73), W - 2 * m], 13, { font: 'modern', colour: 'p1' }),
        text('to', 'This certificate is presented to', [m, y(70, 100), W - 2 * m], 15, { italic: true, colour: 'p1' }),
        text('name', '{name}', [m, y(77, 112), W - 2 * m], 52, { font: 'handwriting', oneLine: true }),
        art('divider', 'divider', [c - 55, y(100, 138), 110, 4], ['p2']),
        text('for', FOR, [tall ? m : 52, y(107, 149), tall ? W - 2 * m : W - 104], 17, { colour: 'p1', line: 1.3 }),
        art('kolam', 'kolam', [c - (tall ? 21 : 17), y(126, 184), tall ? 42 : 34, tall ? 42 : 34], ['p0', 'p1']),
        text('bib', 'Bib number\n{bib}', [tall ? c - 54 : c - 78, y(137, 199), tall ? 32 : 52], 13, { font: 'modern', bold: true, colour: 'p1', line: 1.25 }), text('time', 'Run time\n{runtime}', [tall ? c + 22 : c + 26, y(137, 199), tall ? 32 : 52], 13, { font: 'modern', bold: true, colour: 'p1', line: 1.25 }),
        ...sign('left', 'Organiser', [tall ? 36 : 44, y(176, 255), tall ? 56 : 62], 'p1'), ...sign('right', 'Chief guest', [W - (tall ? 92 : 106), y(176, 255), tall ? 56 : 62], 'p1'),
      ],
    };
  }),
  sample('bib', 'Race bib', 'Like the race pass: indigo cloth, a yellow stitch and big numbers', (W, H, tall) => {
    const c = W / 2, y = (a: number, b: number) => (tall ? b : a), m = 30;
    return {
      paper: '#ffffff', palette: ['#222f8a', '#ffb81f', '#141a3c', '#eef1ff'],
      parts: [
        art('frame', 'bib-frame', [0, 0, W, H], ['p0', 'p1', '#ffffff'], { locked: true }),
        text('run', '{event} · Salem', [m + 10, y(24, 30), W - 2 * m - 20], 21, { font: 'modern', bold: true, oneLine: true }),
        text('distance', '{distance}', [m, y(33, 44), W - 2 * m], tall ? 118 : 104, { font: 'poster', caps: true, colour: 'p2', oneLine: true, line: 1 }),
        rule('stitch', [c - (tall ? 70 : 105), y(77, 96), tall ? 140 : 210], 1.1, 'p1', { dashed: true }),
        text('to', 'Finished by', [m, y(83, 108), W - 2 * m], 14.5, { font: 'modern', colour: 'p2' }),
        text('name', '{name}', [m, y(89, 117), W - 2 * m], 42, { font: 'poster', oneLine: true }),
        text('for', 'on {date}', [m, y(108, 140), W - 2 * m], 16, { font: 'modern', colour: 'p2' }),
        art('runners', 'runners', [c - 38.5, y(122, 158), 77, 28], ['p0', 'p1']),
        text('bib', 'Bib number\n{bib}', tall ? [c - 72, 204, 60] : [m + 10, 128, 54], 16, { font: 'poster', line: 1.2 }), text('time', 'Run time\n{runtime}', tall ? [c + 12, 204, 60] : [W - m - 64, 128, 54], 16, { font: 'poster', line: 1.2 }),
        ...sign('left', 'Organiser', [tall ? 34 : 44, y(177, 256), tall ? 60 : 66], 'p2'), ...sign('right', 'Chief guest', [W - (tall ? 94 : 110), y(177, 256), tall ? 60 : 66], 'p2'),
      ],
    };
  }),
  sample('classic', 'Classic gold', 'Formal: a fine gold line, laurel, medal and Roman capitals', (W, H, tall) => {
    const c = W / 2, y = (a: number, b: number) => (tall ? b : a), m = 32;
    return {
      paper: '#ffffff', palette: ['#b8862b', '#1f2a5a', '#7b1e2b'],
      parts: [
        art('frame', 'gold-frame', [0, 0, W, H], ['p0', 'p1'], { locked: true }),
        art('laurel', 'laurel', [c - 23, y(17, 27), 46, 42.6], ['p0']),
        text('distance', '{distance}', [c - 13, y(31, 41), 26], 19, { font: 'capitals', bold: true, colour: 'p1', oneLine: true }),
        text('title', 'Certificate', [m, y(60, 76), W - 2 * m], tall ? 38 : 40, { font: 'capitals', bold: true, spacing: 8, colour: 'p1', oneLine: true }),
        text('sub', '{event} · Salem', [m, y(78, 96), W - 2 * m], 14, { font: 'capitals', spacing: 6, colour: 'p1' }),
        text('to', 'This is to certify that', [m, y(91, 118), W - 2 * m], 15.5, { italic: true, colour: 'p1' }),
        text('name', '{name}', [m, y(98, 129), W - 2 * m], 38, { bold: true, italic: true, colour: 'p2', oneLine: true }),
        rule('name-line', [c - 75, y(116.5, 149), 150], 0.4, 'p0'),
        text('for', 'has successfully completed the {distance} run in Salem on {date}.', [tall ? 27 : 48, y(120, 155), tall ? W - 54 : W - 96], tall ? 15.5 : 16.5, { colour: 'p1', line: 1.3 }),
        text('bib', 'Bib number {bib}', [c - 72, y(133, 180), 66], 13, { bold: true, colour: 'p1' }), text('time', 'Run time {runtime}', [c + 6, y(133, 180), 66], 13, { bold: true, colour: 'p1' }),
        art('medal', 'medal', [c - 12.5, y(150, 214), 25, 34.7], ['p0', 'p2', '#ffffff']),
        ...sign('left', 'Organiser', [tall ? 34 : 38, y(176, 254), tall ? 56 : 64], 'p1'), ...sign('right', 'Chief guest', [W - (tall ? 90 : 102), y(176, 254), tall ? 56 : 64], 'p1'),
      ],
    };
  }),
];
export const sampleById = (id?: string) => CERT_SAMPLES.find((s) => s.id === id);

/** White paper with the runner's name on it: for starting from nothing, or on one's own picture. */
export function plainDesign(w: number, h: number, picture?: TemplateImage): CertificateDesign {
  const m = w * 0.1, s = Math.min(w, h) / 210;
  return {
    v: 1, w, h, paper: '#ffffff', palette: ['#1f2a5a', '#7b1e2b', '#b8862b'],
    parts: [
      ...(picture ? [{ id: 'background', type: 'picture', x: 0, y: 0, w, h, image: picture, fit: 'fill', locked: true } satisfies PicturePart] : []),
      text('name', '{name}', [m, h * 0.42, w - 2 * m], Math.round(50 * s), { font: 'handwriting', oneLine: true }),
      ...(picture ? [] : [text('title', 'Certificate', [m, h * 0.18, w - 2 * m], Math.round(44 * s), { bold: true }), text('for', FOR, [m, h * 0.6, w - 2 * m], Math.round(17 * s))]),
    ].map(tidy),
  };
}

/** The design made earlier in Printer → Bib & certificate (a picture with the name on it), as parts that can be edited. */
export function fromTemplate(t: PrintTemplate, l: PaperLayout): CertificateDesign {
  const w = l.paperWidthMm, h = l.paperHeightMm, plain = plainDesign(w, h, t.exitImage);
  const fit = t.exitFit ?? t.fit;
  const parts: Part[] = plain.parts.filter((p) => p.type === 'picture').map((p) => ({ ...p, fit }) as Part);
  const token: Partial<Record<string, string>> = { name: '{name}', number: '{bib}', time: '{date}, {finish}' };
  for (const e of t.exitElements ?? []) {
    const words = e.kind === 'text' ? e.text.replaceAll('{number}', '{bib}').replaceAll('{time}', '{date}, {finish}').replace(/\{(?!name|bib|date|finish)\w+\}/g, '') : token[e.kind];
    if (!e.enabled || !words) continue;
    const at = Math.min(Math.max(e.xMm, l.marginLeftMm), w - l.marginRightMm); // the same rules as the old label: never past the margins
    const room = Math.max(5, e.align === 'left' ? w - l.marginRightMm - at : e.align === 'right' ? at - l.marginLeftMm : 2 * Math.min(at - l.marginLeftMm, w - l.marginRightMm - at));
    const wide = e.widthMm > 0 ? Math.min(e.widthMm, room) : room;
    parts.push(text(e.id.slice(0, 24), words, [e.align === 'left' ? at : e.align === 'right' ? at - wide : at - wide / 2, e.yMm, wide], e.fontPt, {
      font: e.kind === 'name' ? 'handwriting' : l.fontFamily === 'serif' ? 'classic' : 'modern', colour: e.color, align: e.align, oneLine: true, ...(e.bold && e.kind !== 'name' ? { bold: true } : {}), ...(e.rotate ? { turn: e.rotate } : {}),
    }));
  }
  return { ...plain, parts: parts.map(tidy) };
}
