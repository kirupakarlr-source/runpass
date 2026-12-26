// Makes the app icons phones use when RunPass is installed (Android "Install app", iPhone "Add to Home Screen").
// Run: npx tsx scripts/make-pwa-icons.ts   → public/icons/*.png
import fs from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

/** The same mark as LogoMark in src/components/ui.tsx: a small bib with two pin holes and an R, on turmeric. */
function svg(size: number, maskable: boolean) {
  // maskable: the phone may cut it into a circle / squircle, so the bib stays inside the middle 60 %
  const k = maskable ? 0.82 : 1.08, shift = (48 * (1 - k)) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 48 48">
  <rect width="48" height="48" rx="${maskable ? 0 : 10.5}" fill="#ffb81f"/>
  <g transform="translate(${shift} ${shift}) scale(${k})">
    <path fill="#fff" fill-rule="evenodd" d="M12 9h24a4 4 0 0 1 4 4v22a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4V13a4 4 0 0 1 4-4Zm.8 6.6a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Zm22.4 0a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z"/>
    <path d="M19 34V18.4h5.8a4.5 4.5 0 0 1 0 9H19M24.4 27.4 29.8 34" fill="none" stroke="#222f8a" stroke-width="4" stroke-linejoin="round"/>
  </g></svg>`;
}
for (const [name, size, maskable] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['maskable-512.png', 512, true], ['apple-touch-icon.png', 180, true]] as const) {
  fs.writeFileSync(`public/icons/${name}`, new Resvg(svg(size, maskable)).render().asPng());
  console.log('wrote public/icons/' + name);
}
