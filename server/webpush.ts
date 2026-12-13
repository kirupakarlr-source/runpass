import crypto from 'node:crypto';
import type { Db } from './db.ts';
import type { PushSub } from '../shared/types.ts';

/**
 * Phone / browser notifications (Web Push, RFC 8030 / 8291 / 8292) with Node's own crypto – no extra package.
 * Keys (VAPID) are made once and kept in the data file. Each runner's browser gives us a subscription
 * (an address at Google / Apple / Mozilla / Microsoft's push service); we encrypt the message for that browser
 * and post it there. Only those push services are ever contacted.
 */
const b64u = (b: Buffer) => b.toString('base64url');
const unb64u = (s: string) => Buffer.from(s, 'base64url');

export function vapidKeys(db: Db): { publicKey: string; privateKey: string } {
  let v = db.data.settings?.vapid;
  if (!v) {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    v = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
    db.data.settings = { ...db.data.settings, vapid: v };
    db.writeSoon();
  }
  return v;
}

/** Only the browsers' real push services (and a local test server when PUSH_ALLOW_ANY_ENDPOINT=1). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /^web\.push\.apple\.com$/, /(^|\.)push\.apple\.com$/, /^android\.googleapis\.com$/];
export function validSubscription(raw: unknown): Omit<PushSub, 'at'> | null {
  const r = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof r?.endpoint !== 'string' || r.endpoint.length > 1000) return null;
  let url: URL;
  try { url = new URL(r.endpoint); } catch { return null; }
  const anyOk = process.env.PUSH_ALLOW_ANY_ENDPOINT === '1' && /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
  if (!anyOk && (url.protocol !== 'https:' || !PUSH_HOSTS.some((re) => re.test(url.hostname)))) return null;
  const p256dh = String(r.keys?.p256dh ?? ''), auth = String(r.keys?.auth ?? '');
  if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) return null;
  return { endpoint: r.endpoint, keys: { p256dh, auth } };
}

function vapidJwt(endpoint: string, keys: { publicKey: string; privateKey: string }): string {
  const pub = unb64u(keys.publicKey);
  const key = crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk',
  });
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: process.env.VAPID_SUBJECT || 'mailto:runpass@example.com',
  })));
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${b64u(sig)}`;
}

/** aes128gcm content encoding (RFC 8291): the message, readable only by that browser. */
export function encrypt(sub: Omit<PushSub, 'at'>, payload: Buffer): Buffer {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** Sends one notification. 'gone' = the browser unsubscribed (remove it). */
export async function sendPush(db: Db, sub: PushSub, message: { title: string; body: string; url: string; tag: string }): Promise<'ok' | 'gone' | 'failed'> {
  const keys = vapidKeys(db);
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        TTL: String(24 * 3600), Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        Authorization: `vapid t=${vapidJwt(sub.endpoint, keys)}, k=${keys.publicKey}`,
      },
      body: new Uint8Array(encrypt(sub, Buffer.from(JSON.stringify(message)))),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (!res.ok) console.warn(`[push] ${new URL(sub.endpoint).hostname} answered ${res.status}`);
    return res.ok ? 'ok' : 'failed';
  } catch (e) {
    console.warn(`[push] ${(e as Error).message}`);
    return 'failed';
  }
}
