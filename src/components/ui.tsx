import { Fragment } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { appLocale } from '../i18nRuntime.ts';
import { Icon } from './icons.tsx';

type Variant = 'primary' | 'brand' | 'mango' | 'danger' | 'outline' | 'ghost' | 'soft' | 'cloth';
type Size = 'sm' | 'md' | 'lg';

/** Buttons: 36 / 44 / 56 px tall (more with larger text); a long label wraps instead of being cut off. */
export const Button = ({
  variant = 'primary',
  size = 'md',
  block,
  className = '',
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; block?: boolean }) => (
  <button
    className={`btn btn-${variant} ${size === 'sm' ? 'btn-sm' : size === 'lg' ? 'btn-lg' : ''} ${block ? 'btn-block' : ''} ${className}`}
    {...p}
  />
);

/** Labelled text field. */
export const Input = ({ label, hint, className = '', ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode }) => (
  <label className={`block min-w-0 ${className}`}>
    <span className="field-label">{label}</span>
    <input className="field" {...p} />
    {hint && <span className="mt-1.5 block text-sm text-ink-2">{hint}</span>}
  </label>
);

export const Select = ({ label, children, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) => (
  <label className="block min-w-0">
    <span className="field-label">{label}</span>
    <select className="field" {...p}>{children}</select>
  </label>
);

/** White panel. `flush` removes the padding (for tables and edge-to-edge content). */
export const Card = ({ children, className = '', flush, ...rest }: { children: ReactNode; className?: string; flush?: boolean } & React.HTMLAttributes<HTMLElement>) => (
  <section className={`card ${flush ? 'overflow-hidden' : 'p-5 sm:p-6'} ${className}`} {...rest}>{children}</section>
);

export const SectionTitle = ({ title, sub, right }: { title: ReactNode; sub?: ReactNode; right?: ReactNode }) => (
  <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
    <div className="min-w-0 max-w-[65ch]">
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      {sub && <p className="mt-0.5 text-sm text-ink-2">{sub}</p>}
    </div>
    {right && <div className="flex shrink-0 flex-wrap items-center gap-2">{right}</div>}
  </div>
);

const NOTICE_ICON = { error: 'alert', warn: 'alert', ok: 'check', info: 'info' } as const;
export const Notice = ({ tone = 'info', children, ...p }: { tone?: 'error' | 'warn' | 'ok' | 'info'; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) => (
  <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : undefined} {...p}>
    <Icon name={NOTICE_ICON[tone]} className="mt-0.5 h-5 w-5" />
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);

/** The race bib: white paper with four pin holes and a coloured band. `className` styles the paper inside. */
export const Bib = ({ band, children, className = '', animate, ...rest }: { band?: ReactNode; children: ReactNode; className?: string; animate?: boolean } & React.HTMLAttributes<HTMLElement>) => (
  <section className={`bib ${animate ? 'pin-on' : ''}`} {...rest}>
    <div className="bib-paper overflow-hidden">
      {band && <div className="px-12 pb-2.5 pt-3.5 text-center text-lg font-bold leading-tight text-brand" style={{ fontStretch: '108%' }}>{band}</div>}
      <div className={className}>{children}</div>
    </div>
  </section>
);

/** Running stitch: `done` of `of` parts sewn. Sits on the cloth (or anywhere – it takes the text colour). */
export const Stitch = ({ done, of, className = '' }: { done: number; of: number; className?: string }) => (
  <div className={`stitch ${className}`} aria-hidden><i style={{ width: `${Math.round((Math.max(0, Math.min(done, of)) / of) * 100)}%` }} /></div>
);

/** Message body text sizes (Admin → Messages setting), applied on the runner page. */
export const MESSAGE_TEXT_SIZE_CLASS: Record<string, string> = {
  s: 'text-sm leading-snug', m: 'text-base leading-snug', l: 'text-lg leading-snug', xl: 'text-xl leading-snug',
};

/** Links inside message text (venue maps etc.) become tappable; trailing sentence punctuation stays outside. */
const linkify = (text: string, prefix: string) =>
  text.split(/(https?:\/\/[^\s<]+)/g).map((part, i) => {
    if (!/^https?:\/\//.test(part)) return <Fragment key={`${prefix}-${i}`}>{part}</Fragment>;
    const trail = part.match(/[.,;:!?]+$/)?.[0] ?? '';
    const url = trail ? part.slice(0, -trail.length) : part;
    return (
      <Fragment key={`${prefix}-${i}`}>
        <a href={url} target="_blank" rel="noreferrer" className="break-all font-semibold text-brand underline underline-offset-2">{url}</a>
        {trail}
      </Fragment>
    );
  });

/** Runner message text with WhatsApp-style inline formatting: *bold*, _italic_, ~strike~. */
export const FormattedText = ({ text }: { text: string }) => {
  const parts = text.split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g);
  return (
    <>
      {parts.map((part, i) =>
        /^\*.+\*$/.test(part) ? <b key={i}>{linkify(part.slice(1, -1), `${i}`)}</b>
        : /^_.+_$/.test(part) ? <i key={i}>{linkify(part.slice(1, -1), `${i}`)}</i>
        : /^~.+~$/.test(part) ? <s key={i}>{linkify(part.slice(1, -1), `${i}`)}</s>
        : <Fragment key={i}>{linkify(part, `${i}`)}</Fragment>,
      )}
    </>
  );
};

/** Brand mark: a small bib with two pin holes and an R. */
export const LogoMark = ({ className = 'h-9 w-9' }: { className?: string }) => (
  <svg viewBox="0 0 48 48" className={`shrink-0 ${className}`} aria-hidden>
    <rect width="48" height="48" rx="12" fill="#ffb81f" />
    <path fill="#fff" fillRule="evenodd" d="M12 9h24a4 4 0 0 1 4 4v22a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4V13a4 4 0 0 1 4-4Zm.8 6.6a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Zm22.4 0a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z" />
    <path d="M19 34V18.4h5.8a4.5 4.5 0 0 1 0 9H19M24.4 27.4 29.8 34" fill="none" stroke="#222f8a" strokeWidth="4" strokeLinejoin="round" />
  </svg>
);
export const Logo = () => (
  <span className="inline-flex items-center gap-2.5">
    <LogoMark />
    <span translate="no" className="logo-word text-xl font-bold leading-none" style={{ fontStretch: '110%' }}>RunPass</span>
  </span>
);

/** While a page finds out who is signed in: the mark on the cloth, never a blank screen. */
export const Splash = () => (
  <div className="cloth grid min-h-dvh place-items-center" role="status"><span className="flex flex-col items-center gap-3"><LogoMark className="h-16 w-16" /><span className="text-lg font-semibold">Loading…</span></span></div>
);

export const fmtTime = (iso?: string) =>
  iso ? new Date(iso).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';
/** "7:30 am" */
export const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' });
/** "26 Dec" – with the year only when it is not this year */
export const fmtDay = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};
export const fmtDateTime = (iso?: string) =>
  iso ? new Date(iso).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
