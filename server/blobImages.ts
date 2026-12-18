import crypto from 'node:crypto';
import { put as blobPut, del as blobDel } from '@vercel/blob';

/**
 * Hosted image storage for production (Vercel) deployments.
 *
 * Behaviour by environment:
 *  - `BLOB_READ_WRITE_TOKEN` set (Vercel Blob store connected): base64 images sent by the admin UI
 *    are uploaded to Blob and the returned HTTPS URL is what gets stored in the DB document.
 *  - No token (local Mac): the original data URL is returned unchanged, preserving today's
 *    local behaviour exactly (images served by /api/ads/:id/image etc.).
 *
 * Stored values may therefore be either a data URL (local/legacy) or an https:// Blob URL.
 * Readers already handle both: hosted URLs are used directly, data URLs are decoded by the
 * image endpoints.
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
    access: 'public',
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
