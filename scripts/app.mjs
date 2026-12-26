// RunPass.app launcher: builds the app, starts the API (which serves the built app on :4000)
// and the Wi-Fi phone link, then opens Admin in the browser.
// Anything already running (e.g. `npm run dev`) is reused instead of started twice.
// Stops everything it started – and any live Share link – when the app quits (SIGTERM).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..');
process.chdir(root);
const API = Number(process.env.API_PORT ?? 4000);
const ADMIN_URL = `http://localhost:${API}/admin`;
const children = [];
const log = (m) => console.log(`[runpass-app] ${new Date().toLocaleTimeString()} ${m}`);
/** Opens the page in the default browser (macOS, Windows, Linux). Not being able to is never an error. */
const openBrowser = (url) => {
  if (process.env.NO_OPEN === '1') return;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', windowsHide: true }).on('error', () => log(`open ${url} in your browser`));
};

const inUse = (port) =>
  new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => { s.end(); resolve(true); });
    s.on('error', () => resolve(false));
  });
const waitFor = async (port, ms) => {
  for (let t = 0; t < ms; t += 500) {
    if (await inUse(port)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
// Self-healing: anything that stops on its own (a crash) is started again within a second.
// Quick repeated crashes back off (1 s, 2 s, 4 s … up to 30 s) so a broken part can't spin.
let stopping = false;
const start = (name, cmd, args, tries = 0) => {
  const c = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  const began = Date.now();
  const tag = (d) => d.toString().split('\n').filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
  c.stdout.on('data', tag);
  c.stderr.on('data', tag);
  c.on('exit', (code) => {
    children.splice(children.indexOf(c), 1);
    if (stopping) return log(`${name} stopped (${code})`);
    const n = Date.now() - began > 60_000 ? 0 : tries + 1; // ran a minute fine → count afresh
    const wait = Math.min(30_000, 1000 * 2 ** Math.max(0, n - 1));
    log(`${name} stopped unexpectedly (${code}) – restarting in ${wait / 1000} s`);
    setTimeout(() => { if (!stopping) start(name, cmd, args, n); }, wait);
  });
  children.push(c);
};

function stopAll() {
  stopping = true;
  log('stopping…');
  // A live Share link is kept (same address): it works again as soon as RunPass is back, and ends by itself
  // when its time is up. Stop it in Admin → Share link.
  try {
    const s = JSON.parse(fs.readFileSync('data/share.json', 'utf8'));
    if (Date.parse(s.expiresAt) > Date.now()) log(`share link kept (${s.url}) until ${new Date(s.expiresAt).toLocaleString()} – stop it in Admin → Share link`);
  } catch { /* no link */ }
  children.forEach((c) => c.kill('SIGTERM'));
  setTimeout(() => process.exit(0), 2500);
}
process.on('SIGTERM', stopAll);
process.on('SIGINT', stopAll);

// One RunPass at a time: if a launcher is already running, just open Admin and leave.
const PID_FILE = 'data/app.pid';
const running = (() => {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8'));
    if (pid && pid !== process.pid) { process.kill(pid, 0); return pid; }
  } catch { /* none, or it's gone */ }
  return 0;
})();
if (running) {
  log(`RunPass is already running (process ${running}) – opening Admin. To restart: stop it first (Ctrl+C in its terminal, or quit the RunPass app).`);
  openBrowser(ADMIN_URL);
  setTimeout(() => process.exit(0), 500);
  await new Promise(() => {});
}
if (!fs.existsSync('.env') && fs.existsSync('.env.example')) { fs.copyFileSync('.env.example', '.env'); log('created .env from .env.example'); }
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(PID_FILE, String(process.pid));
process.on('exit', () => {
  try { if (Number(fs.readFileSync(PID_FILE, 'utf8')) === process.pid) fs.rmSync(PID_FILE); } catch { /* already gone */ }
});
log('building the app…');
try {
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
} catch {
  log('build failed – continuing with the previous build');
}

if (await inUse(API)) log(`another copy of the app (e.g. npm run dev) is already on :${API} – using it. Restart that one to load code changes.`);
else start('api', process.execPath, ['--import', 'tsx', 'server/index.ts']);
start('phone', process.execPath, ['scripts/phone.mjs']); // reuses a running phone link
start('printer', process.execPath, ['print-agent/agent.mjs']); // local print agent (steps aside if one is running)
if (await waitFor(API, 60_000)) {
  const ip = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  const line = (k, v) => console.log(`  │  ${k.padEnd(16)}${v}`);
  console.log('\n  ┌─ RunPass is running ───────────────────────────────────────────');
  line('Admin', ADMIN_URL);
  line('Register', `http://localhost:${API}/register`);
  line('Volunteers', `http://localhost:${API}/volunteer/login`);
  if (ip) line('Phones (Wi-Fi)', `https://${ip}:5443/volunteer/login`);
  line('Any network', 'Admin → Share link → Create link');
  line('Runner login', `http://localhost:${API}/login`);
  line('Printer', 'Admin → Printer  (print agent runs on this computer)');
  console.log('  │');
  console.log('  │  Press Ctrl+C to stop everything.');
  console.log('  └────────────────────────────────────────────────────────────────\n');
  openBrowser(ADMIN_URL);
} else log('the app did not start – see the messages above');
setInterval(() => {}, 1 << 30);
