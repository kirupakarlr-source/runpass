// Public link: a Cloudflare tunnel from this Mac → the RunPass API (which also serves the built app).
// Works from any network (mobile data too).
//
// Two kinds:
// - temporary (default): a free "quick tunnel" – a random *.trycloudflare.com address, no account needed.
//   Cloudflare gives a NEW address whenever the tunnel has to start again.
// - permanent: the user's own Cloudflare tunnel (a token from the Cloudflare dashboard + their hostname,
//   e.g. run.example.com). Same address – and the same QR codes – every time, for as long as they like.
//
// The link stays up until Stop is pressed:
// - it keeps running while RunPass restarts (the tunnel is its own process),
// - a watchdog brings it back if it drops (network lost, Mac woke up, RunPass started again after a reboot).
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ShareConfigInfo, ShareStatus } from '../shared/types.ts';

const BIN = process.env.CLOUDFLARED_BIN ?? path.resolve('bin/cloudflared');
const STATE = path.resolve(process.env.SHARE_STATE_FILE ?? 'data/share.json');
const CONFIG = STATE.replace(/\.json$/, '-config.json'); // data/share-config.json – holds the tunnel token (never sent to the browser)
const LOG = STATE.replace(/\.json$/, '.log');
const SKIP_BUILD = process.env.SHARE_SKIP_BUILD === '1'; // tests only
const WATCH_MS = Number(process.env.SHARE_WATCH_MS ?? 10_000);

export class ShareError extends Error {}

type Mode = 'temporary' | 'permanent';
interface State {
  pid: number; url: string; mode: Mode;
  startedAt: string; // the link as the admin sees it (kept across reconnects)
  tunnelStartedAt: string; // this tunnel process
  reconnects: number; lastReconnectAt?: string; urlChangedAt?: string;
  awakePid?: number;
}
interface Config { permanent?: { token: string; hostname: string } }

const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const readJson = <T>(f: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8')) as T;
  } catch {
    return null;
  }
};
const read = () => {
  const s = readJson<State>(STATE);
  if (s) {
    // a link made by an older RunPass: drop its old expiry
    s.mode ??= 'temporary';
    s.reconnects ??= 0;
    s.tunnelStartedAt ??= s.startedAt;
    save(s);
  }
  return s;
};
const save = (s: State) => fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
export function config(): Config {
  const c = readJson<Partial<Config>>(CONFIG) ?? {};
  return { ...(c.permanent?.token && c.permanent.hostname ? { permanent: c.permanent } : {}) };
}
const writeConfig = (c: Config) => {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(c, null, 2), { mode: 0o600 });
};
function configInfo(): ShareConfigInfo {
  const c = config();
  return { permanent: c.permanent ? { hostname: c.permanent.hostname, tokenHint: c.permanent.token.slice(-4) } : null };
}

let starting: Promise<ShareStatus> | null = null;
let reconnecting = false;

export function status(): ShareStatus {
  const base = { config: configInfo(), now: new Date().toISOString(), available: fs.existsSync(BIN) };
  if (starting) return { ...base, state: 'starting' };
  const s = read();
  if (s) {
    const info = { url: s.url, mode: s.mode, startedAt: s.startedAt, reconnects: s.reconnects, lastReconnectAt: s.lastReconnectAt, urlChangedAt: s.urlChangedAt };
    if (alive(s.pid)) return { ...base, state: 'live', ...info };
    return { ...base, state: 'reconnecting', ...info }; // the watchdog brings it back
  }
  return { ...base, state: 'off' };
}

const run = (cmd: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const c = spawn(cmd, args, { stdio: 'ignore', env: process.env });
    c.on('error', reject);
    c.on('exit', (code) => (code === 0 ? resolve() : reject(new ShareError(`${cmd} ${args.join(' ')} failed (${code})`))));
  });

export function start(apiPort: number): Promise<ShareStatus> {
  const now = status();
  if (now.state === 'live') return Promise.resolve(now);
  starting ??= (async () => {
    if (!fs.existsSync(BIN)) throw new ShareError('cloudflared is missing (runpass/bin/cloudflared). See README "Share link".');
    if (!SKIP_BUILD) await run('npx', ['vite', 'build', '--logLevel', 'error']); // phones get the fast, bundled app
    const c = config();
    const t = await spawnTunnel(apiPort, c);
    const at = new Date();
    const s: State = { ...t, startedAt: at.toISOString(), tunnelStartedAt: at.toISOString(), reconnects: 0 };
    keepAwake(s);
    save(s);
    return status();
  })().finally(() => (starting = null));
  return starting;
}

/** Starts cloudflared (detached: it outlives RunPass restarts) and waits until the link works. */
async function spawnTunnel(apiPort: number, c: Config): Promise<{ pid: number; url: string; mode: Mode }> {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.writeFileSync(LOG, '');
  const out = fs.openSync(LOG, 'a');
  const perm = c.permanent;
  const tunnel: ChildProcess = spawn(BIN, perm
    ? ['tunnel', '--no-autoupdate', 'run', '--url', `http://localhost:${apiPort}`]
    : ['tunnel', '--no-autoupdate', '--url', `http://localhost:${apiPort}`], {
    detached: true,
    stdio: ['ignore', out, out],
    env: perm ? { ...process.env, TUNNEL_TOKEN: perm.token } : process.env, // the token stays out of the process list
  });
  tunnel.unref();
  fs.closeSync(out);

  let url = '';
  for (let t = 0; t < 60_000 && !url; t += 500) {
    await new Promise((r) => setTimeout(r, 500));
    const log = fs.readFileSync(LOG, 'utf8');
    if (!alive(tunnel.pid)) {
      const why = perm && /unauthorized|invalid|token/i.test(log) ? 'Cloudflare refused the tunnel token – copy it again from the Cloudflare dashboard.' : 'Is the Mac online?';
      throw new ShareError(`The link could not start. ${why} ${log.slice(-300)}`);
    }
    if (perm) url = /Registered tunnel connection/.test(log) ? `https://${perm.hostname}` : '';
    else url = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? '';
  }
  if (!url) {
    process.kill(tunnel.pid!, 'SIGTERM');
    throw new ShareError('Cloudflare did not open the link within 60 s. Check the internet connection and try again.');
  }
  return { pid: tunnel.pid!, url, mode: perm ? 'permanent' : 'temporary' };
}

/** Keeps the Mac from sleeping while the link is live. Runs until Stop is pressed. */
function keepAwake(s: State) {
  for (const pid of [s.awakePid]) if (alive(pid)) process.kill(pid!, 'SIGTERM');
  if (process.platform === 'darwin') {
    // -i idle sleep, -s system sleep on power adapter; -w ties it to the tunnel process
    const awake = spawn('caffeinate', ['-i', '-s', '-w', String(s.pid)], { detached: true, stdio: 'ignore' });
    awake.unref();
    s.awakePid = awake.pid;
  }
}

function cleanup(s: State | null) {
  for (const pid of [s?.pid, s?.awakePid]) if (alive(pid)) process.kill(pid!, 'SIGTERM');
  fs.rmSync(STATE, { force: true });
}

export function stop(): ShareStatus {
  cleanup(read());
  return status();
}

/** Unlimited sharing: there is no time to extend. Kept for API compatibility. */
export function extend(): ShareStatus {
  return status();
}

/** Duration and the permanent tunnel. A live link switches over at once (permanent ↔ temporary). */
export async function setConfig(apiPort: number, b: { permanent?: unknown }): Promise<ShareStatus> {
  const c = config();
  let modeChanged = false;
  if (b.permanent === null) {
    modeChanged = !!c.permanent;
    delete c.permanent;
  } else if (b.permanent !== undefined) {
    const p = b.permanent as { token?: unknown; hostname?: unknown };
    const hostname = String(p.hostname ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)) throw new ShareError('Public hostname: like run.example.com (the one you set in Cloudflare)');
    if (/\.trycloudflare\.com$/.test(hostname)) throw new ShareError('Use your own hostname – trycloudflare.com addresses are the temporary ones');
    let token = String(p.token ?? '').trim().replace(/^.*--token\s+/, '').replace(/^.*TUNNEL_TOKEN=/, '').split(/\s+/)[0];
    if (!token && c.permanent) token = c.permanent.token; // hostname changed only
    if (!isTunnelToken(token)) throw new ShareError('Tunnel token: paste the long token from Cloudflare (Zero Trust → Networks → Tunnels → your tunnel → the install command). It starts with "ey".');
    modeChanged = !c.permanent || c.permanent.token !== token || c.permanent.hostname !== hostname;
    c.permanent = { token, hostname };
  }
  writeConfig(c);
  const s = read();
  if (s && modeChanged) {
    // switch the live link over now
    for (const pid of [s.pid, s.awakePid]) if (alive(pid)) process.kill(pid!, 'SIGTERM');
    const t = await spawnTunnel(apiPort, c);
    const next: State = { ...s, ...t, tunnelStartedAt: new Date().toISOString(), ...(t.url !== s.url ? { urlChangedAt: new Date().toISOString() } : {}) };
    keepAwake(next);
    save(next);
  }
  return status();
}

/** A Cloudflare tunnel token: base64 JSON with the account (a), tunnel id (t) and secret (s). */
function isTunnelToken(t: string) {
  if (!/^[A-Za-z0-9+/=_-]{60,4000}$/.test(t)) return false;
  try {
    const j = JSON.parse(Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof j.a === 'string' && typeof j.t === 'string' && typeof j.s === 'string';
  } catch {
    return false;
  }
}

/**
 * Watchdog (runs inside the API): brings a dropped link back indefinitely.
 * Also runs right after RunPass starts – a link from before a restart (or a Mac reboot) comes back by itself.
 * It never ends by itself; only Stop ends it.
 */
export function watch(apiPort: number, log: (m: string) => void = (m) => console.log(`[share] ${m}`)) {
  const tick = async () => {
    const s = read();
    if (!s || starting || reconnecting) return;
    if (alive(s.pid)) return;
    reconnecting = true;
    try {
      const t = await spawnTunnel(apiPort, config());
      const now = new Date().toISOString();
      const next: State = { ...s, ...t, tunnelStartedAt: now, reconnects: s.reconnects + 1, lastReconnectAt: now, ...(t.url !== s.url ? { urlChangedAt: now } : {}) };
      keepAwake(next);
      if (read()) save(next); // (unless Stop was pressed meanwhile)
      else cleanup(next);
      log(`link back${t.url !== s.url ? ` – new address ${t.url}` : ''}`);
    } catch (e) {
      log(`link down, retrying: ${(e as Error).message.slice(0, 160)}`);
    } finally {
      reconnecting = false;
    }
  };
  setTimeout(tick, 1000);
  setInterval(tick, WATCH_MS).unref();
}
