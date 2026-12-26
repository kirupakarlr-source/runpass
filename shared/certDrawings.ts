/**
 * Ready-made drawings for certificates: made from lines and curves (no pictures), so they are sharp at any size and
 * every colour in them can be changed. Each fills its own box of w × h millimetres.
 *
 * They fit this run: woven borders like the edge of a Salem silk veshti, kolam lines, the spinning wheel of the Swadeshi
 * movement, the hills around Salem, mangoes, runners of every age – and the plain things every certificate needs.
 */
const n = (x: number) => String(Math.round(x * 100) / 100);
const pts = (list: [number, number][]) => list.map(([x, y]) => `${n(x)} ${n(y)}`).join('L');
const range = (k: number) => Array.from({ length: k }, (_, i) => i);
const circle = (x: number, y: number, r: number, attrs: string) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" ${attrs}/>`;
const rect = (x: number, y: number, w: number, h: number, attrs: string, rx = 0) => `<rect x="${n(x)}" y="${n(y)}" width="${n(Math.max(0, w))}" height="${n(Math.max(0, h))}"${rx ? ` rx="${n(rx)}"` : ''} ${attrs}/>`;
const line = (c: string, w: number, more = '') => `fill="none" stroke="${c}" stroke-width="${n(w)}" stroke-linecap="round" stroke-linejoin="round"${more}`;

type Draw = (w: number, h: number, c: string[]) => string;
export interface Drawing {
  label: string;
  group: 'frame' | 'picture' | 'shape';
  colours: string[]; // what each colour is for
  defaults: string[];
  /** Width ÷ height it has to keep. */
  ratio?: number;
  draw: Draw;
}

/* ---------- woven border ---------- */
/** One woven band, `len` long and `t` high: the page edge at y = 0, the row of temple points towards the page. */
function weave(len: number, t: number, [cloth, zari]: string[]): string {
  const k = Math.max(1, Math.round(len / (t * 0.72))), u = len / k, y = t * 0.41;
  const m = Math.max(1, Math.round(len / (t * 0.3))), v = len / m;
  const stripes = [[0.07, 0.05], [0.155, 0.02], [0.645, 0.02], [0.69, 0.05]].map(([a, b]) => `M0 ${n(t * a)}H${n(len)}v${n(t * b)}H0z`).join('');
  const diamonds = range(k).map((i) => { const x = (i + 0.5) * u; return `M${pts([[x - u * 0.33, y], [x, y - t * 0.17], [x + u * 0.33, y], [x, y + t * 0.17]])}z`; }).join('');
  const inner = range(k).map((i) => { const x = (i + 0.5) * u; return `M${pts([[x - u * 0.17, y], [x, y - t * 0.085], [x + u * 0.17, y], [x, y + t * 0.085]])}z`; }).join('');
  const temples = range(m).map((i) => `M${pts([[i * v, t * 0.79], [(i + 0.5) * v, t], [(i + 1) * v, t * 0.79]])}z`).join('');
  return `<path d="M0 0H${n(len)}V${n(t * 0.8)}H0z${temples}" fill="${cloth}"/><path d="${stripes}${diamonds}" fill="${zari}"/><path d="${inner}" fill="${cloth}"/>${range(k + 1).map((i) => circle(i * u, y, t * 0.045, `fill="${zari}"`)).join('')}`;
}
/** Eight petals in a square – the corner of the cloth. */
const flower = (cx: number, cy: number, r: number, petal: string, heart: string) => `${range(8).map((i) => `<ellipse cx="${n(cx)}" cy="${n(cy - r * 0.58)}" rx="${n(r * 0.2)}" ry="${n(r * 0.4)}" fill="${petal}" transform="rotate(${i * 45} ${n(cx)} ${n(cy)})"/>`).join('')}${circle(cx, cy, r * 0.2, `fill="${heart}"`)}`;

const weaveFrame: Draw = (w, h, [cloth, zari, corner]) => {
  const t = Math.min(w, h) * 0.085, c = [cloth, zari];
  const square = (x: number, y: number) => `${rect(x, y, t, t, `fill="${corner}"`)}${rect(x + t * 0.08, y + t * 0.08, t * 0.84, t * 0.84, line(zari, t * 0.04))}${flower(x + t / 2, y + t / 2, t * 0.36, zari, corner)}`;
  return `<g transform="translate(${n(t)} 0)">${weave(w - 2 * t, t, c)}</g><g transform="translate(${n(w - t)} ${n(h)}) rotate(180)">${weave(w - 2 * t, t, c)}</g>`
    + `<g transform="translate(0 ${n(h - t)}) rotate(-90)">${weave(h - 2 * t, t, c)}</g><g transform="translate(${n(w)} ${n(t)}) rotate(90)">${weave(h - 2 * t, t, c)}</g>`
    + square(0, 0) + square(w - t, 0) + square(0, h - t) + square(w - t, h - t);
};

/* ---------- kolam ---------- */
/**
 * A looped-line kolam: one line winds around every dot. Around each dot it is a diamond; where the next dot follows the
 * lines cross, where there is none the line turns back in a round loop – that is the whole rule, for any set of dots.
 */
function kolam(cols: number, rows: number, dot: (i: number, j: number) => boolean, s: number, ox: number, oy: number, [ink, dots]: string[], thick: number): string {
  let d = '', points = '';
  const k = 0.165; // the loops are round
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    if (!dot(i, j)) continue;
    const p = (x: number, y: number) => `${n(ox + (i + 0.5 + x) * s)} ${n(oy + (j + 0.5 + y) * s)}`;
    const side = (open: boolean, tip: [number, number], c1: [number, number], c2: [number, number], end: [number, number]) => (open ? `L${p(...tip)}L${p(...end)}` : `C${p(...c1)} ${p(...c2)} ${p(...end)}`);
    d += `M${p(-0.25, -0.25)}`
      + side(dot(i, j - 1), [0, -0.5], [-0.25 + k, -0.25 - k], [0.25 - k, -0.25 - k], [0.25, -0.25])
      + side(dot(i + 1, j), [0.5, 0], [0.25 + k, -0.25 + k], [0.25 + k, 0.25 - k], [0.25, 0.25])
      + side(dot(i, j + 1), [0, 0.5], [0.25 - k, 0.25 + k], [-0.25 + k, 0.25 + k], [-0.25, 0.25])
      + side(dot(i - 1, j), [-0.5, 0], [-0.25 - k, 0.25 - k], [-0.25 - k, -0.25 + k], [-0.25, -0.25]) + 'z';
    points += circle(ox + (i + 0.5) * s, oy + (j + 0.5) * s, thick * 1.25, `fill="${dots}"`);
  }
  return `<path d="${d}" ${line(ink, thick)}/>${points}`;
}
const kolamFrame: Draw = (w, h, c) => {
  const edge = Math.min(w, h) * 0.035, s0 = Math.min(w, h) * 0.05;
  const cols = Math.round((w - 2 * edge) / s0), s = (w - 2 * edge) / cols, rows = Math.max(6, Math.round((h - 2 * edge) / s));
  const oy = (h - rows * s) / 2;
  const inside = (i: number, j: number) => i >= 0 && j >= 0 && i < cols && j < rows;
  const depth = (i: number, j: number) => { const a = Math.min(i, cols - 1 - i), b = Math.min(j, rows - 1 - j); return a < 1 || b < 1 || a + b < 5; }; // one row of dots, a stepped triangle in each corner
  return kolam(cols, rows, (i, j) => inside(i, j) && depth(i, j), s, edge, oy, c, s * 0.085);
};
const kolamStar: Draw = (w, h, c) => {
  const s = Math.min(w, h) / 7;
  return kolam(7, 7, (i, j) => Math.abs(i - 3) + Math.abs(j - 3) <= 3, s, (w - 7 * s) / 2, (h - 7 * s) / 2, c, s * 0.085);
};

/* ---------- spinning wheel ---------- */
const wheel: Draw = (w, h, [wood, thread]) => {
  const cx = w * 0.62, cy = h * 0.44, R = Math.min(w * 0.36, h * 0.42), s = R * 0.035, base = h * 0.94, sx = w * 0.14, sy = h * 0.6, whorl = R * 0.1;
  const ray = (a: number, r: number): [number, number] => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  const spokes = range(16).map((i) => { const a = (i * Math.PI) / 8; return `M${pts([ray(a, R * 0.13), ray(a, R * 0.87)])}`; }).join('');
  // the cord runs round the wheel and the small spindle wheel
  const a = Math.atan2(sy - cy, sx - cx), b = Math.acos((R * 1.0 - whorl) / Math.hypot(sx - cx, sy - cy));
  const tangent = (q: number) => `M${pts([[cx + Math.cos(a + q) * R, cy + Math.sin(a + q) * R], [sx + Math.cos(a + q) * whorl, sy + Math.sin(a + q) * whorl]])}`;
  return `<path d="${tangent(b)}${tangent(-b)}" ${line(thread, s * 0.6)}/>`
    + `<path d="M${pts([[cx - R * 0.42, base], [cx - R * 0.05, cy]])}M${pts([[cx + R * 0.42, base], [cx + R * 0.05, cy]])}" ${line(wood, s * 2.4)}/>`
    + circle(cx, cy, R, line(wood, s * 1.7)) + circle(cx, cy, R * 0.87, line(wood, s))
    + `<path d="${spokes}" ${line(wood, s * 0.9)}/>${range(32).map((i) => circle(...ray(((i + 0.5) * Math.PI) / 16, R * 0.935), s * 0.55, `fill="${wood}"`)).join('')}`
    + circle(cx, cy, R * 0.14, `fill="${wood}"`) + circle(cx, cy, R * 0.055, `fill="${thread}"`)
    + `<path d="M${pts([[w * 0.03, base], [w * 0.97, base]])}" ${line(wood, s * 3.2)}/><path d="M${pts([[w * 0.1, base], [w * 0.1, h * 0.985]])}M${pts([[w * 0.9, base], [w * 0.9, h * 0.985]])}M${pts([[sx, base], [sx, sy]])}" ${line(wood, s * 2.4)}/>`
    + circle(sx, sy, whorl, `fill="${wood}"`) + `<path d="M${pts([[sx - w * 0.115, sy - h * 0.012], [sx + w * 0.02, sy]])}" ${line(wood, s)}/><ellipse cx="${n(sx - w * 0.055)}" cy="${n(sy - h * 0.006)}" rx="${n(w * 0.032)}" ry="${n(R * 0.06)}" fill="${thread}"/>`;
};

/* ---------- hills and sun ---------- */
/** A soft line through the points (Catmull–Rom), closed down to the bottom of the box. */
function ridge(w: number, h: number, list: [number, number][]): string {
  const p = list.map(([x, y]) => [x * w, y * h] as [number, number]);
  let d = `M${pts([p[0]])}`;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], e = p[Math.min(p.length - 1, i + 2)];
    d += `C${n(b[0] + (c[0] - a[0]) / 6)} ${n(b[1] + (c[1] - a[1]) / 6)} ${n(c[0] - (e[0] - b[0]) / 6)} ${n(c[1] - (e[1] - b[1]) / 6)} ${n(c[0])} ${n(c[1])}`;
  }
  return `${d}V${n(h)}H0z`;
}
const palm = (x: number, y: number, s: number, c: string) => {
  const top: [number, number] = [x + s * 0.12, y - s];
  const leaf = (dx: number, dy: number) => `M${pts([top])}q${n(dx * s * 0.45)} ${n(-s * 0.2)} ${n(dx * s)} ${n(dy * s)}q${n(-dx * s * 0.42)} ${n(-dy * s * 0.6 - s * 0.05)} ${n(-dx * s)} ${n(-dy * s)}`;
  return `<path d="M${pts([[x, y]])}q${n(s * 0.02)} ${n(-s * 0.55)} ${n(s * 0.12)} ${n(-s)}" ${line(c, s * 0.055)}/><path d="${leaf(0.5, 0.22)}${leaf(-0.5, 0.22)}${leaf(0.55, -0.02)}${leaf(-0.55, -0.02)}${leaf(0.33, 0.42)}${leaf(-0.33, 0.42)}${leaf(0.2, -0.24)}" fill="${c}"/>`;
};
const hills: Draw = (w, h, [sun, far, middle, near]) => {
  const r = Math.min(h * 0.3, w * 0.13), cx = w * 0.76, cy = h * 0.4;
  const rays = range(24).map((i) => { const a = (i * Math.PI) / 12; return `M${pts([[cx + Math.cos(a) * r * 1.16, cy + Math.sin(a) * r * 1.16], [cx + Math.cos(a) * r * (i % 2 ? 1.3 : 1.42), cy + Math.sin(a) * r * (i % 2 ? 1.3 : 1.42)]])}`; }).join('');
  return `<path d="${rays}" ${line(sun, r * 0.045)}/>${circle(cx, cy, r, `fill="${sun}"`)}`
    + `<path d="${ridge(w, h, [[0, 0.42], [0.1, 0.34], [0.21, 0.27], [0.31, 0.33], [0.42, 0.41], [0.53, 0.37], [0.64, 0.45], [0.76, 0.52], [0.88, 0.43], [1, 0.36]])}" fill="${far}"/>`
    + `<path d="${ridge(w, h, [[0, 0.63], [0.13, 0.58], [0.27, 0.61], [0.4, 0.53], [0.54, 0.6], [0.68, 0.66], [0.82, 0.6], [1, 0.57]])}" fill="${middle}"/>`
    + `<path d="${ridge(w, h, [[0, 0.79], [0.16, 0.74], [0.34, 0.8], [0.52, 0.76], [0.7, 0.81], [0.86, 0.75], [1, 0.79]])}" fill="${near}"/>`
    + palm(h * 0.27, h * 0.8, h * 0.42, near) + palm(h * 0.46, h * 0.8, h * 0.3, near) + palm(w - h * 0.3, h * 0.8, h * 0.35, near);
};

/* ---------- runners ---------- */
type Pose = { head: [number, number, number]; torso: [number, number][]; arms: [number, number][][]; legs: [number, number][][]; hair?: (x: number, y: number, s: number, c: string) => string };
// facing right; 0 = top of the head, 1 = the ground
const STRIDE: Pose = { head: [0.575, 0.085, 0.075], torso: [[0.51, 0.23], [0.435, 0.49]], arms: [[[0.525, 0.225], [0.66, 0.375], [0.8, 0.285]], [[0.49, 0.225], [0.315, 0.29], [0.265, 0.455]]], legs: [[[0.445, 0.5], [0.655, 0.62], [0.6, 0.86], [0.69, 0.885]], [[0.43, 0.5], [0.395, 0.74], [0.155, 0.83], [0.105, 0.925]]] };
const PUSH: Pose = { head: [0.565, 0.085, 0.074], torso: [[0.505, 0.23], [0.445, 0.49]], arms: [[[0.5, 0.225], [0.345, 0.365], [0.225, 0.29]], [[0.52, 0.225], [0.655, 0.345], [0.74, 0.215]]], legs: [[[0.455, 0.5], [0.5, 0.73], [0.44, 0.955], [0.54, 0.965]], [[0.435, 0.5], [0.3, 0.665], [0.115, 0.6], [0.06, 0.675]]],
  hair: (x, y, s, c) => `<path d="M${n(x - s * 0.05)} ${n(y - s * 0.03)}q${n(-s * 0.13)} ${n(-s * 0.03)} ${n(-s * 0.2)} ${n(s * 0.075)}q${n(s * 0.09)} ${n(-s * 0.02)} ${n(s * 0.18)} ${n(s * 0.03)}z" fill="${c}"/>` };
const WALK: Pose = { head: [0.55, 0.095, 0.075], torso: [[0.5, 0.24], [0.45, 0.51]], arms: [[[0.505, 0.24], [0.6, 0.4], [0.72, 0.375]], [[0.485, 0.24], [0.375, 0.375], [0.36, 0.515]]], legs: [[[0.46, 0.52], [0.565, 0.725], [0.6, 0.955], [0.695, 0.965]], [[0.45, 0.52], [0.405, 0.74], [0.255, 0.92], [0.33, 0.965]]] };
function person(p: Pose, x: number, ground: number, s: number, c: string): string {
  const at = ([a, b]: [number, number]): [number, number] => [x + a * s, ground - (1 - b) * s];
  const limb = (list: [number, number][], t: number) => `<path d="M${pts(list.map(at))}" ${line(c, s * t)}/>`;
  const [hx, hy] = at([p.head[0], p.head[1]]);
  return limb(p.torso, 0.135) + p.arms.map((a) => limb(a, 0.058)).join('') + p.legs.map((l) => limb(l, 0.078)).join('') + circle(hx, hy, p.head[2] * s, `fill="${c}"`) + (p.hair?.(hx, hy, s, c) ?? '');
}
/** Four of them, from a child to a grandparent. */
const runners: Draw = (w, h, [a, b]) => {
  const s = Math.min(h, w / 2.75), x = (w - s * 2.75) / 2, g = (h + s) / 2;
  return person(WALK, x - s * 0.02, g, s * 0.93, b) + person(STRIDE, x + s * 0.66, g, s * 0.62, a) + person(PUSH, x + s * 1.12, g, s * 0.95, b) + person(STRIDE, x + s * 1.86, g, s, a);
};
const runner: Draw = (w, h, [a]) => { const s = Math.min(h, w / 0.92); return person(STRIDE, (w - s * 0.92) / 2, (h + s) / 2, s, a); };

/* ---------- medal, laurel, ribbon, mango ---------- */
const star = (cx: number, cy: number, r: number) => `M${pts(range(10).map((i) => { const a = -Math.PI / 2 + (i * Math.PI) / 5, q = i % 2 ? r * 0.42 : r; return [cx + Math.cos(a) * q, cy + Math.sin(a) * q]; }))}z`;
const medal: Draw = (w, h, [gold, ribbon, light]) => {
  const R = Math.min(w * 0.5, h * 0.36), cx = w / 2, cy = R, k = 20;
  const edge = `M${pts(range(k * 2).map((i) => { const a = (i * Math.PI) / k, q = i % 2 ? R * 0.9 : R; return [cx + Math.cos(a) * q, cy + Math.sin(a) * q]; }))}z`;
  const tail = (m: number) => `M${pts([[cx + m * R * 0.12, cy + R * 0.4], [cx + m * R * 0.78, cy + R * 0.4], [cx + m * R * 0.92, h], [cx + m * R * 0.6, h - R * 0.26], [cx + m * R * 0.28, h]])}z`;
  return `<path d="${tail(-1)}${tail(1)}" fill="${ribbon}"/><path d="${edge}" fill="${gold}"/>${circle(cx, cy, R * 0.74, line(light, R * 0.045))}${circle(cx, cy, R * 0.66, line(light, R * 0.018))}<path d="${star(cx, cy, R * 0.46)}" fill="${light}"/>`;
};
const laurel: Draw = (w, h, [leaf]) => {
  const R = Math.min(w / 2, h * 0.52) * 0.86, cx = w / 2, cy = h * 0.46;
  const side = (m: number) => {
    let d = '', stem = '';
    for (let i = 0; i <= 10; i++) { // from the bottom up
      const a = Math.PI / 2 - 0.16 - i * 0.235, x = Math.cos(a) * R, y = Math.sin(a) * R, size = R * (0.27 - i * 0.008);
      stem += `${i ? 'L' : 'M'}${n(cx + m * x)} ${n(cy + y)}`;
      for (const out of [1, -1]) {
        if (i === 10 && out < 0) continue;
        const dir = a - Math.PI / 2 + (i === 10 ? 0 : out * 0.62), ex = x + Math.cos(dir) * size, ey = y + Math.sin(dir) * size, nx = -Math.sin(dir) * size * 0.27, ny = Math.cos(dir) * size * 0.27, mx = (x + ex) / 2, my = (y + ey) / 2;
        d += `M${n(cx + m * x)} ${n(cy + y)}Q${n(cx + m * (mx + nx))} ${n(cy + my + ny)} ${n(cx + m * ex)} ${n(cy + ey)}Q${n(cx + m * (mx - nx))} ${n(cy + my - ny)} ${n(cx + m * x)} ${n(cy + y)}z`;
      }
    }
    return `<path d="${stem}" ${line(leaf, R * 0.02)}/><path d="${d}" fill="${leaf}"/>`;
  };
  return side(1) + side(-1);
};
const ribbon: Draw = (w, h, [front, fold]) => {
  const e = Math.min(w * 0.13, h * 1.3), dip = h * 0.22, b = h - dip;
  const tail = (m: 0 | 1) => { const x = (v: number) => (m ? w - v : v); return `<path d="M${pts([[x(0), dip], [x(e), dip], [x(e), h], [x(0), h], [x(e * 0.32), (dip + h) / 2]])}z" fill="${front}" opacity="0.82"/><path d="M${pts([[x(e * 0.62), b], [x(e), b], [x(e), h]])}z" fill="${fold}"/>`; };
  return tail(0) + tail(1) + rect(e * 0.62, 0, w - e * 1.24, b, `fill="${front}"`);
};
const mango: Draw = (w, h, [cloth, zari]) => {
  const k = Math.min(w / 0.78, h), x0 = (w - k * 0.78) / 2, y0 = (h - k) / 2, p = (x: number, y: number) => `${n(x0 + x * k)} ${n(y0 + y * k)}`;
  const outside = `M${p(0.74, 0.13)}C${p(0.62, -0.06)} ${p(0.38, 0.02)} ${p(0.26, 0.28)}C${p(0.16, 0.5)} ${p(0.02, 0.56)} ${p(0.02, 0.73)}C${p(0.02, 0.9)} ${p(0.2, 1)} ${p(0.39, 1)}C${p(0.61, 1)} ${p(0.76, 0.86)} ${p(0.75, 0.66)}C${p(0.74, 0.48)} ${p(0.57, 0.43)} ${p(0.54, 0.29)}C${p(0.52, 0.18)} ${p(0.62, 0.11)} ${p(0.74, 0.13)}z`;
  const inside = `M${p(0.4, 0.3)}C${p(0.33, 0.5)} ${p(0.12, 0.58)} ${p(0.12, 0.73)}C${p(0.12, 0.86)} ${p(0.25, 0.92)} ${p(0.39, 0.92)}C${p(0.55, 0.92)} ${p(0.67, 0.82)} ${p(0.66, 0.67)}C${p(0.65, 0.53)} ${p(0.46, 0.5)} ${p(0.4, 0.3)}z`;
  return `<path d="${outside}" fill="${cloth}"/><path d="${inside}" ${line(zari, k * 0.022)}/>${range(7).map((i) => { const a = Math.PI * (0.02 + i * 0.16); return circle(x0 + k * (0.39 + Math.cos(a) * 0.17), y0 + k * (0.71 + Math.sin(a) * 0.14), k * 0.018, `fill="${zari}"`); }).join('')}${flower(x0 + k * 0.39, y0 + k * 0.69, k * 0.115, zari, cloth)}`;
};
/** Three broad bands sweeping round a corner of the page (top left; turn it for the others). */
const sweep: Draw = (w, h, [a, b, c]) => {
  const band = (o: number, i: number) => `M${n(w * i)} 0H${n(w * o)}C${n(w * o * 0.8)} ${n(h * o * 0.36)} ${n(w * o * 0.36)} ${n(h * o * 0.5)} 0 ${n(h * o)}V${n(h * i)}C${n(w * i * 0.36)} ${n(h * i * 0.5)} ${n(w * i * 0.8)} ${n(h * i * 0.36)} ${n(w * i)} 0z`;
  return `<path d="${band(1, 0.76)}" fill="${c}"/><path d="${band(0.76, 0.52)}" fill="${b}"/><path d="${band(0.52, 0)}" fill="${a}"/>`;
};

/* ---------- plain frames and shapes ---------- */
const stitches = (w: number, h: number, at: number, r: number, c: string, t: number) => rect(at, at, w - 2 * at, h - 2 * at, `${line(c, t)} stroke-dasharray="${n(t * 3.4)} ${n(t * 2.9)}"`, r);
/** The race bib of this site: indigo cloth, a turmeric stitch, white paper with four pin holes. */
const bibFrame: Draw = (w, h, [cloth, thread, paper]) => {
  const m = Math.min(w, h), t = m * 0.075, r = m * 0.05, hole = t + m * 0.055;
  const grid = range(Math.floor(w / 2.4)).map((i) => `M${n(i * 2.4)} 0V${n(h)}`).join('') + range(Math.floor(h / 2.4)).map((i) => `M0 ${n(i * 2.4)}H${n(w)}`).join('');
  return `${rect(0, 0, w, h, `fill="${cloth}"`)}<path d="${grid}" fill="none" stroke="#fff" stroke-width="0.35" opacity="0.07"/>${rect(t, t, w - 2 * t, h - 2 * t, `fill="${paper}"`, r)}${stitches(w, h, t * 0.5, r * 1.3, thread, m * 0.0085)}`
    + ([[hole, hole], [w - hole, hole], [hole, h - hole], [w - hole, h - hole]] as const).map(([x, y]) => circle(x, y, m * 0.017, `fill="${cloth}"`)).join('');
};
/** Two fine lines with hollow corners. */
const goldFrame: Draw = (w, h, [a, b]) => {
  const m = Math.min(w, h);
  const cut = (at: number, r: number) => `M${n(at + r)} ${n(at)}H${n(w - at - r)}A${n(r)} ${n(r)} 0 0 0 ${n(w - at)} ${n(at + r)}V${n(h - at - r)}A${n(r)} ${n(r)} 0 0 0 ${n(w - at - r)} ${n(h - at)}H${n(at + r)}A${n(r)} ${n(r)} 0 0 0 ${n(at)} ${n(h - at - r)}V${n(at + r)}A${n(r)} ${n(r)} 0 0 0 ${n(at + r)} ${n(at)}z`;
  const c = m * 0.062;
  return `${rect(m * 0.022, m * 0.022, w - m * 0.044, h - m * 0.044, line(b, m * 0.0035))}<path d="${cut(m * 0.038, m * 0.055)}" ${line(a, m * 0.0125)}/><path d="${cut(m * 0.058, m * 0.055)}" ${line(a, m * 0.0035)}/>`
    + ([[c, c], [w - c, c], [c, h - c], [w - c, h - c]] as const).map(([x, y]) => flower(x, y, m * 0.021, a, b)).join('');
};
const lineFrame: Draw = (w, h, [a]) => { const t = Math.min(w, h) * 0.012; return rect(t / 2, t / 2, w - t, h - t, line(a, t), t * 2); };
const divider: Draw = (w, h, [a]) => {
  const y = h / 2, r = h * 0.5, g = r * 1.7;
  return `<path d="M${n(w * 0.02)} ${n(y)}H${n(w / 2 - g)}M${n(w / 2 + g)} ${n(y)}H${n(w * 0.98)}" ${line(a, h * 0.07)}/><path d="M${pts([[w / 2 - r, y], [w / 2, y - r], [w / 2 + r, y], [w / 2, y + r]])}z" fill="${a}"/>${circle(w / 2 - g, y, h * 0.13, `fill="${a}"`)}${circle(w / 2 + g, y, h * 0.13, `fill="${a}"`)}`;
};

export const DRAWINGS = {
  'weave-frame': { label: 'Woven border', group: 'frame', colours: ['Cloth', 'Thread', 'Corners'], defaults: ['#7b1e2b', '#d9a441', '#1f6b45'], draw: weaveFrame },
  'kolam-frame': { label: 'Kolam border', group: 'frame', colours: ['Lines', 'Dots'], defaults: ['#a63d1e', '#3b1f14'], draw: kolamFrame },
  'bib-frame': { label: 'Race bib', group: 'frame', colours: ['Cloth', 'Stitches', 'Paper'], defaults: ['#222f8a', '#ffb81f', '#ffffff'], draw: bibFrame },
  'gold-frame': { label: 'Fine double line', group: 'frame', colours: ['Lines', 'Outer line'], defaults: ['#b8862b', '#1f2a5a'], draw: goldFrame },
  'line-frame': { label: 'Simple line', group: 'frame', colours: ['Line'], defaults: ['#1f2a5a'], draw: lineFrame },
  runners: { label: 'Runners of all ages', group: 'picture', colours: ['First', 'Second'], defaults: ['#222f8a', '#e4572e'], ratio: 2.75, draw: runners },
  runner: { label: 'Runner', group: 'picture', colours: ['Runner'], defaults: ['#222f8a'], ratio: 0.92, draw: runner },
  hills: { label: 'Hills of Salem', group: 'picture', colours: ['Sun', 'Far hills', 'Middle hills', 'Near hills'], defaults: ['#ffb81f', '#8f9be0', '#4a59c4', '#222f8a'], draw: hills },
  wheel: { label: 'Spinning wheel', group: 'picture', colours: ['Wood', 'Thread'], defaults: ['#1f2a5a', '#e8772e'], ratio: 1.2, draw: wheel },
  kolam: { label: 'Kolam', group: 'picture', colours: ['Lines', 'Dots'], defaults: ['#a63d1e', '#3b1f14'], ratio: 1, draw: kolamStar },
  mango: { label: 'Mango', group: 'picture', colours: ['Mango', 'Lines'], defaults: ['#7b1e2b', '#d9a441'], ratio: 0.78, draw: mango },
  medal: { label: 'Medal', group: 'picture', colours: ['Medal', 'Ribbon', 'Star'], defaults: ['#c8962e', '#7b1e2b', '#ffffff'], ratio: 0.72, draw: medal },
  laurel: { label: 'Laurel wreath', group: 'picture', colours: ['Leaves'], defaults: ['#b8862b'], ratio: 1.08, draw: laurel },
  sweep: { label: 'Corner bands', group: 'picture', colours: ['Corner', 'Middle', 'Outside'], defaults: ['#e8772e', '#f3e7d3', '#2e7d4f'], draw: sweep },
  ribbon: { label: 'Ribbon', group: 'shape', colours: ['Ribbon', 'Fold'], defaults: ['#1f2a5a', '#0f1736'], draw: ribbon },
  divider: { label: 'Dividing line', group: 'shape', colours: ['Line'], defaults: ['#b8862b'], draw: divider },
  box: { label: 'Box', group: 'shape', colours: ['Box'], defaults: ['#eef1ff'], draw: (w, h, [a]) => rect(0, 0, w, h, `fill="${a}"`, Math.min(w, h) * 0.16) },
  panel: { label: 'Panel (square corners)', group: 'shape', colours: ['Panel'], defaults: ['#f7efe2'], draw: (w, h, [a]) => rect(0, 0, w, h, `fill="${a}"`) },
  circle: { label: 'Circle', group: 'shape', colours: ['Circle'], defaults: ['#ffb81f'], draw: (w, h, [a]) => `<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(w / 2)}" ry="${n(h / 2)}" fill="${a}"/>` },
} satisfies Record<string, Drawing>;
export type DrawingId = keyof typeof DRAWINGS;
export const drawingOf = (id: DrawingId): Drawing => DRAWINGS[id];
