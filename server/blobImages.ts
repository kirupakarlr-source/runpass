import crypto from 'node:crypto';
import { put as blobPut, del as blobDel } from '@vercel/blob';

/**
 * Hosted image storage for production (Vercel) deployments.
 *
 * Behaviour by environment:
 *  - `BLOB_READ_WRITE_TOKEN` set (Vercel Blob store connected): base64 images sent by the admin UI
 *    are uploaded to Blob **privately** (stores are private by default) and the private blob URL
 *    is stored; browsers fetch via short-lived presigned GET URLs issued by the API endpoints.
 *    (Public stores remain supported: their URLs are served directly.)
 *  - No token (local Mac): the original data URL is returned unchanged, preserving today's
 *    local behaviour exactly (images served by /api/ads/:id/image etc.).
 *
 * Stored values may therefore be either a data URL (local/legacy) or an https:// Blob URL.
 * Readers handle all three: public URLs directly, private URLs via presigned redirect,
 * data URLs decoded by the image endpoints.
 */
export const blobEnabled = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim());

export interface DecodedImage { mime: string; buf: Buffer }

export function decodeDataUrl(value: string): DecodedImage | null {
  const m = value.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (!m) return null;
  try {
    return { mime: m[1], buf: Buffer.from(m[2], 'base64') };
  } catch {
    return null;
  }
}

/** Store one base64 data URL: Blob upload when enabled, otherwise returned unchanged. */
export async function storeImage(dataUrl: string, pathnamePrefix: string): Promise<string> {
  if (!blobEnabled() || !dataUrl.startsWith('data:')) return dataUrl;
  const decoded = decodeDataUrl(dataUrl);
  if (!decoded) return dataUrl;
  const ext = decoded.mime.includes('png') ? 'png' : decoded.mime.includes('webp') ? 'webp' : decoded.mime.includes('gif') ? 'gif' : 'jpg';
  const hash = crypto.createHash('sha256').update(decoded.buf).digest('hex').slice(0, 24);
  const pathname = `${pathnamePrefix}/${hash}.${ext}`;
  const blob = await blobPut(pathname, decoded.buf, {
    access: 'private',
    contentType: decoded.mime,
    addRandomSuffix: false,
    cacheControlMaxAge: 31536000,
  });
  return blob.url;
}

/** Best-effort delete of a hosted Blob URL (data URLs and unknown URLs are ignored). */
export async function deleteStoredImage(value: string | undefined | null): Promise<void> {
  if (!value || !blobEnabled() || !/^https?:\/\//.test(value)) return;
  try {
    await blobDel(value);
  } catch {
    /* best effort: a leaked blob is cheaper than failing the admin action */
  }
}

/** True when a stored image is a hosted https URL rather than a local data URL. */
export const isHostedImage = (v: string | undefined | null): boolean => Boolean(v && /^https?:\/\//.test(v));

/**
 * One-time sweep: move any legacy base64 images already inside the DB document
 * (migrated from Neon/local) into Blob, replacing them with hosted URLs.
 * Idempotent (hosted URLs are skipped) and best-effort per image: a failure leaves
 * that image as-is and retries next boot. Returns how many were migrated.
 */
export async function migrateImagesToBlob(data: {
  advertisements?: Array<{ imageUrl: string }>;
  settings?: { scratchCards?: Array<{ imageDataUrl?: string; products?: string[] }> } | null;
  print?: { template?: { image?: { url?: string }; exitImage?: { url?: string } } } | null;
}): Promise<number> {
  if (!blobEnabled()) return 0;
  let migrated = 0;
  const sweep = async (value: string, prefix: string): Promise<string> => {
    if (!value.startsWith('data:')) return value;
    try {
      const out = await storeImage(value, prefix);
      if (out !== value) migrated++;
      return out;
    } catch (e) {
      console.warn(`[blob] migration skipped one ${prefix} image:`, (e as Error).message);
      return value;
    }
  };
  for (const ad of data.advertisements ?? []) ad.imageUrl = await sweep(ad.imageUrl, 'ads');
  for (const card of data.settings?.scratchCards ?? []) {
    if (card.imageDataUrl) card.imageDataUrl = await sweep(card.imageDataUrl, 'scratch-cards');
    if (card.products) card.products = await Promise.all(card.products.map((img) => sweep(img, 'scratch-products')));
  }
  return migrated;
}

/** Extract the store pathname from a Blob URL (…vercel-storage.com/<pathname>), or null. */
export function pathnameOfBlobUrl(value: string): string | null {
  try {
    const u = new URL(value);
    if (!/vercel-storage\.com$/.test(u.hostname)) return null;
    return decodeURIComponent(u.pathname.replace(/^\//, ''));
  } catch { return null; }
}

/**
 * Short-lived signed GET URL for a private-store blob (browser fetches store→browser
 * directly; no function bandwidth). Returns null when Blob is disabled, the value is
 * not a Blob URL, or signing fails — callers fall back to streaming via `get`.
 */
export async function presignedGetUrl(value: string, ttlMs = 10 * 60_000): Promise<string | null> {
  if (!blobEnabled()) return null;
  const pathname = pathnameOfBlobUrl(value);
  if (!pathname) return null;
  try {
    const { issueSignedToken, presignUrl } = await import('@vercel/blob');
    const validUntil = Date.now() + ttlMs;
    const token = await issueSignedToken({ pathname, operations: ['get'], validUntil });
    const { presignedUrl } = await presignUrl(token, { operation: 'get', pathname, validUntil, access: 'private' });
    return presignedUrl;
  } catch (e) {
    console.warn('[blob] presign failed, falling back to streamed fetch:', (e as Error).message);
    return null;
  }
}
