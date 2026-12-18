// Builds the 1024x1024 master PNG for the app icon, then (see bottom) the .icns.
//
// Kannula Kadhal Camera icon: the existing green tile + white barcode label, with the
// cute CCTV camera character (cut out from its flat yellow background, #FFD62C) composited
// onto the tile, standing above a barcode that now encodes the app name.
//   - tile: inset 80, radius 200, rgb 22,163,74 (unchanged from the original icon)
//
// Usage: node mac/make-icon.mjs <output.png> [source.jpg]
//   source.jpg defaults to ICON_SOURCE env, else the Downloads picture below.
// Build the .icns from the PNG with an iconset (16..1024 @1x/@2x) + `iconutil -c icns`.
import bwipjs from 'bwip-js/node';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const S = 1024, R = 200, INSET = 80;
const GREEN = [22, 163, 74]; // same green as the original icon
const BG = [255, 214, 44]; // flat yellow background of the source picture
const GROUND = [231, 153, 1]; // orange ground-shadow ellipse in the source picture
const src = process.argv[3] || process.env.ICON_SOURCE
  || '/Users/kirupakar/Downloads/cute-cctv-looking-cartoon-vector-icon-illustration-people-technology-icon-isolated-flat-vector/358dd0fd-e9f3-4add-92ef-3dd6cc4f5312.jpg';
if (!fs.existsSync(src)) throw new Error(`source picture not found: ${src} (pass it as arg 2 or set ICON_SOURCE)`);

// Downscale the 8333px source with `sips` (built into macOS) before decoding.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runpass-icon-'));
const smallPng = path.join(tmp, 'src.png');
execFileSync('sips', ['-Z', '2048', '--setProperty', 'format', 'png', src, '--out', smallPng]);
const pic = PNG.sync.read(fs.readFileSync(smallPng));
fs.rmSync(tmp, { recursive: true, force: true });

// Cut the character out: alpha from distance to the flat yellow (feathered 28..75),
// the orange ground ellipse dropped, yellow fringe decontaminated on semi pixels.
const dist = (i, c) => Math.hypot(pic.data[i] - c[0], pic.data[i + 1] - c[1], pic.data[i + 2] - c[2]);
let [bx0, by0, bx1, by1] = [pic.width, pic.height, 0, 0];
for (let y = 0; y < pic.height; y++) for (let x = 0; x < pic.width; x++) {
  const i = (y * pic.width + x) * 4;
  let a;
  if (dist(i, GROUND) < 55) a = 0;
  else { const d = dist(i, BG); a = d <= 28 ? 0 : d >= 75 ? 255 : Math.round((d - 28) / 47 * 255); }
  pic.data[i + 3] = a;
  if (a > 0 && a < 255) {
    const t = a / 255;
    for (let k = 0; k < 3; k++) pic.data[i + k] = Math.max(0, Math.min(255, Math.round((pic.data[i + k] - (1 - t) * BG[k]) / t)));
  }
  if (a > 10) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
}
const cw = bx1 - bx0 + 1, ch = by1 - by0 + 1;

// Bilinear sample of `img` (a PNG) at fractional coords.
const sample = (img, fx, fy) => {
  const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(img.height - 1, Math.floor(fy)));
  const x1 = Math.min(img.width - 1, x0 + 1), y1 = Math.min(img.height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0, out = [0, 0, 0, 0];
  for (const [x, y, w] of [[x0, y0, (1 - tx) * (1 - ty)], [x1, y0, tx * (1 - ty)], [x0, y1, (1 - tx) * ty], [x1, y1, tx * ty]]) {
    const i = (y * img.width + x) * 4;
    for (let k = 0; k < 4; k++) out[k] += img.data[i + k] * w;
  }
  return out;
};
// Composite `img` (already the character crop region) scaled into a box, over opaque `out`.
const blit = (img, sx0, sy0, sw, sh, dx, dy, dw, dh, opaque, nearest = false) => {
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const fx = sx0 + (x + 0.5) * sw / dw - 0.5, fy = sy0 + (y + 0.5) * sh / dh - 0.5;
    let r, g, b, a;
    if (nearest) {
      const i = (Math.max(0, Math.min(img.height - 1, Math.round(fy))) * img.width + Math.max(0, Math.min(img.width - 1, Math.round(fx)))) * 4;
      [r, g, b, a] = [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
    } else [r, g, b, a] = sample(img, fx, fy);
    const t = a / 255, di = ((dy + y) * S + dx + x) * 4;
    if (opaque) { out.data[di] = r; out.data[di + 1] = g; out.data[di + 2] = b; out.data[di + 3] = 255; }
    else if (t > 0) {
      if (out.data[di + 3] === 0) { out.data[di] = r; out.data[di + 1] = g; out.data[di + 2] = b; out.data[di + 3] = a; }
      else for (let k = 0; k < 3; k++) out.data[di + k] = out.data[di + k] * (1 - t) + [r, g, b][k] * t;
    }
  }
};
const inRounded = (x, y) => {
  const cx = Math.min(Math.max(x, INSET + R), S - INSET - R), cy = Math.min(Math.max(y, INSET + R), S - INSET - R);
  return (x - cx) ** 2 + (y - cy) ** 2 <= R * R && x >= INSET && y >= INSET && x < S - INSET && y < S - INSET;
};

const out = new PNG({ width: S, height: S });
// 1. Green tile (original icon silhouette/colour), rest transparent.
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  if (!inRounded(x, y)) continue;
  const i = (y * S + x) * 4;
  out.data[i] = GREEN[0]; out.data[i + 1] = GREEN[1]; out.data[i + 2] = GREEN[2]; out.data[i + 3] = 255;
}
// 2. Soft shadow ellipse under the character's feet.
for (let y = 688; y < 740; y++) for (let x = 282; x < 742; x++) {
  const d = ((x - 512) / 230) ** 2 + ((y - 714) / 26) ** 2;
  if (d >= 1.3) continue;
  const t = Math.max(0, 1 - Math.max(0, d - 0.6) / 0.7) * 0.22, i = (y * S + x) * 4;
  for (let k = 0; k < 3; k++) out.data[i + k] *= 1 - t;
}
// 3. Character, centred, feet just above the shadow. Height 600 (src aspect preserved).
const targetH = 600, targetW = Math.round(targetH * cw / ch);
blit(pic, bx0, by0, cw, ch, (S - targetW) >> 1, 100, targetW, targetH, false);
// 4. White barcode label, as on the original icon, now encoding the app name.
//    Short/wide barcode settings + aspect-preserving fit, so bars+text are not squashed.
const bar = PNG.sync.read(await bwipjs.toBuffer({ bcid: 'code128', text: 'KANNULA KADHAL CAMERA', scale: 2, height: 8, includetext: true, textsize: 6, textyoffset: -2, backgroundcolor: 'FFFFFF', paddingwidth: 12, paddingheight: 6 }));
for (let y = 764; y < 896; y++) for (let x = 202; x < 822; x++) {
  const i = (y * S + x) * 4;
  out.data[i] = out.data[i + 1] = out.data[i + 2] = 255; out.data[i + 3] = 255;
}
const barH = Math.round(560 * bar.height / bar.width);
blit(bar, 0, 0, bar.width, bar.height, (S - 560) >> 1, 764 + ((132 - barH) >> 1), 560, barH, true, true);
// 5. Clip everything to the tile silhouette.
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  if (!inRounded(x, y)) { const i = (y * S + x) * 4; out.data[i + 3] = 0; }
}
fs.writeFileSync(process.argv[2], PNG.sync.write(out));
console.log(`wrote ${process.argv[2]} (character ${targetW}x${targetH} from ${cw}x${ch} crop of ${src})`);
