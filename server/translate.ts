import crypto from 'node:crypto';

/**
 * Auto-translation of Admin → Messages templates into Tamil/Hindi when a runner/vendor picks that
 * language and the admin has not written that version. English is the source; the result is stored
 * back into the template variant (see ensureTemplateTranslation in logic.ts), so it is translated
 * once and then served instantly. Providers: MyMemory (no key) first, Google Translate (unofficial
 * gtx endpoint) as fallback. RUNPASS_MT_BASE_URL overrides the MyMemory endpoint (used by tests with
 * a local fake); RUNPASS_AUTO_TRANSLATE=off disables the whole thing. Any failure returns null and
 * the caller simply falls back to the English text.
 */
export type AutoLang = 'ta' | 'hi';

export const autoTranslateEnabled = () => !['off', '0', 'false'].includes((process.env.RUNPASS_AUTO_TRANSLATE ?? '').toLowerCase());

const cache = new Map<string, string>();
const failedAt = new Map<string, number>();
const NEGATIVE_MS = 60_000; // don't hammer a down provider on every page view
const MAX_CHUNK = 1500;

const keyOf = (target: string, text: string) => `${target}:${crypto.createHash('sha256').update(text).digest('hex')}`;

const decodeEntities = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function fetchJson(url: URL, timeoutMs = 9_000): Promise<unknown> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'RunPass auto-translate', Accept: 'application/json' }, signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function myMemory(text: string, target: AutoLang, base: string): Promise<string> {
  const url = new URL(base);
  url.searchParams.set('q', text);
  url.searchParams.set('langpair', `en|${target}`);
  const email = process.env.RUNPASS_MT_EMAIL;
  if (email) url.searchParams.set('de', email);
  const j = (await fetchJson(url)) as { responseStatus?: number; quotaFinished?: boolean; responseData?: { translatedText?: unknown } };
  if (j.responseStatus !== 200 || j.quotaFinished) throw new Error('MyMemory unavailable/quota');
  const out = j.responseData?.translatedText;
  if (typeof out !== 'string' || !out.trim()) throw new Error('MyMemory empty');
  return decodeEntities(out.trim());
}

async function google(text: string, target: AutoLang): Promise<string> {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', 'en');
  url.searchParams.set('tl', target);
  url.searchParams.set('dt', 't');
  url.searchParams.set('q', text);
  const j = (await fetchJson(url)) as [[Array<[string, string]>]];
  const out = (j?.[0] ?? []).map((seg) => seg?.[0] ?? '').join('');
  if (!out.trim()) throw new Error('Google empty');
  return out.trim();
}

/** One chunk: the configured endpoint only, else MyMemory → Google. Null when every provider fails. */
async function translateChunk(text: string, target: AutoLang): Promise<string | null> {
  const fk = keyOf(target, text);
  const failed = failedAt.get(fk);
  if (failed && Date.now() - failed < NEGATIVE_MS) return null;
  const configured = process.env.RUNPASS_MT_BASE_URL?.trim();
  try {
    const out = configured ? await myMemory(text, target, configured) : await myMemory(text, target, 'https://api.mymemory.translated.net/get').catch(() => google(text, target));
    return out;
  } catch {
    failedAt.set(fk, Date.now());
    return null;
  }
}

/** Group lines into ≤MAX_CHUNK pieces (long single lines are hard-split at spaces). */
function chunkText(text: string): string[] {
  const pieces: string[] = [];
  let cur = '';
  const flush = () => { if (cur.trim()) pieces.push(cur); cur = ''; };
  for (const line of text.split('\n')) {
    if (line.length > MAX_CHUNK) {
      flush();
      let rest = line;
      while (rest.length > MAX_CHUNK) {
        let cut = rest.lastIndexOf(' ', MAX_CHUNK);
        if (cut < MAX_CHUNK * 0.4) cut = MAX_CHUNK;
        pieces.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      if (rest.trim()) pieces.push(rest.trim());
      continue;
    }
    if (cur && cur.length + 1 + line.length > MAX_CHUNK) flush();
    cur = cur ? `${cur}\n${line}` : line;
  }
  flush();
  return pieces;
}

const mapLimit = async <T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> => {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += limit) {
    const batch = await Promise.all(items.slice(i, i + limit).map(fn));
    out.push(...batch);
    if (batch.some((v) => v == null)) break; // a failed chunk fails the whole text: stop early
  }
  return out;
};

/**
 * English → Tamil/Hindi, or null when it cannot be translated. {Placeholders} and URLs are swapped
 * for __RP_PH_n__ tokens first (machine translation leaves them alone) and restored afterwards.
 */
export async function autoTranslate(text: string, target: AutoLang): Promise<string | null> {
  if (!autoTranslateEnabled()) return null;
  const source = text.trim();
  if (!source || !/[A-Za-z]{2,}/.test(source)) return null;
  const ck = keyOf(target, source);
  const hit = cache.get(ck);
  if (hit) return hit;

  const tokens: string[] = [];
  const guarded = source.replace(/\{[A-Za-z0-9_]+\}|https?:\/\/[^\s]+/g, (m) => `__RP_PH_${tokens.push(m) - 1}__`);
  const chunks = chunkText(guarded);
  const done = await mapLimit(chunks, 3, (c) => translateChunk(c, target));
  if (done.length !== chunks.length || done.some((v) => v == null)) return null;
  const restored = done.join('\n').replace(/__RP_PH_(\d+)__/g, (m, i) => tokens[Number(i)] ?? m).trim();
  if (!restored || restored === source) return null; // provider echoed the English: treat as failure
  cache.set(ck, restored);
  if (cache.size > 500) cache.clear();
  return restored;
}
