// Builds RunPass.icns: a barcode on a green rounded tile.
import bwipjs from 'bwip-js/node';
import { PNG } from 'pngjs';
import fs from 'node:fs';
const S = 1024, R = 200, out = new PNG({ width: S, height: S });
const bar = PNG.sync.read(await bwipjs.toBuffer({ bcid: 'code128', text: 'RUNPASS', scale: 6, height: 26, includetext: true, textsize: 14, textyoffset: -3, backgroundcolor: 'FFFFFF', paddingwidth: 18, paddingheight: 14 }));
const inRounded = (x, y, m, r) => {
  const cx = Math.min(Math.max(x, m + r), S - m - r), cy = Math.min(Math.max(y, m + r), S - m - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= m && y >= m && x < S - m && y < S - m;
};
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  const i = (y * S + x) * 4, on = inRounded(x, y, 80, R);
  out.data[i] = 22; out.data[i + 1] = 163; out.data[i + 2] = 74; out.data[i + 3] = on ? 255 : 0;
}
const k = Math.min(720 / bar.width, 520 / bar.height), w = Math.round(bar.width * k), h = Math.round(bar.height * k);
const ox = (S - w) >> 1, oy = (S - h) >> 1;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const si = (Math.floor(y / k) * bar.width + Math.floor(x / k)) * 4, di = ((oy + y) * S + ox + x) * 4;
  out.data[di] = bar.data[si]; out.data[di + 1] = bar.data[si + 1]; out.data[di + 2] = bar.data[si + 2]; out.data[di + 3] = 255;
}
fs.writeFileSync(process.argv[2], PNG.sync.write(out));
