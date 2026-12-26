import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { languageOf } from '../i18nRuntime.ts';
import { useLanguage } from '../i18n.tsx';
import { typedMobile } from '../../shared/phone.ts';
import { Icon } from './icons.tsx';

/**
 * Form fields for people of every age: big, labelled, one job each. A mistake is explained in words right below the
 * field it belongs to, and screen readers hear the hint and the mistake together with the field.
 */
type Common = { label: string; hint?: ReactNode; error?: string };

const ErrorText = ({ id, children }: { id: string; children: ReactNode }) => (
  <span id={id} className="field-error" role="alert"><Icon name="alert" className="mt-0.5 h-5 w-5" /><span>{children}</span></span>
);

export function TextField({ label, hint, error, className = '', ...p }: Common & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="field-label">{label}</label>
      {hint && <span id={`${id}h`} className="field-hint">{hint}</span>}
      <input id={id} className={`field ${className}`} aria-invalid={!!error} aria-describedby={[hint && `${id}h`, error && `${id}e`].filter(Boolean).join(' ') || undefined} {...p} />
      {error && <ErrorText id={`${id}e`}>{error}</ErrorText>}
    </div>
  );
}

/** Indian mobile number. Takes "+91 …", "0 …", spaces and dashes in any form and keeps the ten digits. */
export function PhoneField({ value, onChange, ...p }: Common & { value: string; onChange: (digits: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return (
    <TextField type="tel" inputMode="numeric" autoComplete="tel" className="tracking-[0.06em] tabular-nums" {...p}
      value={value} onChange={(e) => onChange(typedMobile(e.target.value))} />
  );
}

/** Password with Show / Hide, so nobody has to type it blind. */
export function PasswordField(p: Common & InputHTMLAttributes<HTMLInputElement>) {
  const { label, hint, error, ...rest } = p;
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="field-label">{label}</label>
      {hint && <span id={`${id}h`} className="field-hint">{hint}</span>}
      <div className="relative">
        <input id={id} className="field pr-24" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={!!error} aria-describedby={hint ? `${id}h` : undefined} {...rest} type={shown ? 'text' : 'password'} />
        <button type="button" className="absolute inset-y-1.5 right-1.5 rounded-lg px-4 text-base font-semibold text-brand hover:bg-brand-tint" aria-pressed={shown} aria-controls={id} onClick={() => setShown((v) => !v)}>
          {shown ? 'Hide' : 'Show'}
        </button>
      </div>
      {error && <ErrorText id={`${id}e`}>{error}</ErrorText>}
    </div>
  );
}

/** Whole years from a YYYY-MM-DD date of birth to today ('' while not complete). */
export function ageFrom(dob: string): string {
  const m = dob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const now = new Date();
  let age = now.getFullYear() - Number(m[1]);
  if (now.getMonth() + 1 < Number(m[2]) || (now.getMonth() + 1 === Number(m[2]) && now.getDate() < Number(m[3]))) age--;
  return age >= 0 && age < 1000 ? String(age) : '';
}
/** Day, month and year as a real calendar date (YYYY-MM-DD); '' for 31 February and unfinished dates. */
export function isoDate(day: string, month: string, year: string): string {
  const [d, m, y] = [Number(day), Number(month), Number(year)];
  if (!d || !m || !/^\d{4}$/.test(year)) return '';
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return '';
  return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Date of birth as day, month and year. A calendar opens on today: someone born in 1958 has to page back 68 years.
 * Typing "14", picking "March" and typing "1958" is quicker at every age, and there is no day/month mix-up.
 */
export function DobField({ label, hint, error, value, onChange, showAge }: Common & { value: string; onChange: (iso: string) => void; showAge?: boolean }) {
  const id = useId();
  const { lang } = useLanguage();
  const split = (v: string) => { const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? { d: String(Number(m[3])), m: String(Number(m[2])), y: m[1] } : { d: '', m: '', y: '' }; };
  const [parts, setParts] = useState(() => split(value));
  const sent = useRef(value);
  useEffect(() => { if (value !== sent.current) { sent.current = value; setParts(split(value)); } }, [value]); // filled in from outside (a saved draft)
  const set = (patch: Partial<typeof parts>) => {
    const next = { ...parts, ...patch };
    setParts(next);
    sent.current = isoDate(next.d, next.m, next.y);
    onChange(sent.current);
  };
  const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2024, i, 15)).toLocaleDateString(languageOf(lang).locale, { month: 'long', timeZone: 'UTC' }));
  const num = (v: string, max: number) => v.replace(/\D/g, '').slice(0, max);
  const age = ageFrom(value);
  const common = { 'aria-invalid': !!error, 'aria-describedby': error ? `${id}e` : undefined };
  return (
    <fieldset className="min-w-0" aria-describedby={hint ? `${id}h` : undefined}>
      <legend className="field-label">{label}</legend>
      {hint && <span id={`${id}h`} className="field-hint">{hint}</span>}
      <div className="flex flex-wrap gap-2">{/* the year moves to a second line when large text needs the room */}
        <label className="w-[3.75rem]"><span className="mb-1 block text-sm text-ink-2">Day</span>
          <input className="field !px-2 text-center tabular-nums" inputMode="numeric" autoComplete="bday-day" value={parts.d} onChange={(e) => set({ d: num(e.target.value, 2) })} {...common} data-testid="dob-day" /></label>
        <label className="min-w-[7rem] flex-1"><span className="mb-1 block text-sm text-ink-2">Month</span>
          <select className={`field !pl-3 !pr-9 ${parts.m ? '' : '!text-ink-3'}`} autoComplete="bday-month" value={parts.m} onChange={(e) => set({ m: e.target.value })} {...common} data-testid="dob-month">
            <option value="">Choose</option>
            {months.map((m, i) => <option key={i} value={i + 1} translate="no">{m}</option>)}
          </select></label>
        <label className="w-[5.25rem]"><span className="mb-1 block text-sm text-ink-2">Year</span>
          <input className="field !px-2 text-center tabular-nums" inputMode="numeric" autoComplete="bday-year" value={parts.y} onChange={(e) => set({ y: num(e.target.value, 4) })} {...common} data-testid="dob-year" /></label>
      </div>
      {showAge && age && !error && <p className="mt-2 text-base font-semibold text-ok" data-testid="age" aria-live="polite">{`Age ${age}`}</p>}
      {error && <ErrorText id={`${id}e`}>{error}</ErrorText>}
    </fieldset>
  );
}

/** Pick one: big buttons in even rows. Arrow keys move between them, like any radio group. */
export function ChoiceField({ label, hint, error, options, value, onChange }: Common & { options: string[]; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const longest = Math.max(1, ...options.map((o) => o.length));
  const cols = longest <= 3 ? (options.length <= 5 ? options.length : 4) : longest <= 12 ? Math.min(2, options.length) : 1;
  const active = Math.max(0, options.indexOf(value));
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const n = (i + step + options.length) % options.length;
    onChange(options[n]);
    refs.current[n]?.focus();
  };
  return (
    <div className="min-w-0">
      <span className="field-label" id={`${id}l`}>{label}</span>
      {hint && <span id={`${id}h`} className="field-hint">{hint}</span>}
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} role="radiogroup" aria-labelledby={`${id}l`} aria-invalid={!!error} aria-describedby={error ? `${id}e` : hint ? `${id}h` : undefined}>
        {options.map((o, i) => (
          <button key={o} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={value === o} tabIndex={i === active ? 0 : -1}
            className="choice" onClick={() => onChange(o)} onKeyDown={(e) => onKey(e, i)}>{o}</button>
        ))}
      </div>
      {error && <ErrorText id={`${id}e`}>{error}</ErrorText>}
    </div>
  );
}

/** After a failed check: go to the first field that needs attention (choice buttons included). */
export function focusFirstMistake(root: ParentNode = document) {
  const bad = root.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!bad) return;
  const target = bad.getAttribute('role') === 'radiogroup' ? bad.querySelector<HTMLElement>('[tabindex="0"]') ?? bad : bad;
  target.focus({ preventScroll: true });
  (bad.closest('fieldset') ?? bad.parentElement ?? bad).scrollIntoView({ block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
