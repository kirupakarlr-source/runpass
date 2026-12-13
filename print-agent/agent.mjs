#!/usr/bin/env node
/**
 * RunPass print agent – runs on the computer the printer is connected to.
 *
 *   node print-agent/agent.mjs
 *
 * Talks to RunPass over HTTP(S) with the agent key (Authorization: Bearer …), takes print jobs one
 * at a time, turns each label into ESC/POS commands and sends them to the printer:
 *   Wi-Fi / network  raw TCP, port 9100 (ESC/POS network printers)
 *   Bluetooth        the printer's serial port (/dev/cu.<name>, after pairing in System Settings)
 *   USB              a CUPS printer queue (sent raw), or a USB serial / /dev/usb/lp device
 *
 * A job is only reported PRINTED after the printer accepted every byte. Confirmations are written to
 * a small journal file first, so a crash or lost connection never loses one (they're re-sent on start).
 * Everything reconnects by itself: RunPass restarting, Wi-Fi drops, printer switched off and on.
 *
 * Settings (environment):
 *   RUNPASS_URL        default http://localhost:4000 (another computer: the RunPass Share link / LAN URL)
 *   RUNPASS_AGENT_KEY  the key from Admin → Printer (default: read from ../data/agent.key on this Mac)
 *   AGENT_JOURNAL      default ../data/agent-journal.json
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const VERSION = '1.0.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const URL_BASE = (process.env.RUNPASS_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const KEY_FILE = path.resolve(process.env.PRINT_AGENT_KEY_FILE ?? path.join(HERE, '../data/agent.key'));
const JOURNAL = path.resolve(process.env.AGENT_JOURNAL ?? path.join(HERE, '../data/agent-journal.json'));
const HEARTBEAT_MS = Number(process.env.AGENT_HEARTBEAT_MS ?? 2000);
const DISCOVER_MS = Number(process.env.AGENT_DISCOVER_MS ?? 3000); // a printer just added in macOS shows up in RunPass within a few seconds
const CONNECT_TIMEOUT_MS = Number(process.env.AGENT_CONNECT_TIMEOUT_MS ?? 5000);
const PAGE_TIMEOUT_MS = Number(process.env.AGENT_PAGE_TIMEOUT_MS ?? 90_000); // macOS printers: a page not out by then is cancelled and reported
const STUCK_MS = Number(process.env.AGENT_STUCK_MS ?? 120_000); // a job sitting in the Mac's queue this long = the printer is stuck

const log = (...a) => console.log(`[print-agent] ${new Date().toLocaleTimeString()}`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = () => (process.env.RUNPASS_AGENT_KEY || (fs.existsSync(KEY_FILE) ? fs.readFileSync(KEY_FILE, 'utf8').trim() : ''));

// ---------------- RunPass connection ----------------
let serverUp = null;
async function api(method, p, body) {
  const res = await fetch(`${URL_BASE}/api/agent${p}`, {
    method,
    headers: { Authorization: `Bearer ${key()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(p === '/claim' ? 90_000 : 15_000), // a full-colour A3 page at 600 dpi takes a moment
  });
  if (serverUp !== true) log(`connected to RunPass at ${URL_BASE}`);
  serverUp = true;
  if (res.status === 204) return null;
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error('RunPass refused the agent key (Admin → Printer → Agent key)'), { auth: true });
  if (!res.ok) throw Object.assign(new Error(json.error ?? `HTTP ${res.status}`), { status: res.status });
  return json;
}
function serverDown(e) {
  if (serverUp !== false) log(`waiting for RunPass (${e.auth ? e.message : e.cause?.code ?? e.message}) – retrying…`);
  serverUp = false;
}

// ---------------- journal (confirmations survive crashes) ----------------
function readJournal() {
  try {
    return JSON.parse(fs.readFileSync(JOURNAL, 'utf8'));
  } catch {
    return {};
  }
}
function writeJournal(j) {
  fs.mkdirSync(path.dirname(JOURNAL), { recursive: true });
  fs.writeFileSync(JOURNAL + '.tmp', JSON.stringify(j));
  fs.renameSync(JOURNAL + '.tmp', JOURNAL);
}
function journalSet(jobId, entry) {
  const j = readJournal();
  if (entry) j[jobId] = entry;
  else delete j[jobId];
  writeJournal(j);
}
/** Re-send results the server hasn't acknowledged yet. */
async function flushJournal() {
  for (const [jobId, e] of Object.entries(readJournal())) {
    if (e.phase === 'sending') {
      // Crashed while sending: we can't know if it printed. Leave it – RunPass marks it "not confirmed".
      journalSet(jobId, null);
      continue;
    }
    try {
      await api('POST', `/jobs/${encodeURIComponent(jobId)}/result`, e.result);
      journalSet(jobId, null);
    } catch (err) {
      if (err.status === 409 || err.status === 404) journalSet(jobId, null); // replaced or gone
      else throw err;
    }
  }
}

// ---------------- ESC/POS ----------------
function escpos(raster, paper) {
  const parts = [Buffer.from([0x1b, 0x40])]; // ESC @  initialise
  if (paper.commandSet === 'epson') {
    // GS ( K  fn 49: print density (-3 … +4 from darkness 1 … 8)
    const d = Math.max(-3, Math.min(4, paper.darkness - 4));
    parts.push(Buffer.from([0x1d, 0x28, 0x4b, 0x02, 0x00, 0x31, d < 0 ? 256 + d : d]));
  }
  const bytesPerRow = raster.widthDots / 8;
  const bits = Buffer.from(raster.bits, 'base64');
  for (let y = 0; y < raster.heightDots; y += 128) {
    const rows = Math.min(128, raster.heightDots - y);
    // GS v 0  raster bit image, sent in bands so small printer buffers keep up
    parts.push(Buffer.from([0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8]));
    parts.push(bits.subarray(y * bytesPerRow, (y + rows) * bytesPerRow));
  }
  let feed = Math.round((paper.feedMm * paper.dpi) / 25.4);
  while (feed > 0) {
    const n = Math.min(255, feed);
    parts.push(Buffer.from([0x1b, 0x4a, n])); // ESC J n  feed n dots
    feed -= n;
  }
  if (paper.cut) parts.push(Buffer.from([0x1d, 0x56, 0x42, 0x00])); // GS V 66 0  feed & cut
  return Buffer.concat(parts);
}

// ---------------- office printers (A4, A3 …): a 1-bit PNG at the exact size ----------------
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function rasterPng(raster, dpi) {
  const bpr = raster.widthDots / 8;
  const bits = Buffer.from(raster.bits, 'base64');
  const rows = Buffer.alloc((bpr + 1) * raster.heightDots);
  for (let y = 0; y < raster.heightDots; y++) {
    rows[y * (bpr + 1)] = 0; // filter: none
    for (let i = 0; i < bpr; i++) rows[y * (bpr + 1) + 1 + i] = ~bits[y * bpr + i] & 0xff; // PNG grey 1-bit: 0 = black
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(raster.widthDots, 0);
  ihdr.writeUInt32BE(raster.heightDots, 4);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // greyscale
  const phys = Buffer.alloc(9); // physical size, so the sheet prints at exactly the right size
  const ppm = Math.round(dpi / 0.0254);
  phys.writeUInt32BE(ppm, 0);
  phys.writeUInt32BE(ppm, 4);
  phys[8] = 1;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('pHYs', phys), pngChunk('IDAT', zlib.deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------- transports ----------------
class PrintError extends Error {
  constructor(message, sent) {
    super(message);
    this.sent = sent; // false = nothing reached the printer (safe to retry automatically)
  }
}
const isCups = (p) => p.transport === 'usb' && !p.address.startsWith('/dev/');
const hostPort = (a) => {
  const m = a.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  return { host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2] ?? 9100) };
};

function tcpConnect(address) {
  const { host, port } = hostPort(address);
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(); reject(new Error(`no answer from ${host}:${port}`)); }, CONNECT_TIMEOUT_MS);
    s.once('connect', () => { clearTimeout(t); resolve(s); });
    s.once('error', (e) => { clearTimeout(t); reject(new Error(`${host}:${port} ${e.code ?? e.message}`)); });
  });
}

async function probe(p) {
  if (p.transport === 'wifi') {
    // An office printer (Brother, HP, Canon …) prints every byte sent to port 9100 as a page – so it is never
    // contacted here; RunPass prints to office printers through macOS (Printers on this Mac).
    if (p.office) return { state: 'error', error: 'Office printer added by IP – remove it and pick it under “Printers on this Mac” (add it in System Settings → Printers first)' };
    let s;
    try {
      s = await tcpConnect(p.address);
    } catch (e) {
      return { state: 'offline', error: `Printer not reachable (${e.message})` };
    }
    // DLE EOT 4: paper roll sensor (real-time status). Many printers answer; silence is fine.
    const byte = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 800);
      s.once('data', (d) => { clearTimeout(t); resolve(d[0]); });
      s.on('error', () => {});
      s.write(Buffer.from([0x10, 0x04, 0x04]));
    });
    s.destroy();
    if (byte !== null && (byte & 0x60) === 0x60) return { state: 'error', error: 'Out of paper' };
    return { state: 'online' };
  }
  if (isCups(p)) return cupsState(p.address);
  // Bluetooth / USB serial device
  return fs.existsSync(p.address)
    ? { state: 'online' }
    : { state: 'offline', error: p.transport === 'bluetooth' ? 'Bluetooth printer not found – switch it on / pair it again' : 'USB printer unplugged' };
}

// ---------------- printers added on this Mac (CUPS) ----------------
// Only the Mac's own print system is asked (lpstat) – the printer itself is never contacted by these checks.
const C_ENV = { env: { ...process.env, LANG: 'C', LC_ALL: 'C' } };
const runC = (cmd, args) => new Promise((resolve) => execFile(cmd, args, C_ENV, (err, stdout, stderr) => resolve({ err: err ? String(stderr || err.message).trim() : '', out: String(stdout ?? '') })));
/** What macOS says the printer is waiting for, in plain words. */
const ALERTS = [
  [/media-(empty|needed)/, 'Out of paper – or it wants a different paper size. Look at the printer’s screen'],
  [/media-jam/, 'Paper jam – open the printer and remove the stuck paper'],
  [/(toner|marker-supply)-empty/, 'Out of toner / ink'],
  [/(door|cover)-open/, 'A cover is open on the printer'],
  [/offline|connecting-to-device|timed-out|not-responding/, 'The printer is switched off or not reachable – check its power and Wi-Fi / cable'],
];
async function cupsState(name) {
  const l = await runC('lpstat', ['-l', '-p', name]);
  if (l.err) return { state: 'offline', error: `Printer not found on this Mac (${l.err.slice(0, 120)}) – add it in System Settings → Printers` };
  if (/disabled/i.test(l.out.split('\n')[0] ?? '')) return { state: 'error', error: 'Printer is paused on this Mac – System Settings → Printers → open its queue → Resume' };
  const alerts = l.out.match(/^\s*Alerts:\s*(.*)$/m)?.[1] ?? '';
  const hit = ALERTS.find(([re]) => re.test(alerts));
  if (hit) return { state: 'error', error: hit[1] };
  // A page that has sat in the Mac's queue for minutes: the printer took it but isn't printing it
  const q = await runC('lpstat', ['-o', name]);
  const oldest = q.out.split('\n').map((x) => Date.parse(x.replace(/^\S+\s+\S+\s+\d+\s+/, ''))).filter(Number.isFinite).sort((a, b) => a - b)[0];
  if (oldest && Date.now() - oldest > STUCK_MS) {
    const n = q.out.trim().split('\n').length;
    return { state: 'error', error: `Stuck since ${new Date(oldest).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} – ${n} page${n === 1 ? '' : 's'} waiting in the Mac’s print queue. Look at the printer’s screen (paper size, paper, jam), or clear the queue in System Settings → Printers` };
  }
  return { state: 'online' };
}

/** The paper loaded in the printer, as macOS knows it (its default page size): name and size in mm. */
const PAGE_SIZES = { A3: [297, 420], A4: [210, 297], A5: [148, 210], A6: [105, 148], B5: [176, 250], ISOB5: [176, 250], Letter: [215.9, 279.4], Legal: [215.9, 355.6], Executive: [184.2, 266.7] };
async function trayPaper(name) {
  const r = await runC('lpoptions', ['-p', name, '-l']);
  const id = r.out.match(/^PageSize\/[^:]*:.*\*(\S+)/m)?.[1];
  const size = id && PAGE_SIZES[id];
  return size ? { id, widthMm: size[0], heightMm: size[1] } : null;
}
const sameSize = (a, b) => (Math.abs(a.widthMm - b.widthMm) < 1 && Math.abs(a.heightMm - b.heightMm) < 1) || (Math.abs(a.widthMm - b.heightMm) < 1 && Math.abs(a.heightMm - b.widthMm) < 1);
const fitsOn = (a, b) => (a.widthMm <= b.widthMm + 0.5 && a.heightMm <= b.heightMm + 0.5) || (a.widthMm <= b.heightMm + 0.5 && a.heightMm <= b.widthMm + 0.5);

/** Waits until macOS has finished the job (the page came out). Not done in time → cancelled, so it can't print later by surprise. */
async function waitForPage(id, name) {
  const until = Date.now() + PAGE_TIMEOUT_MS;
  while (Date.now() < until) {
    const r = await runC('lpstat', ['-W', 'not-completed', '-o', name]);
    if (!r.out.split('\n').some((x) => x.startsWith(`${id} `))) return;
    await sleep(1000);
  }
  await runC('cancel', [id]);
  const why = (await cupsState(name)).error;
  throw new PrintError(`Nothing came out of the printer in ${Math.round(PAGE_TIMEOUT_MS / 1000)} s, so the page was cancelled. ${why ?? 'Look at the printer’s screen (paper size, paper, jam)'} – then press Retry`, true); // not retried by itself: it would only get stuck again
}

/**
 * Office printer: macOS (CUPS) prints the image at 100 % from the top-left corner.
 * officePaper 'tray' (default): on the paper already in the printer (e.g. an A6 bib on A4) – a laser printer asked for
 * a size it hasn't got stops and waits for that paper, printing nothing. 'exact': a sheet of exactly the label's size.
 */
async function sendSheet(p, png, paper) {
  if (!isCups(p)) throw new PrintError('Office printer mode needs a printer added in macOS – pick it under Printers on this Mac when adding the printer', false);
  let media = `Custom.${paper.widthMm}x${paper.heightMm}mm`;
  let fit = false;
  const tray = paper.officePaper === 'exact' ? null : await trayPaper(p.address);
  if (tray && !sameSize(paper, tray)) {
    media = tray.id;
    fit = !fitsOn(paper, tray); // bigger than the loaded sheet: shrunk to fit rather than cut off
  }
  const id = await new Promise((resolve, reject) => {
    const lp = spawn('lp', ['-d', p.address, '-o', `media=${media}`, '-o', `ppi=${paper.dpi}`, '-o', 'position=top-left', '-o', `fit-to-page=${fit}`, '-t', 'RunPass label']);
    let err = '';
    let out = '';
    lp.stdout.on('data', (d) => (out += d));
    lp.stderr.on('data', (d) => (err += d));
    lp.on('error', (e) => reject(new PrintError(`lp: ${e.message}`, false)));
    lp.on('close', (code) => (code === 0 ? resolve(out.match(/request id is (\S+)/)?.[1]) : reject(new PrintError(`Printer refused the page: ${err.trim() || `lp exit ${code}`}`, false))));
    lp.stdin.end(png);
  });
  if (id) await waitForPage(id, p.address); // reported Printed only once the page is out
}

async function send(p, data) {
  if (p.transport === 'wifi') {
    let s;
    try {
      s = await tcpConnect(p.address);
    } catch (e) {
      throw new PrintError(`Printer not reachable (${e.message})`, false);
    }
    await new Promise((resolve, reject) => {
      s.on('error', (e) => reject(new PrintError(`Connection lost while printing (${e.code ?? e.message})`, true)));
      s.end(data, () => resolve()); // all bytes handed to the printer
    });
    s.destroy();
    return;
  }
  if (isCups(p)) {
    await new Promise((resolve, reject) => {
      const lp = spawn('lp', ['-d', p.address, '-o', 'raw']);
      let err = '';
      lp.stderr.on('data', (d) => (err += d));
      lp.on('error', (e) => reject(new PrintError(`lp: ${e.message}`, false)));
      lp.on('close', (code) => (code === 0 ? resolve() : reject(new PrintError(`USB printer refused the job: ${err.trim() || `lp exit ${code}`}`, false))));
      lp.stdin.end(data);
    });
    return;
  }
  // Bluetooth / serial: opening the port connects to the printer (can take a few seconds).
  const opened = fs.promises.open(p.address, 'w');
  const fh = await Promise.race([opened, sleep(15_000).then(() => null)]).catch((e) => {
    throw new PrintError(`Could not open ${p.address} (${e.code ?? e.message})`, false);
  });
  if (!fh) {
    opened.then((f) => f.close()).catch(() => {});
    throw new PrintError('Bluetooth printer did not answer – is it on and in range?', false);
  }
  try {
    for (let i = 0; i < data.length; i += 4096) await fh.write(data.subarray(i, i + 4096));
  } catch (e) {
    throw new PrintError(`Connection lost while printing (${e.code ?? e.message})`, true);
  } finally {
    await fh.close().catch(() => {});
  }
}

// ---------------- device discovery ----------------
function discover() {
  const serial = [];
  try {
    for (const n of fs.readdirSync('/dev')) {
      if (n.startsWith('cu.') && !/Bluetooth-Incoming-Port|debug-console|wlan-debug|BLTH|Bluetooth-Modem/i.test(n)) {
        serial.push({ path: `/dev/${n}`, kind: /usb|serial|wch|slab|ch34|ftdi/i.test(n) ? 'usb' : 'bluetooth' });
      }
    }
    if (fs.existsSync('/dev/usb')) for (const n of fs.readdirSync('/dev/usb')) if (n.startsWith('lp')) serial.push({ path: `/dev/usb/${n}`, kind: 'usb' });
  } catch {}
  const run = (args) => new Promise((resolve) => execFile('lpstat', args, { env: { ...process.env, LANG: 'C', LC_ALL: 'C' } }, (err, stdout) => resolve(err ? '' : String(stdout))));
  // every printer added on this Mac (System Settings → Printers): its address, its real name and whether it is ready
  return Promise.all([run(['-v']), run(['-l', '-p'])]).then(([v, l]) => {
    const info = new Map();
    let cur = null;
    for (const line of l.split('\n')) {
      const p = line.match(/^printer (\S+) (.*)$/);
      if (p) { cur = { ready: !/disabled/i.test(p[2]) }; info.set(p[1], cur); continue; }
      const d = line.match(/^\s+Description:\s*(.*)$/);
      if (cur && d) cur.description = d[1].trim();
    }
    const cups = [];
    for (const line of v.split('\n')) {
      const m = line.match(/^device for (.+?):\s*(\S+)/);
      if (m) cups.push({ name: m[1], uri: m[2], usb: m[2].startsWith('usb:'), ...(info.get(m[1]) ?? {}) });
    }
    return { serial, cups };
  });
}

// ---------------- main loops ----------------
// Every printer RunPass lists gets its own worker: printers print at the same time,
// each one job after another. A heartbeat checks all printers and reports them.
const AGENT_ID = `${os.hostname()}#${process.pid}`;
let printers = new Map(); // id → config from RunPass
const states = new Map(); // id → { state, error }
const busy = new Set(); // ids printing right now (not probed meanwhile: many printers take one connection at a time)
const workers = new Set();
let devices = { serial: [], cups: [] };
let lastDiscover = 0;
const desc = (p) => `${p.name} (${p.transport} ${p.address})`;

async function probeAll() {
  await Promise.all([...printers.values()].map(async (p) => {
    if (!p.enabled || busy.has(p.id)) return;
    const before = states.get(p.id)?.state;
    // Nothing to print (or printing stopped): leave the printer alone – no connection, no status question.
    // (An office printer typed in by IP keeps its warning; it is never contacted anyway.)
    // Printers on this Mac are checked even when idle (only macOS is asked), so a stuck queue shows straight away.
    let now = p.active === false && !(p.transport === 'wifi' && p.office) && !isCups(p) ? { state: 'standby' } : await probe(p);
    if (p.active === false && now.state === 'online') now = { state: 'standby' };
    states.set(p.id, now);
    if (before !== now.state) log(`${p.name}: ${now.state}${now.error ? ` – ${now.error}` : ''}`);
  }));
}

async function heartbeat() {
  if (Date.now() - lastDiscover > DISCOVER_MS) {
    devices = await discover();
    lastDiscover = Date.now();
  }
  await probeAll();
  const report = {};
  for (const [id, p] of printers) if (p.enabled && states.has(id)) report[id] = states.get(id);
  const r = await api('POST', '/heartbeat', { agentId: AGENT_ID, host: os.hostname(), version: VERSION, printers: report, devices });
  const next = new Map((r.printers ?? []).map((p) => [p.id, p]));
  for (const [id, p] of next) {
    const old = printers.get(id);
    if (!old) log(`printer added: ${desc(p)}${p.enabled ? '' : ' – disconnected'}`);
    else if (old.transport !== p.transport || old.address !== p.address || old.reconnectAt !== p.reconnectAt || old.enabled !== p.enabled) {
      log(`printer ${p.enabled ? 'reconnecting' : 'disconnected'}: ${desc(p)}`);
      states.delete(id); // check it again from scratch
    }
  }
  for (const [id, p] of printers) if (!next.has(id)) { log(`printer removed: ${desc(p)}`); states.delete(id); }
  printers = next;
  for (const id of printers.keys()) if (!workers.has(id)) worker(id);
}

/** One printer's loop: take its next job, print it, report – until RunPass removes the printer. */
async function worker(id) {
  workers.add(id);
  try {
    while (printers.has(id)) {
      try {
        if (!(await work(id))) await sleep(500);
      } catch (e) {
        serverDown(e);
        await sleep(2000);
      }
    }
  } finally {
    workers.delete(id);
  }
}

async function work(id) {
  const cfg = printers.get(id);
  if (!cfg?.enabled || states.get(id)?.state !== 'online') return false;
  const claim = await api('POST', '/claim', { printerId: id });
  if (!claim) return false;
  const { job, raster, paper } = claim;
  const p = claim.printer;
  busy.add(id);
  log(`job ${job.id} (${job.event}, attempt ${job.attempt}) → ${p.name}`);
  journalSet(job.id, { phase: 'sending', leaseId: job.leaseId });
  let result;
  try {
    if (claim.image) await sendSheet(p, Buffer.from(claim.image, 'base64'), paper); // full-colour page (office printers)
    else if (paper.commandSet === 'driver') await sendSheet(p, rasterPng(raster, paper.dpi), paper);
    else await send(p, escpos(raster, paper));
    result = { leaseId: job.leaseId, ok: true };
    log(`job ${job.id} printed on ${p.name}`);
  } catch (e) {
    result = { leaseId: job.leaseId, ok: false, sent: e.sent !== false, error: e.message };
    log(`job ${job.id} failed on ${p.name}: ${e.message}`);
    if (e.sent === false) states.set(id, { state: 'offline', error: e.message });
  } finally {
    busy.delete(id);
  }
  journalSet(job.id, { phase: 'done', result }); // saved before reporting
  try {
    await api('POST', `/jobs/${encodeURIComponent(job.id)}/result`, result);
    journalSet(job.id, null);
  } catch (e) {
    if (e.status === 409 || e.status === 404) journalSet(job.id, null);
    else throw e; // RunPass unreachable: the journal re-sends it on reconnect
  }
  return true;
}

const PID_FILE = process.env.AGENT_PID_FILE ?? path.join(HERE, '../data/agent.pid');
function singleInstance() {
  if (!PID_FILE) return;
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8'));
    if (pid && pid !== process.pid) {
      process.kill(pid, 0); // throws if it's gone
      log(`another print agent is already running (process ${pid}) – leaving it to do the printing`);
      process.exit(0);
    }
  } catch {}
  fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
  fs.writeFileSync(PID_FILE, String(process.pid));
  process.on('exit', () => { try { if (Number(fs.readFileSync(PID_FILE, 'utf8')) === process.pid) fs.rmSync(PID_FILE); } catch {} });
}

async function main() {
  singleInstance();
  log(`RunPass print agent ${VERSION} → ${URL_BASE}`);
  if (!key()) log(`no agent key yet (${KEY_FILE}) – start RunPass first, or set RUNPASS_AGENT_KEY`);
  for (;;) {
    try {
      await flushJournal();
      await heartbeat();
      await sleep(HEARTBEAT_MS);
    } catch (e) {
      serverDown(e);
      await sleep(2000);
    }
  }
}

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
main();
