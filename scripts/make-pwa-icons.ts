// Makes the app icons phones use when RunPass is installed (Android "Install app", iPhone "Add to Home Screen").
// Run: npx tsx scripts/make-pwa-icons.ts   → public/icons/*.png
import fs from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const bars = [0, 2.5, 4, 6.5, 8, 10.5, 12, 14.5, 17, 18.5];
function svg(size: number, maskable: boolean) {
  // maskable: the phone may cut it into a circle / squircle, so the bars stay inside the middle 60 %
  const r = maskable ? 0 : size * 0.22;
  const w = size * (maskable ? 0.46 : 0.58), h = (w * 14) / 20;
  const x0 = (size - w) / 2, y0 = (size - h) / 2, k = w / 20;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#12b76a"/><stop offset="1" stop-color="#027a48"/></linearGradient></defs>
  <rect width="${size}" height="${size}" rx="${r}" fill="url(#g)"/>
  <g fill="#fff">${bars.map((x, i) => `<rect x="${x0 + x * k}" y="${y0}" width="${(i % 3 === 0 ? 1.5 : 1) * k}" height="${h}"/>`).join('')}</g></svg>`;
}
for (const [name, size, maskable] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['maskable-512.png', 512, true], ['apple-touch-icon.png', 180, true]] as const) {
  fs.writeFileSync(`public/icons/${name}`, new Resvg(svg(size, maskable)).render().asPng());
  console.log('wrote public/icons/' + name);
}
