import crypto from 'node:crypto';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';

/**
 * Password hashing on all CPU cores. bcryptjs is plain JavaScript – on the main thread every sign-up and login would
 * stop the whole server for ≈ 70 ms. Here each hash runs in a worker thread, so the server keeps answering and up to
 * one hash per core runs at the same time. Same bcrypt hashes as before (old passwords keep working).
 */
const bcryptPath = createRequire(import.meta.url).resolve('bcryptjs');
const SIZE = Math.max(1, Math.min(Number(process.env.HASH_WORKERS) || os.availableParallelism() - 1, 16));
const code = `
const { parentPort } = require('node:worker_threads');
const lib = require(${JSON.stringify(bcryptPath)});
const bcrypt = lib.default ?? lib;
parentPort.on('message', ({ id, op, a, b }) => {
  try {
    const r = op === 'hash' ? bcrypt.hashSync(a, b) : bcrypt.compareSync(a, b);
    parentPort.postMessage({ id, r });
  } catch (e) { parentPort.postMessage({ id, e: String((e && e.message) || e) }); }
});
parentPort.postMessage({ ready: true });`;
type Job = { id: number; op: 'hash' | 'compare'; a: string; b: string | number; resolve: (v: unknown) => void; reject: (e: Error) => void };
const queue: Job[] = [];
const idle: Worker[] = [];
const busy = new Map<Worker, Job>();
let started = false;
let nextId = 1;
function start() {
  started = true;
  for (let i = 0; i < SIZE; i++) spawn();
}
function spawn() {
  const w = new Worker(code, { eval: true });
  w.unref();
  w.on('message', (m: { ready?: boolean; id?: number; r?: unknown; e?: string }) => {
    if (m.ready) { idle.push(w); pump(); return; }
    const job = busy.get(w);
    busy.delete(w);
    idle.push(w);
    if (job) (m.e ? job.reject(new Error(m.e)) : job.resolve(m.r));
    pump();
  });
  w.on('error', (e) => {
    const job = busy.get(w);
    busy.delete(w);
    const at = idle.indexOf(w);
    if (at >= 0) idle.splice(at, 1);
    if (job) job.reject(e instanceof Error ? e : new Error(String(e)));
    spawn(); // replace it
  });
}
function pump() {
  while (idle.length && queue.length) {
    const w = idle.pop()!;
    const job = queue.shift()!;
    busy.set(w, job);
    w.postMessage({ id: job.id, op: job.op, a: job.a, b: job.b });
  }
}
const INLINE = Boolean(process.env.VERCEL); // serverless: run bcrypt inline (small pool, short calls)

function run<T>(op: Job['op'], a: string, b: string | number): Promise<T> {
  if (INLINE) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const bcrypt = (createRequire(import.meta.url)('bcryptjs') as any).default ?? createRequire(import.meta.url)('bcryptjs');
    try {
      return Promise.resolve(op === 'hash' ? bcrypt.hashSync(a, b) : bcrypt.compareSync(a, b));
    } catch (e) {
      return Promise.reject(e);
    }
  }
  if (!started) start();
  return new Promise<T>((resolve, reject) => {
    queue.push({ id: nextId++, op, a, b, resolve: resolve as (v: unknown) => void, reject });
    pump();
  });
}
/** bcrypt hash (same format as bcryptjs.hash). */
export const hashPassword = (password: string, rounds = 10) => run<string>('hash', password, rounds);
/** bcrypt check (same as bcryptjs.compare). */
export const checkPassword = (password: string, hash: string) => run<boolean>('compare', password, hash);
/** How many hashes are waiting (for the status line). */
export const hashQueueLength = () => queue.length;

/*
 * Runner passwords: native scrypt (Node's own C++ code on its thread pool – no JavaScript time on the main thread).
 * A runner password is 3 digits of their phone + 3 of the emergency phone + 3 random digits, so a slow hash adds
 * almost nothing against someone who knows the phones – what protects it is the 5-tries / 15-minute lock.
 * Format: scrypt$N$r$p$salt$hash (base64). Old bcrypt hashes keep working and are upgraded on the next login.
 */
const SCRYPT = { N: Number(process.env.RUNNER_HASH_N) || 1024, r: 8, p: 1, keylen: 32 }; // 1 MB, ≈ 2 ms: 9-digit passwords are guarded by the lock, not the hash
const scryptAsync = (pw: string, salt: Buffer, o: { N: number; r: number; p: number; keylen: number }) =>
  new Promise<Buffer>((resolve, reject) => crypto.scrypt(pw, salt, o.keylen, { N: o.N, r: o.r, p: o.p, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k))));
/** A runner's password hash (fast, native). */
export async function hashRunnerPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}
/** Checks a password against either kind of hash (scrypt for runners, bcrypt for staff and older runner logins). */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (stored.startsWith('scrypt$')) {
    const [, N, r, p, salt, hash] = stored.split('$');
    const want = Buffer.from(hash, 'base64');
    const got = await scryptAsync(password, Buffer.from(salt, 'base64'), { N: Number(N), r: Number(r), p: Number(p), keylen: want.length });
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  return checkPassword(password, stored);
}
/** An older (slow) hash that should be replaced after a successful login. */
export const isOldRunnerHash = (stored: string) => !stored.startsWith('scrypt$');
