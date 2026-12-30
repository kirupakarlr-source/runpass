import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import { DEFAULT_FORM_QUESTIONS, NOTIFICATION_TEXT, type ChoiceQuota, type RegistrationInput, type RegQuestion } from '../../shared/types.ts';
import { Button, FormattedText, MESSAGE_TEXT_SIZE_CLASS, Notice } from '../components/ui.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { QrCode, downloadQrPng } from '../components/QrCode.tsx';
import { Badge, Credentials, RunnerShell, useRunnerManifest } from '../components/runner.tsx';
import { useLanguage } from '../i18n.tsx';

const EMPTY: RegistrationInput = { name: '', phone: '', dob: '', tshirtSize: '', gender: '', emergencyName: '', emergencyPhone: '' };
const today = () => new Date().toISOString().slice(0, 10);
/** Whole years from a YYYY-MM-DD date of birth to today ('' while not chosen). */
export function ageFrom(dob: string): string {
  const m = dob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const now = new Date();
  let age = now.getFullYear() - Number(m[1]);
  if (now.getMonth() + 1 < Number(m[2]) || (now.getMonth() + 1 === Number(m[2]) && now.getDate() < Number(m[3]))) age--;
  return age >= 0 && age < 1000 ? String(age) : '';
}
const digits = (v: string) => v.replace(/\D/g, '').slice(0, 10);

/**
 * Date of birth as three labelled boxes — Day (typed, 1–31) · Month (named dropdown) · Year
 * (typed) — plus a full-width "Choose from calendar" button that opens the native date picker
 * (a hidden real <input type=date>). Typing in Day/Year auto-advances DD → month → year;
 * choosing a month advances to Year. Commits a real YYYY-MM-DD value only while complete+valid.
 */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function DatePartsField({ value, min, max, invalid, label, onChange }: {
  value: string; min: string; max: string; invalid?: boolean; label: string; onChange: (iso: string) => void;
}) {
  type Seg = 'd' | 'm' | 'y';
  type Parts = Record<Seg, string>;
  const fromValue = (v: string): Parts => {
    const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? { y: m[1], m: m[2], d: m[3] } : { y: '', m: '', d: '' };
  };
  const [draft, setDraft] = useState<Parts>(() => fromValue(value));
  const refs = useRef<Partial<Record<Seg, HTMLInputElement | HTMLSelectElement | null>>>({});
  const pickerRef = useRef<HTMLInputElement | null>(null);

  // External changes (picker pick / reset) flow in here; our own typing echoes are recognised
  // because commit() adopts the exact same parts before the parent round-trips.
  const lastExternal = useRef(value);
  useEffect(() => {
    if (value === lastExternal.current) return;
    lastExternal.current = value;
    setDraft(fromValue(value));
  }, [value]);

  const commit = (next: Parts) => {
    setDraft(next);
    const iso = `${next.y}-${next.m}-${next.d}`;
    const probe = next.y.length === 4 && next.m.trim().length === 2 && next.d.trim().length === 2 ? iso.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
    const dt = probe ? new Date(Number(probe[1]), Number(probe[2]) - 1, Number(probe[3])) : null;
    const real = !!probe && dt!.getFullYear() === Number(probe[1]) && dt!.getMonth() === Number(probe[2]) - 1 && dt!.getDate() === Number(probe[3]);
    lastExternal.current = real && iso >= min && iso <= max ? iso : '';
    if (real && iso >= min && iso <= max) onChange(iso);
    else if (!next.y.trim() && !next.m.trim() && !next.d.trim()) onChange('');
  };
  const focusSeg = (s: Seg) => { const el = refs.current[s]; el?.focus(); if (el instanceof HTMLInputElement) el.select(); };
  const openPicker = () => {
    const picker = pickerRef.current;
    if (!picker) return;
    try { picker.showPicker(); } catch { /* picker unsupported: typing still works */ }
  };
  const onDayChange = (raw: string) => {
    const v = raw.replace(/\D/g, '');
    // read the other segments live from the DOM (state is stale mid type-through)
    const cur: Parts = {
      d: (refs.current.d as HTMLInputElement | null)?.value ?? draft.d,
      m: draft.m,
      y: (refs.current.y as HTMLInputElement | null)?.value ?? draft.y,
    };
    if (v.length === 1 && Number(v) >= 3) { commit({ ...cur, d: `0${v}` }); focusSeg('m'); return; } // "3" means the 3rd (days 32+ impossible)
    commit({ ...cur, d: v === '' ? '' : v.slice(0, 2) });
    if (v.length >= 2) focusSeg('m');
  };
  const onMonthChange = (v: string) => {
    commit({ ...draft, m: v });
    if (v) focusSeg('y');
  };
  const onYearChange = (raw: string) => {
    const v = raw.replace(/\D/g, '').slice(0, 4);
    const cur: Parts = {
      d: (refs.current.d as HTMLInputElement | null)?.value ?? draft.d,
      m: draft.m,
      y: (refs.current.y as HTMLInputElement | null)?.value ?? draft.y,
    };
    commit({ ...cur, y: v });
  };
  const boxCls = 'field !h-12 text-center font-mono text-lg font-semibold tabular-nums';
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return (
    <div>
      <div className="grid grid-cols-[58px_minmax(0,1fr)_84px] items-end gap-2" role="group" aria-label={label} data-testid="dob-parts">
        <label className="block min-w-0">
          <span className="field-label">Day</span>
          <input className={boxCls} data-dob-seg="d" data-testid="dob-dd" inputMode="numeric" autoComplete="bday-day" placeholder="DD"
            aria-label="Day of birth (DD)" aria-invalid={invalid} value={draft.d} maxLength={2}
            ref={(el) => { refs.current.d = el; }}
            onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); focusSeg('m'); } }}
            onChange={(e) => onDayChange(e.target.value)} />
        </label>
        <label className="block min-w-0">
          <span className="field-label">Month</span>
          <select className="field !h-12 min-w-0 truncate !pl-3 !pr-7" data-dob-seg="m" data-testid="dob-mm" autoComplete="bday-month"
            aria-label="Month of birth" aria-invalid={invalid} value={draft.m}
            ref={(el) => { refs.current.m = el; }}
            onChange={(e) => onMonthChange(e.target.value)}>
            <option value="">Choose</option>
            {MONTH_NAMES.map((name, i) => <option key={name} value={String(i + 1).padStart(2, '0')}>{name}</option>)}
          </select>
        </label>
        <label className="block min-w-0">
          <span className="field-label">Year</span>
          <input className={boxCls} data-dob-seg="y" data-testid="dob-yyyy" inputMode="numeric" autoComplete="bday-year" placeholder="YYYY"
            aria-label="Year of birth (YYYY)" aria-invalid={invalid} value={draft.y} maxLength={4}
            ref={(el) => { refs.current.y = el; }}
            onKeyDown={(e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); focusSeg('m'); } }}
            onChange={(e) => onYearChange(e.target.value)} />
        </label>
      </div>
      <button type="button" className="btn btn-glass mt-2 min-h-12 w-full gap-2 text-base font-semibold" onClick={openPicker} data-testid="dob-calendar-btn">
        <span aria-hidden>📅</span> Choose from calendar
      </button>
      <input ref={pickerRef} type="date" min={min} max={max} value={value} tabIndex={-1} aria-hidden
        className="pointer-events-none absolute h-px w-px opacity-0" data-testid="dob-picker"
        onChange={(e) => onChange(e.target.value)} />
      <span className="sr-only">{cap(label)}</span>
    </div>
  );
}

/** The public registration form – opened from the link or its QR code. */
export default function Register() {
  useRunnerManifest();
  const { lang } = useLanguage();
  const [form, setForm] = useState<RegistrationInput>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tried, setTried] = useState(false);
  const [result, setResult] = useState<{ username: string; password: string; barcode: string; name: string; message?: string; messageVariants?: { en?: string; ta?: string; hi?: string } } | 'duplicate' | null>(null);
  const [heading, setHeading] = useState('');
  const [eyebrowText, setEyebrowText] = useState('');
  const [eyebrowSize, setEyebrowSize] = useState(0);
  const [formTitle, setFormTitle] = useState('');
  const [quotas, setQuotas] = useState<Record<string, ChoiceQuota>>({}); // questionId → live seat counters
  const [descriptions, setDescriptions] = useState<string[]>([]);
  const [msgTextSize, setMsgTextSize] = useState<string>('m');
  const [questions, setQuestions] = useState<RegQuestion[]>(DEFAULT_FORM_QUESTIONS);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const applyEvent = (e: Awaited<ReturnType<typeof data.getEvent>>) => {
    setHeading(e.heading ?? '');
    setEyebrowText(e.regEyebrow ?? '');
    setEyebrowSize(e.regEyebrowSize ?? 0);
    setFormTitle(e.regTitle ?? '');
    setQuotas(Object.fromEntries((e.quotas ?? []).map((x) => [x.questionId, x])));
    setDescriptions(e.descriptions ?? (e.description ? [e.description] : []));
    if (e.messageTextSize) setMsgTextSize(e.messageTextSize);
    if (e.form?.length) {
      // the server sends only the included questions: merge over the defaults (a missing core question = excluded)
      const merged = DEFAULT_FORM_QUESTIONS.map((d) => { const s = e.form!.find((q) => q.key === d.key); return s ? { ...d, ...s, core: true, locked: d.locked } : { ...d, included: false }; });
      setQuestions([...merged, ...e.form.filter((q) => !q.core)]);
    }
  };
  useEffect(() => {
    data.getEvent().then(applyEvent, () => {});
    // Live: heading/descriptions/questions/message-size changes in Admin appear here instantly
    // (typed answers are kept — only the question *definitions* are swapped). Seat counters
    // ride the same feed; a 30 s safety poll keeps them fresh even if a feed tick is missed.
    const off = data.subscribeEventConfig(() => { data.getEvent().then(applyEvent, () => {}); });
    const iv = setInterval(() => { if (!document.hidden) data.getEvent().then(applyEvent, () => {}); }, 30_000);
    return () => { off(); clearInterval(iv); };
  }, []);
  const byKey = new Map(questions.filter((q) => q.core && q.key).map((q) => [q.key!, q]));
  const inc = (key: string) => byKey.get(key)?.included !== false;
  const reqd = (key: string) => byKey.get(key)?.required !== false;
  const coreQ = (key: string) => byKey.get(key);
  const set = (k: keyof RegistrationInput, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const age = ageFrom(form.dob);

  // What's still missing (shown after the first Submit, beside each field) – only for questions the form includes
  const problems = useMemo(() => {
    const p: Partial<Record<keyof RegistrationInput, string>> = {};
    if (inc('name') && form.name.trim().length < 2) p.name = 'Please enter your full name';
    if (inc('phone') && !/^[6-9]\d{9}$/.test(form.phone)) p.phone = '10-digit mobile number';
    if (inc('dob')) {
      if (!form.dob) p.dob = 'Choose your date of birth';
      else if (!age || Number(age) < 1 || Number(age) > 120) p.dob = 'Please check the date of birth';
    }
    if (inc('tshirtSize') && reqd('tshirtSize') && !form.tshirtSize) p.tshirtSize = 'Choose a size';
    if (inc('gender') && reqd('gender') && !form.gender) p.gender = 'Choose one';
    if (inc('emergencyName') && reqd('emergencyName') && form.emergencyName.trim().length < 2) p.emergencyName = 'Name of someone we can call';
    if (inc('emergencyPhone') && reqd('emergencyPhone') && !/^[6-9]\d{9}$/.test(form.emergencyPhone)) p.emergencyPhone = '10-digit mobile number';
    return p;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, age, questions]);
  const show = (k: keyof RegistrationInput) => (tried ? problems[k] : undefined);
  const customProblems = useMemo(() => {
    const p: Record<string, string> = {};
    for (const q of questions) {
      if (q.core || !q.included) continue;
      const v = (answers[q.id] ?? '').trim();
      if (q.required && !v) p[q.id] = `${q.label} is required`;
      else if (v && q.type === 'tel' && !/^[6-9]\d{9}$/.test(v.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, ''))) p[q.id] = '10-digit mobile number';
      else if (v && q.type === 'number' && !/^-?\d+(\.\d+)?$/.test(v)) p[q.id] = 'Enter a number';
      else if (v && q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) p[q.id] = 'Choose a date';
    }
    return p;
  }, [questions, answers]);
  const showCustom = (id: string) => (tried ? customProblems[id] : undefined);



  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    setError('');
    if (Object.keys(problems).length || Object.keys(customProblems).length) {
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await data.register({ ...form, answers });
      setResult(r.ok ? { username: r.username, password: r.password, barcode: r.barcode, name: form.name, message: r.message, messageVariants: r.messageVariants } : 'duplicate');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError((err as Error).message);
      data.getEvent().then(applyEvent, () => {}); // counters may have moved (option filled) — refresh them
    } finally {
      setBusy(false);
    }
  }

  const quotaOf = (q: RegQuestion, option: string) => quotas[q.id]?.options.find((x) => x.option === option);
  const choiceGroup = (q: RegQuestion, current: string, onPick: (v: string) => void) => (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={q.label}>
      {(q.options ?? []).map((o) => {
        const quota = quotaOf(q, o);
        const full = quota?.remaining === 0;
        return (
          <button key={o} type="button" role="radio" aria-checked={current === o} disabled={full} data-testid="choice-option"
            aria-label={quota?.limit != null ? `${o}: ${quota.remaining} of ${quota.limit} left` : o}
            className={`choice flex-1 basis-16 flex-col !py-2 ${full ? 'cursor-not-allowed opacity-45' : ''}`} onClick={() => onPick(o)}>
            <span>{o}</span>
            {quota?.limit != null && (
              <span className={`mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold tabular-nums ${full ? 'text-red-600' : (quota.remaining ?? 99) <= 5 ? 'text-amber-600' : 'text-[#0000ff]'}`} data-testid="choice-remaining">
                {full ? 'Full' : `${quota.remaining} left`}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const customField = (q: RegQuestion) => {
    const err = showCustom(q.id);
    const val = answers[q.id] ?? '';
    const setAns = (v: string) => setAnswers((prev) => ({ ...prev, [q.id]: v }));
    if (q.type === 'choice') return <Field key={q.id} label={q.label} error={err}>{choiceGroup(q, val, setAns)}</Field>;
    return (
      <Field key={q.id} label={q.label} error={err}>
        <input className="field" aria-label={q.label} aria-invalid={!!err} value={val} onChange={(e) => setAns(e.target.value)}
          type={q.type === 'date' ? 'date' : q.type === 'number' ? 'number' : q.type === 'tel' ? 'tel' : 'text'}
          inputMode={q.type === 'number' ? 'decimal' : q.type === 'tel' ? 'tel' : undefined} maxLength={q.type === 'text' ? 500 : undefined} />
      </Field>
    );
  };

  if (result === 'duplicate') {
    return (
      <RunnerShell>
        <section className="glass p-6 sm:p-8" data-testid="register-duplicate">
          <Badge tone="amber">!</Badge>
          <h1 className="text-2xl font-semibold">Already registered</h1>
          <p className="mt-2 text-slate-600">This phone number is already registered. Log in with your username and password – or get them again with your phone number and date of birth.</p>
          <div className="mt-6 grid gap-2.5">
            <Link to="/login" className="btn btn-brand btn-lg btn-block">Log in</Link>
            <Link to="/forgot" className="btn btn-glass btn-lg btn-block">Forgot password?</Link>
          </div>
        </section>
      </RunnerShell>
    );
  }
  if (result) {
    const successMessage = result.messageVariants?.[lang] || result.messageVariants?.en || result.message;
    return (
      <RunnerShell>
        <section className="glass p-6 sm:p-8" data-testid="register-done">
          <Badge>✓</Badge>
          <h1 className="text-2xl font-semibold">You're registered!</h1>
          <p className="mb-3 mt-5 text-sm font-medium text-slate-700">Your login for your personal race page:</p>
          <div className="flex justify-center">
            <div className="min-w-0 rounded-2xl border border-slate-900/10 bg-white/50 p-4" data-testid="person-primary">
              <div className="flex justify-center">
                <QrCode value={result.barcode} name={result.name} height={88} fontSize={13} />
              </div>
              <ol className="mx-auto mt-2 w-fit space-y-1 text-left text-[13px] leading-snug" data-testid="person-primary-creds">
                <li><b>Username:</b> <span className="font-mono font-semibold">{result.username}</span></li>
                <li><b>Password:</b> <span className="font-mono font-semibold">{result.password}</span></li>
              </ol>
              <button type="button" className="btn btn-glass mt-3 min-h-11 w-full" data-testid="person-primary-download"
                onClick={() => void downloadQrPng(result.barcode, result.name)}>⬇ Save QR picture</button>
            </div>
          </div>
          <div className="mt-3"><Notice tone="ok" data-testid="register-notification"><span><b className="font-semibold">{NOTIFICATION_TEXT.registered.title}.</b> <span className={`notranslate whitespace-pre-wrap ${MESSAGE_TEXT_SIZE_CLASS[msgTextSize] ?? MESSAGE_TEXT_SIZE_CLASS.m}`}>{successMessage ? <FormattedText text={successMessage} /> : NOTIFICATION_TEXT.registered.body}</span></span></Notice></div>
          <div className="mt-4"><Notice tone="warn"><span><b className="font-semibold">Save these in your notes</b> – you will need them to log in.</span></Notice></div>
          <Link to={`/login?u=${encodeURIComponent(result.username)}`} className="btn btn-brand btn-lg btn-block mt-6" data-testid="go-login">Log in to view my QR code</Link>
        </section>
      </RunnerShell>
    );
  }

  return (
    <RunnerShell>
      <section className="glass p-6 sm:p-8">
        <p className="eyebrow" data-testid="reg-heading" style={eyebrowSize ? { fontSize: eyebrowSize } : undefined}>{eyebrowText || (heading ? `${heading} · Registration` : 'Swadeshi Run · Registration')}</p>
        <h1 className="mt-1 text-2xl font-semibold" data-testid="reg-title">{formTitle || 'Register for the run'}</h1>
        {descriptions.length > 0 && (
          <p className="mt-2 flex flex-wrap gap-1.5" data-testid="reg-description">
            {descriptions.map((d, i) => <span key={i} className="pill pill-on">{d}</span>)}
          </p>
        )}
        <p className="mt-1 text-sm text-slate-500">Takes a minute. You'll get a personal QR code and a login right after you submit.</p>
        <form onSubmit={submit} noValidate className="mt-6 space-y-5">
          {inc('name') && (
            <Field label={coreQ('name')?.label ?? 'Full name'} error={show('name')}>
              <input className="field" autoComplete="name" value={form.name} maxLength={100} aria-invalid={!!show('name')} aria-label="Full name"
                onChange={(e) => set('name', e.target.value)} placeholder="As you'd like it on the certificate" />
            </Field>
          )}
          {inc('phone') && (
            <Field label={coreQ('phone')?.label ?? 'Phone number'} error={show('phone')}>
              <input className="field font-mono tracking-wide" type="tel" inputMode="numeric" autoComplete="tel-national" value={form.phone} aria-invalid={!!show('phone')} aria-label="Phone number"
                onChange={(e) => set('phone', digits(e.target.value))} placeholder="98400 12345" />
            </Field>
          )}
          {inc('dob') && (
            <div className="grid grid-cols-[minmax(0,1fr)_76px] gap-3">
              <Field label={coreQ('dob')?.label ?? 'Date of birth'} error={show('dob')}>
                <DatePartsField value={form.dob} min="1906-01-01" max={today()} invalid={!!show('dob')} label={coreQ('dob')?.label ?? 'Date of birth'}
                  onChange={(v) => set('dob', v)} />
              </Field>
              <Field label="Age">
                <input className="field text-center font-semibold tabular-nums" type="number" readOnly tabIndex={-1} value={age} max={999} aria-label="Age" placeholder="–" data-testid="age" />
              </Field>
            </div>
          )}
          {!inc('gender') && !inc('tshirtSize') && <AdvertisementBar />}
          {inc('tshirtSize') && (
            <Field label={coreQ('tshirtSize')?.label ?? 'T-shirt size'} error={show('tshirtSize')}>
              {choiceGroup(coreQ('tshirtSize')!, form.tshirtSize, (v) => set('tshirtSize', v))}
            </Field>
          )}
          {!inc('gender') && inc('tshirtSize') && <AdvertisementBar />}
          {inc('gender') && (
            <Field label={coreQ('gender')?.label ?? 'Gender'} error={show('gender')}>
              {choiceGroup(coreQ('gender')!, form.gender, (v) => set('gender', v))}
            </Field>
          )}
          {inc('gender') && <AdvertisementBar />}
          {(inc('emergencyName') || inc('emergencyPhone')) && (
            <fieldset className="glass-inset space-y-3 p-3.5">
              <legend className="sr-only">Emergency contact</legend>
              <p className="text-sm font-semibold text-slate-800">Emergency contact</p>
              {inc('emergencyName') && (
                <Field label={coreQ('emergencyName')?.label ?? 'Emergency contact name'} error={show('emergencyName')}>
                  <input className="field" value={form.emergencyName} maxLength={100} aria-invalid={!!show('emergencyName')} aria-label="Emergency contact name"
                    onChange={(e) => set('emergencyName', e.target.value)} placeholder="e.g. a parent or friend" />
                </Field>
              )}
              {inc('emergencyPhone') && (
                <Field label={coreQ('emergencyPhone')?.label ?? 'Emergency contact phone'} error={show('emergencyPhone')}>
                  <input className="field font-mono tracking-wide" type="tel" inputMode="numeric" value={form.emergencyPhone} aria-invalid={!!show('emergencyPhone')} aria-label="Emergency contact phone"
                    onChange={(e) => set('emergencyPhone', digits(e.target.value))} placeholder="98400 54321" />
                </Field>
              )}
            </fieldset>
          )}
          {questions.filter((q) => !q.core && q.included).map((q) => customField(q))}
          {error && <Notice tone="error" data-testid="register-error">{error}</Notice>}
          <Button variant="brand" size="lg" block disabled={busy} data-testid="register-submit">{busy ? 'Submitting…' : 'Submit'}</Button>
          <p className="text-center text-sm text-slate-500">Already registered? <Link to="/login" className="font-semibold text-brand-700 underline-offset-2 hover:underline">Log in</Link></p>
        </form>
      </section>
    </RunnerShell>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <span className="field-label">{label}</span>
      {children}
      {error && <span className="field-error" role="alert">{error}</span>}
    </div>
  );
}
