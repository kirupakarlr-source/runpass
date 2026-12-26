// Switches the whole running app to a language: <html lang>, Intl locale for dates, and every
// piece of UI text on every page (text nodes + placeholder/title/aria-label/alt), kept in sync as
// React renders. Dictionaries are public/i18n/<code>.json ({ s: exact strings, p: patterns }).
// Text that isn't in the dictionary (names, event names, people's messages) is left as written.
// Mark anything that must never change with translate="no" or class "notranslate".
export const LANGUAGES = [
  { code: 'en', name: 'English', native: 'English', locale: 'en-IN' },
  { code: 'ta', name: 'Tamil', native: 'தமிழ்', locale: 'ta-IN' },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी', locale: 'hi-IN' },
] as const;
export type LangCode = (typeof LANGUAGES)[number]['code'];
export const DEFAULT_LANGUAGE: LangCode = 'en';
export const isLanguageCode = (v: unknown): v is LangCode => LANGUAGES.some((l) => l.code === v);
export const languageOf = (code: string) => LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];

const STORE_KEY = 'runpass-lang';
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'] as const;
const SKIP_TAGS = new Set(['TITLE', 'HEAD', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'PRE', 'svg', 'SVG', 'TEMPLATE']);

interface Dict { s: Record<string, string>; p: Record<string, string> }
interface Compiled { re: RegExp; tr: string }

let current: LangCode = DEFAULT_LANGUAGE;
let locale = 'en-IN';
let strings = new Map<string, string>();
let patterns: Compiled[] = [];
let cache = new Map<string, string | null>();
let observer: MutationObserver | null = null;
const dictCache = new Map<string, Dict>();
// what each node said in English, and what we last wrote, so React updates are picked up and switching back works
const textOrig = new WeakMap<Text, { en: string; out: string }>();
const attrOrig = new WeakMap<Element, Map<string, { en: string; out: string }>>();

export const currentLanguage = () => current;
/** Locale for Intl / toLocale* calls in the UI. */
export const appLocale = () => locale;

export function storedLanguage(): LangCode | null {
  try { const v = localStorage.getItem(STORE_KEY); return isLanguageCode(v) ? v : null; } catch { return null; }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile(d: Dict) {
  strings = new Map(Object.entries(d.s));
  patterns = Object.entries(d.p)
    .map(([en, tr]) => ({ re: new RegExp('^' + esc(en).replace(/\\\{(\d+)\\\}/g, '(?<p$1>[\\s\\S]*?)') + '$'), tr, len: en.length }))
    .sort((a, b) => b.len - a.len);
  cache = new Map();
}

/** English → current language, or null when it isn't UI text we know. */
export function translateText(en: string): string | null {
  if (current === DEFAULT_LANGUAGE) return null;
  const key = en.replace(/\s+/g, ' ').trim();
  if (!key || !/\p{L}/u.test(key)) return null;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let out: string | null = strings.get(key) ?? null;
  if (out == null) {
    for (const { re, tr } of patterns) {
      const m = re.exec(key);
      if (!m) continue;
      out = tr.replace(/\{(\d+)\}/g, (_, i) => { const v = m.groups?.[`p${i}`] ?? ''; return strings.get(v.trim()) ?? v; });
      break;
    }
  }
  cache.set(key, out);
  return out;
}

function skipped(el: Element | null): boolean {
  for (let e = el; e; e = e.parentElement) {
    if (SKIP_TAGS.has(e.tagName) || e.getAttribute('translate') === 'no' || e.classList.contains('notranslate') || (e as HTMLElement).isContentEditable) return true;
  }
  return false;
}

function doText(node: Text) {
  const v = node.nodeValue ?? '';
  let rec = textOrig.get(node);
  if (!rec || v !== rec.out) rec = { en: v, out: v }; // first sight, or React wrote new English
  const tr = translateText(rec.en);
  const lead = rec.en.match(/^\s*/)![0], trail = rec.en.match(/\s*$/)![0];
  const next = tr == null ? rec.en : lead + tr + trail;
  rec.out = next;
  textOrig.set(node, rec);
  if (v !== next) node.nodeValue = next;
}

function doAttrs(el: Element) {
  let map = attrOrig.get(el);
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v == null) continue;
    let rec = map?.get(a);
    if (!rec || v !== rec.out) rec = { en: v, out: v };
    const next = translateText(rec.en) ?? rec.en;
    rec.out = next;
    (map ??= new Map()).set(a, rec);
    if (v !== next) el.setAttribute(a, next);
  }
  if (map) attrOrig.set(el, map);
}

function walk(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) { if (!skipped(root.parentElement)) doText(root as Text); return; }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  if (skipped(el)) return;
  doAttrs(el);
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE && (SKIP_TAGS.has((n as Element).tagName) || (n as Element).getAttribute('translate') === 'no' || (n as Element).classList.contains('notranslate')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) doText(n as Text);
    else doAttrs(n as Element);
  }
}

function observe() {
  observer?.disconnect();
  observer = new MutationObserver((muts) => {
    observer!.disconnect(); // our own writes shouldn't re-trigger
    for (const m of muts) {
      if (m.type === 'characterData') { if (!skipped(m.target.parentElement)) doText(m.target as Text); }
      else if (m.type === 'attributes') { if (!skipped(m.target as Element)) doAttrs(m.target as Element); }
      else m.addedNodes.forEach(walk);
    }
    reconnect();
  });
  reconnect();
}
function reconnect() {
  observer?.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
}

async function loadDict(code: LangCode): Promise<Dict> {
  const hit = dictCache.get(code);
  if (hit) return hit;
  // Ask whether the file changed (a tiny "304" when it did not); without a connection, the copy kept by the browser will
  // do. ("force-cache" alone kept showing the dictionary from someone's very first visit, so new texts stayed English.)
  const url = `/i18n/${encodeURIComponent(code)}.json`;
  const res = await fetch(url, { cache: 'no-cache' }).catch(() => fetch(url, { cache: 'force-cache' }));
  if (!res.ok) throw new Error(`No translations for ${code}`);
  const d = (await res.json()) as Dict;
  dictCache.set(code, d);
  return d;
}

/** Applies a language to the running page. Resolves once every page element is in that language. */
export async function applyLanguage(code: string): Promise<void> {
  const lang: LangCode = isLanguageCode(code) ? code : DEFAULT_LANGUAGE;
  try {
    const dict = lang === DEFAULT_LANGUAGE ? { s: {}, p: {} } : await loadDict(lang);
    current = lang;
    locale = languageOf(lang).locale;
    compile(dict);
    const html = document.documentElement;
    html.lang = lang === DEFAULT_LANGUAGE ? 'en-IN' : lang;
    html.dir = 'ltr';
    try { localStorage.setItem(STORE_KEY, lang); } catch { /* private mode */ }
    walk(document.body);
    observe();
  } finally {
    document.documentElement.classList.remove('i18n-pending');
  }
}

/** Inline <head> script: sets lang before first paint and hides the page until the dictionary is applied (max 1.5 s). */
export const i18nBootScript = `(function(){try{var l=localStorage.getItem("${STORE_KEY}");if(!l||l==="${DEFAULT_LANGUAGE}")return;var h=document.documentElement;h.lang=l;h.classList.add("i18n-pending");setTimeout(function(){h.classList.remove("i18n-pending")},1500)}catch(e){}})();`;
