import { Fragment } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { appLocale } from '../i18nRuntime.ts';

type Variant = 'primary' | 'brand' | 'danger' | 'glass' | 'ghost' | 'soft-brand';
type Size = 'sm' | 'md' | 'lg';

/** Buttons: 32 / 40 / 48 px tall, never wrap their label. */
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

/** Labelled text field, 44 px tall. */
export const Input = ({ label, hint, className = '', ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode }) => (
  <label className={`block min-w-0 ${className}`}>
    <span className="field-label">{label}</span>
    <input className="field" {...p} />
    {hint && <span className="mt-1.5 block text-xs text-slate-500">{hint}</span>}
  </label>
);

export const Select = ({ label, children, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) => (
  <label className="block min-w-0">
    <span className="field-label">{label}</span>
    <select className="field" {...p}>{children}</select>
  </label>
);

/** Glass panel. `flush` removes the padding (for tables and edge-to-edge content). */
export const Card = ({ children, className = '', flush, ...rest }: { children: ReactNode; className?: string; flush?: boolean } & React.HTMLAttributes<HTMLElement>) => (
  <section className={`glass ${flush ? 'overflow-hidden' : 'p-5 sm:p-6'} ${className}`} {...rest}>{children}</section>
);

export const SectionTitle = ({ title, sub, right }: { title: ReactNode; sub?: ReactNode; right?: ReactNode }) => (
  <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
    <div className="min-w-0">
      <h2 className="text-[17px] font-semibold leading-6 text-slate-900">{title}</h2>
      {sub && <p className="mt-0.5 text-sm text-slate-500">{sub}</p>}
    </div>
    {right && <div className="flex shrink-0 flex-wrap items-center gap-2">{right}</div>}
  </div>
);

export const Notice = ({ tone = 'info', children, ...p }: { tone?: 'error' | 'warn' | 'ok' | 'info'; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) => (
  <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : undefined} {...p}>{children}</div>
);

/** Message body text sizes (Admin → Messages setting), applied on the runner page. */
export const MESSAGE_TEXT_SIZE_CLASS: Record<string, string> = {
  s: 'text-[13px] leading-snug', m: 'text-sm leading-snug', l: 'text-base leading-snug', xl: 'text-lg leading-snug',
};

/** Links inside message text (venue maps etc.) become tappable; trailing sentence punctuation stays outside. */
const linkify = (text: string, prefix: string) =>
  text.split(/(https?:\/\/[^\s<]+)/g).map((part, i) => {
    if (!/^https?:\/\//.test(part)) return <Fragment key={`${prefix}-${i}`}>{part}</Fragment>;
    const trail = part.match(/[.,;:!?]+$/)?.[0] ?? '';
    const url = trail ? part.slice(0, -trail.length) : part;
    return (
      <Fragment key={`${prefix}-${i}`}>
        <a href={url} target="_blank" rel="noreferrer" className="break-all font-medium text-brand-700 underline decoration-brand-500/40 underline-offset-2 hover:decoration-brand-600">{url}</a>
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

/** Brand mark used on headers and login screens. */
export const Logo = ({ dark }: { dark?: boolean }) => (
  <span className="inline-flex min-w-0 items-center gap-2.5">
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 shadow-[inset_0_1px_0_rgb(255_255_255/0.35),0_4px_12px_-2px_rgb(220_35_40/0.5)]">
      <svg viewBox="0 0 20 14" className="h-3.5 w-5" fill="white" aria-hidden>
        {[0, 2.5, 4, 6.5, 8, 10.5, 12, 14.5, 17, 18.5].map((x, i) => <rect key={i} x={x} y="0" width={i % 3 === 0 ? 1.5 : 1} height="14" />)}
      </svg>
    </span>
    <span className={`truncate text-[17px] font-semibold tracking-tight ${dark ? 'text-white' : 'text-slate-900'}`}>RunPass</span>
  </span>
);

export const fmtTime = (iso?: string) =>
  iso ? new Date(iso).toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
export const fmtDateTime = (iso?: string) =>
  iso ? new Date(iso).toLocaleString(appLocale(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
