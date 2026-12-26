// Phone link: serves RunPass over HTTPS on this Mac's Wi-Fi address (port 5443) so phones on the
// same Wi-Fi can open it and use the camera (browsers block cameras on plain http).
// Runs next to the normal http://localhost:5173 and uses the same API, so both show the same data.
import os from 'node:os';
import net from 'node:net';
import { spawn, execSync } from 'node:child_process';

const PORT = process.env.PHONE_PORT ?? '5443';
const ips = Object.entries(os.networkInterfaces())
  .flatMap(([name, list]) => (list ?? []).map((i) => ({ name, ...i })))
  .filter((i) => i.family === 'IPv4' && !i.internal);
const ip = (ips.find((i) => i.name === 'en0') ?? ips.find((i) => i.name === 'en1') ?? ips[0])?.address;
let host = '';
try { host = execSync('scutil --get LocalHostName', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* not a Mac */ }

if (!ip) console.log('[phone] Not connected to Wi-Fi – phone link unavailable until this computer joins a network.');
else {
  const base = `https://${ip}:${PORT}`;
  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────');
  console.log('  │  📱 Phone link (same Wi-Fi as this computer)');
  console.log(`  │     Volunteers: ${base}/volunteer/login`);
  console.log(`  │     Admin:      ${base}/admin`);
  console.log(`  │     Register:   ${base}/register`);
  if (host) console.log(`  │     (iPhone also: https://${host}.local:${PORT}/volunteer/login)`);
  console.log('  │  First visit: tap "Show details → visit this website" (Safari)');
  console.log('  │  or "Advanced → Proceed" (Chrome) once – the certificate is self-made.');
  console.log('  └──────────────────────────────────────────────────────────────');
  console.log('');
}

const inUse = await new Promise((resolve) => {
  const c = net.connect(Number(PORT), '127.0.0.1', () => { c.end(); resolve(true); });
  c.on('error', () => resolve(false));
});
if (inUse) {
  // Another phone link is already serving (e.g. an earlier `npm run phone`). Don't clash with it:
  // `concurrently -k` in `npm run dev` would stop everything if this exited with an error.
  console.log(`[phone] Port ${PORT} is already serving the phone link – using that one.`);
  setInterval(() => {}, 1 << 30);
} else startVite();

function startVite() {
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--bypass-lock'], { // node itself, so it works on Windows too
  stdio: 'inherit',
  env: { ...process.env, LAN: '1', WEB_PORT: PORT, VITE_CACHE_DIR: 'node_modules/.vite-phone' },
});
vite.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => vite.kill(sig));
}
