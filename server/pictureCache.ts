import os from 'node:os';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';

/**
 * Bib / certificate / barcode pictures for runners' pages – drawn once, then reused.
 *  - Kept in memory (newest first) up to PICTURE_CACHE_MB (default 200 MB); the least recently used go first.
 *  - Asked for by many at the same moment: drawn once, everyone gets that one.
 *  - At most RENDER_MAX drawings at a time (default: one per drawing thread).
 *  - Each picture has a version tag (ETag): a phone that already has it gets "304 not changed" – no bytes sent.
 */
const MAX_BYTES = Number(process.env.PICTURE_CACHE_MB || 200) * 1024 * 1024;
const RENDER_MAX = Math.max(1, Number(process.env.RENDER_MAX) || Math.max(2, os.availableParallelism() - 2)); // drawing is on its own threads (renderPool), so this only bounds memory

const cache = new Map<string, Buffer>(); // Map keeps insertion order: first = least recently used
let bytes = 0;
const pending = new Map<string, Promise<Buffer>>();
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= RENDER_MAX) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Fields in a fixed order: the hosted database changes it, and every server must come to the same version tag. */
const inOrder = (_key: string, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
/** A short version tag for everything that changes how a picture looks. */
export const pictureKey = (...parts: unknown[]) => crypto.createHash('sha1').update(JSON.stringify(parts, inOrder)).digest('base64url').slice(0, 22);

/** The picture for this key: from memory, or drawn (once, however many ask at the same moment). */
export function picture(key: string, draw: () => Promise<Buffer>): Promise<Buffer> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key); // move to the newest end
    cache.set(key, hit);
    return Promise.resolve(hit);
  }
  let p = pending.get(key);
  if (!p) {
    p = slot(draw).then((buf) => {
      cache.set(key, buf);
      bytes += buf.length;
      for (const [k, b] of cache) {
        if (bytes <= MAX_BYTES) break;
        cache.delete(k);
        bytes -= b.length;
      }
      return buf;
    }).finally(() => pending.delete(key));
    pending.set(key, p);
  }
  return p;
}

/** Sends a picture with its version tag; "304 not changed" (and no drawing at all) when the phone already has it. */
export async function sendPicture(req: Request, res: Response, key: string, type: string, draw: () => Promise<Buffer>) {
  res.set({ etag: `"${key}"`, 'cache-control': 'private, no-cache' });
  if (req.headers['if-none-match'] === `"${key}"`) return res.status(304).end();
  const buf = await picture(key, draw);
  res.type(type).send(buf);
}

/** For the status line / tests. */
export const pictureStats = () => ({ cached: cache.size, mb: Math.round(bytes / 1048576), drawing: running, waiting: waiting.length });
