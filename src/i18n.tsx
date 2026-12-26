import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './components/icons.tsx';
import { LANGUAGES, applyLanguage, isLanguageCode, languageOf, storedLanguage, type LangCode } from './i18nRuntime.ts';

const LangCtx = createContext<{ lang: LangCode; setLanguage: (c: LangCode) => void; openPicker: () => void }>({ lang: 'en', setLanguage: () => {}, openPicker: () => {} });
export const useLanguage = () => useContext(LangCtx);

/** Applies the device's saved language on start (English stays instant), and follows switches right away. */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<LangCode>(() => storedLanguage() ?? 'en');
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    if (lang === 'en') return;
    applyLanguage(lang).catch(() => { document.documentElement.classList.remove('i18n-pending'); });
  }, [lang]);

  const setLanguage = useCallback((code: LangCode) => {
    // record it first, so API requests fired by the re-render already carry the new language
    try { localStorage.setItem('runpass-lang', code); } catch { /* private mode */ }
    setLangState(code);
    applyLanguage(code).catch(() => { document.documentElement.classList.remove('i18n-pending'); });
    setPickerOpen(false);
  }, []);

  return (
    <LangCtx.Provider value={{ lang, setLanguage, openPicker: () => setPickerOpen(true) }}>
      {children}
      {pickerOpen && <LanguagePickerModal onClose={() => setPickerOpen(false)} />}
    </LangCtx.Provider>
  );
}

/** The "🌐 தமிழ்" button at the top-right of every user-facing page. */
export function LanguageButton({ testid = 'language-button', className = 'chip chip-cloth' }: { testid?: string; className?: string }) {
  const { lang, openPicker } = useLanguage();
  const l = languageOf(lang);
  return (
    <button type="button" data-testid={testid} onClick={openPicker} aria-label={`Language: ${l.native}`} title="Language" className={className}>
      <Icon name="globe" />
      <span translate="no" lang={l.code}>{l.native}</span>
    </button>
  );
}

function LanguagePickerModal({ onClose }: { onClose: () => void }) {
  const { lang, setLanguage } = useLanguage();
  const [picked, setPicked] = useState<LangCode>(lang);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const changed = picked !== lang;

  useEffect(() => { firstRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-[#0b0f2a]/70 p-4" onClick={onClose} data-testid="language-picker">
      <div className="card w-full max-w-[25rem] p-5" role="dialog" aria-modal="true" aria-label="Language" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-xl font-bold">Language</h2>
        <p className="mt-1 text-base text-ink-2">Every page and message changes to the language you choose.</p>
        <ul role="radiogroup" aria-label="Language" className="mt-4 space-y-2">
          {LANGUAGES.map((l, i) => {
            const on = l.code === picked;
            return (
              <li key={l.code}>
                <button type="button" ref={i === 0 ? firstRef : undefined} role="radio" aria-checked={on} data-testid={`language-option-${l.code}`}
                  onClick={() => setPicked(l.code)} className="choice min-h-[3.75rem] w-full !justify-start !px-4 text-left">
                  <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                    <span className="text-xl leading-snug" translate="no" lang={l.code}>{l.native}</span>
                    {l.name !== l.native && <span className="text-base font-medium opacity-85" translate="no">{l.name}</span>}
                  </span>
                  {on && <Icon name="check" className="h-6 w-6" />}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-5 flex gap-3">
          <button type="button" className="btn btn-ghost flex-1" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-brand flex-[2]" disabled={!changed} data-testid="language-confirm"
            onClick={() => setLanguage(picked)}>
            {changed ? <>Confirm · <span translate="no" lang={picked}>{languageOf(picked).native}</span></> : 'Confirm'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export { isLanguageCode };
