import { useCallback, useEffect, useState } from 'react';
import { data } from './data/index.ts';
import { CERT_FONTS, textEngine, type FontFiles, type TextEngine } from '../shared/certText.ts';

/**
 * The certificate's text engine in the browser: the same code and the same font files as on the server, so what the
 * editor shows is what runners get. Loaded only when the editor is opened; other scripts when a letter needs them.
 */
const files = new Map<string, Uint8Array>();
const asked = new Map<string, Promise<void>>();
const fetchFont = (file: string) => {
  let p = asked.get(file);
  if (!p) asked.set(file, (p = data.certificateFont(file).then((b) => { files.set(file, b); }, (e) => { asked.delete(file); throw e; })));
  return p;
};
const FIRST = Object.values(CERT_FONTS as Record<string, FontFiles>).flatMap((f) => [f.regular, f.bold, f.italic, f.boldItalic]).filter((f): f is string => !!f);
let starting: Promise<TextEngine> | null = null;
const start = () => (starting ??= Promise.all([import('harfbuzzjs'), ...FIRST.map(fetchFont)]).then(([hb]) => textEngine(hb, (f) => files.get(f))).catch((e) => { starting = null; throw e; }));

/** `version` changes when more letters have arrived and everything should be drawn again. */
export function useCertificateEngine(): { engine: TextEngine | null; version: number; error: string; retry: () => void } {
  const [engine, setEngine] = useState<TextEngine | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const retry = useCallback(() => { setError(''); start().then(setEngine, (e) => setError((e as Error).message)); }, []);
  useEffect(retry, [retry]);
  useEffect(() => { // after every drawing: was a letter missing?
    const missing = engine?.missing() ?? [];
    if (missing.length) Promise.all(missing.map(fetchFont)).then(() => setVersion((v) => v + 1), () => { /* drawn without them; tried again with the next change */ });
  });
  return { engine, version, error, retry };
}
