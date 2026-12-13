import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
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

const GlobeIcon = (
  <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 1 0 20 14.5 14.5 0 0 1 0-20ZM2 12h20" />
  </svg>
);

/** The small "🌐 தமிழ்" button for the top-right corner of every user-facing page. */
export function LanguageButton({ variant = 'liquid', testid = 'language-button' }: { variant?: 'liquid' | 'plain'; testid?: string }) {
  const { lang, openPicker } = useLanguage();
  const l = languageOf(lang);
  return (
    <button type="button" data-testid={testid} onClick={openPicker} aria-label="Language" title="Language"
      className={variant === 'plain'
        ? 'inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-2.5 text-sm font-semibold text-white backdrop-blur transition hover:bg-white/20'
        : 'liquid !h-10 px-2.5 !text-[13px]'}>
      {GlobeIcon}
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
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4 backdrop-blur-sm" onClick={onClose} data-testid="language-picker">
      <div className="glass w-full max-w-[380px] !bg-white/90 p-5 dark:!bg-slate-900/90" role="dialog" aria-modal="true" aria-label="Language" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold text-slate-900">Language</h2>
        <p className="mt-1 text-sm text-slate-500">Choose a language, then confirm. The whole app — every page, menu and message — switches to it.</p>
        <ul role="radiogroup" aria-label="Language" className="mt-4 space-y-1.5">
          {LANGUAGES.map((l, i) => {
            const on = l.code === picked;
            return (
              <li key={l.code}>
                <button type="button" ref={i === 0 ? firstRef : undefined} role="radio" aria-checked={on} data-testid={`language-option-${l.code}`}
                  onClick={() => setPicked(l.code)}
                  className={`flex w-full items-center gap-3 rounded-2xl border px-3.5 py-3 text-left transition ${on ? 'border-brand-500/40 bg-brand-50/70' : 'border-slate-900/10 bg-white/50 hover:bg-white/80 dark:border-white/15 dark:bg-white/5 dark:hover:bg-white/10'}`}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-slate-900" translate="no" lang={l.code}>{l.native}</span>
                    <span className="block truncate text-xs text-slate-500" translate="no">{l.name}</span>
                  </span>
                  {l.code === lang && <span className="pill pill-off shrink-0">Current</span>}
                  <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 ${on ? 'border-brand-600 bg-brand-600' : 'border-slate-900/20'}`} aria-hidden>
                    {on && <span className="h-2 w-2 rounded-full bg-white" />}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-5 flex gap-3">
          <button type="button" className="btn btn-ghost flex-1" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-brand flex-[2]" disabled={!changed} data-testid="language-confirm"
            aria-label={changed ? `Confirm ${languageOf(picked).name}` : 'Language unchanged'}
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
