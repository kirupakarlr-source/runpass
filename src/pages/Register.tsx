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
 * Date of birth as three big segments (DD / MM / YYYY). Tapping ANY segment opens the native
 * date picker (a hidden real <input type=date> behind the scenes); typing digits auto-advances
 * DD → MM → YYYY (with smart ranges: 32–99 starts the month with '3'…). Arrow keys move between
 * segments, Backspace hops back to clear. Commits a real YYYY-MM-DD value only while complete+valid.
 */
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
  const [seg, setSeg] = useState<Seg>('d');
  const refs = useRef<Partial<Record<Seg, HTMLInputElement | null>>>({});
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
  const focusSeg = (s: Seg) => { setSeg(s); refs.current[s]?.focus(); refs.current[s]?.select(); };
  const openPicker = (s: Seg) => {
    setSeg(s);
    const picker = pickerRef.current;
    if (!picker) return;
    try { picker.showPicker(); } catch { /* picker unsupported: typing still works */ }
  };
  const nextSeg = (s: Seg): Seg => (s === 'd' ? 'm' : 'y');
  const onSegChange = (s: Seg, raw: string) => {
    const v = raw.replace(/\D/g, '');
    // read the OTHER segments live from the DOM (state is stale mid type-through)
    const cur: Parts = {
      d: refs.current.d?.value ?? draft.d,
      m: refs.current.m?.value ?? draft.m,
      y: refs.current.y?.value ?? draft.y,
    };
    if (s === 'd' || s === 'm') {
      // smart ranges: a first digit that can't start a two-digit value becomes one-digit ("3" → "03")
      if (v.length === 1 && Number(v) >= 3 && s === 'd') { commit({ ...cur, d: `0${v}` }); focusSeg('m'); return; }
      if (v.length === 1 && Number(v) >= 2 && s === 'm') { commit({ ...cur, m: `0${v}` }); focusSeg('y'); return; }
      commit({ ...cur, [s]: v === '' ? '' : v.slice(0, 2) });
      if (v.length >= 2) focusSeg(nextSeg(s));
      return;
    }
    commit({ ...cur, y: v.slice(0, 4) });
  };
  const onSegKey = (s: Seg, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); focusSeg(nextSeg(s)); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (s === 'y') focusSeg('m'); else if (s === 'm') focusSeg('d'); }
    else if (e.key === 'Backspace' && !(refs.current[s]?.value ?? '').trim()) {
      if (s === 'y') { e.preventDefault(); commit({ ...draft, m: '' }); focusSeg('m'); }
      else if (s === 'm') { e.preventDefault(); commit({ ...draft, d: '' }); focusSeg('d'); }
    } else if (e.key === ' ') { e.preventDefault(); openPicker(s); }
  };
  const segCls = (s: Seg) =>
    `field !h-12 text-center font-mono text-lg font-semibold tabular-nums ${seg === s ? '!outline !outline-2 !outline-brand-600/60' : ''}`;
  const segProps = (s: Seg) => ({
    className: segCls(s),
    'data-dob-seg': s,
    'aria-invalid': invalid,
    value: draft[s],
    ref: (el: HTMLInputElement | null) => { refs.current[s] = el; },
    onFocus: () => setSeg(s),
    onClick: () => openPicker(s),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => onSegKey(s, e),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onSegChange(s, e.target.value),
  });
  return (
    <div>
      <div className="flex items-stretch gap-1.5" role="group" aria-label={label} data-testid="dob-parts">
        <input {...segProps('d')} data-testid="dob-dd" inputMode="numeric" autoComplete="bday-day" placeholder="DD" aria-label="Day of birth (DD)" maxLength={2} />
        <span aria-hidden className="self-center text-lg font-semibold text-slate-400">/</span>
        <input {...segProps('m')} data-testid="dob-mm" inputMode="numeric" autoComplete="bday-month" placeholder="MM" aria-label="Month of birth (MM)" maxLength={2} />
        <span aria-hidden className="self-center text-lg font-semibold text-slate-400">/</span>
        <input {...segProps('y')} data-testid="dob-yyyy" inputMode="numeric" autoComplete="bday-year" placeholder="YYYY" aria-label="Year of birth (YYYY)" maxLength={4} />
        <button type="button" className="btn btn-glass !h-12 shrink-0 !px-3" aria-label="Open calendar"
          onClick={() => openPicker(seg)} data-testid="dob-calendar-btn">📅</button>
      </div>
      <input ref={pickerRef} type="date" min={min} max={max} value={value} tabIndex={-1} aria-hidden
        className="pointer-events-none absolute h-px w-px opacity-0" data-testid="dob-picker"
        onChange={(e) => onChange(e.target.value)} />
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
  type CompanionDraft = { name: string; dob: string; tshirtSize: string; gender: string; answers: Record<string, string> };
  const [companionsDraft, setCompanionsDraft] = useState<CompanionDraft[]>([]);
  const [result, setResult] = useState<{ username: string; password: string; barcode: string; name: string; message?: string; messageVariants?: { en?: string; ta?: string; hi?: string }; companions?: Array<{ name: string; barcode: string; username: string; password: string }> } | 'duplicate' | null>(null);
  const [heading, setHeading] = useState('');
  const [eyebrowText, setEyebrowText] = useState('');
  const [eyebrowSize, setEyebrowSize] = useState(0);
  const [quotas, setQuotas] = useState<Record<string, ChoiceQuota>>({}); // questionId → live seat counters
  const [descriptions, setDescriptions] = useState<string[]>([]);
  const [msgTextSize, setMsgTextSize] = useState<string>('m');
  const [questions, setQuestions] = useState<RegQuestion[]>(DEFAULT_FORM_QUESTIONS);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const applyEvent = (e: Awaited<ReturnType<typeof data.getEvent>>) => {
    setHeading(e.heading ?? '');
    setEyebrowText(e.regEyebrow ?? '');
    setEyebrowSize(e.regEyebrowSize ?? 0);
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

  // Extra people: each mini-form mirrors the primary's choice/DOB questions (same labels/options)
  const companionProblems = useMemo(() => {
    const out: string[][] = [];
    for (const c of companionsDraft) {
      const list: string[] = [];
      if (inc('name') && c.name.trim().length < 2) list.push('name');
      if (inc('dob') && !c.dob) list.push('dob');
      if (inc('tshirtSize') && reqd('tshirtSize') && !c.tshirtSize) list.push('tshirtSize');
      if (inc('gender') && reqd('gender') && !c.gender) list.push('gender');
      out.push(list);
    }
    return out;
  }, [companionsDraft, questions]); // eslint-disable-line react-hooks/exhaustive-deps
  const showComp = (i: number, k: string) => (tried && companionProblems[i]?.includes(k) ? 'Required' : undefined);
  const patchCompanion = (i: number, p: Partial<CompanionDraft>) => setCompanionsDraft((all) => all.map((c, j) => (j === i ? { ...c, ...p } : c)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    setError('');
    if (Object.keys(problems).length || Object.keys(customProblems).length || companionProblems.some((l) => l.length)) {
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await data.register({
        ...form, answers,
        ...(companionsDraft.length ? { companions: companionsDraft.map((c) => ({ name: c.name, dob: c.dob, tshirtSize: c.tshirtSize, gender: c.gender, answers: c.answers })) } : {}),
      });
      setResult(r.ok ? { username: r.username, password: r.password, barcode: r.barcode, name: form.name, message: r.message, messageVariants: r.messageVariants, companions: r.companions } : 'duplicate');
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
              <span className={`mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold tabular-nums ${full ? 'text-red-600' : (quota.remaining ?? 99) <= 5 ? 'text-amber-600' : 'text-emerald-700'}`} data-testid="choice-remaining">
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
  const personCard = (label: string, name: string, barcode: string, username: string, password: string, testid: string) => (
    <div className="min-w-0 flex-1 basis-56 rounded-2xl border border-slate-900/10 bg-white/50 p-4" data-testid={testid}>
      <p className="mb-2 text-center text-xs font-bold uppercase tracking-wide text-slate-500" data-testid={`${testid}-label`}>{label}</p>
      <div className="flex justify-center">
        <QrCode value={barcode} name={name} height={88} fontSize={13} />
      </div>
      <ol className="mx-auto mt-2 w-fit space-y-1 text-left text-[13px] leading-snug" data-testid={`${testid}-creds`}>
        <li><b>Username:</b> <span className="font-mono font-semibold">{username}</span></li>
        <li><b>Password:</b> <span className="font-mono font-semibold">{password}</span></li>
      </ol>
      <button type="button" className="btn btn-glass mt-3 min-h-11 w-full" data-testid={`${testid}-download`}
        onClick={() => void downloadQrPng(barcode, name)}>⬇ Save QR picture</button>
      <Link to={`/login?u=${encodeURIComponent(username)}`} className="btn btn-brand mt-2 min-h-11 w-full" data-testid={`${testid}-login`}>Log in to view QR code</Link>
    </div>
  );

  if (result) {
    const successMessage = result.messageVariants?.[lang] || result.messageVariants?.en || result.message;
    const companions = result.companions ?? [];
    return (
      <RunnerShell>
        <section className="glass p-6 sm:p-8" data-testid="register-done">
          <Badge>✓</Badge>
          <h1 className="text-2xl font-semibold">{companions.length ? "You're all registered!" : "You're registered!"}</h1>
          <p className="mb-3 mt-2 text-sm font-medium text-slate-700">
            {companions.length
              ? `Each person below has their OWN login and QR code. Save every QR picture and keep every username + password.`
              : 'Your login for your personal race page — save your QR picture too:'}
          </p>
          <div className="flex flex-wrap gap-3" data-testid="registered-people">
            {personCard(form.name && result.name === form.name ? 'You' : result.name, result.name, result.barcode, result.username, result.password, 'person-primary')}
            {companions.map((c, i) => <span key={c.barcode} className="contents">{personCard(`Extra person ${i + 1}`, c.name, c.barcode, c.username, c.password, `person-companion-${i}`)}</span>)}
          </div>
          <div className="mt-3"><Notice tone="ok" data-testid="register-notification"><span><b className="font-semibold">{NOTIFICATION_TEXT.registered.title}.</b> <span className={`notranslate whitespace-pre-wrap ${MESSAGE_TEXT_SIZE_CLASS[msgTextSize] ?? MESSAGE_TEXT_SIZE_CLASS.m}`}>{successMessage ? <FormattedText text={successMessage} /> : NOTIFICATION_TEXT.registered.body}</span></span></Notice></div>
          <div className="mt-4"><Notice tone="warn"><span><b className="font-semibold">Save these in your notes</b> – you will need them to log in.{companions.length ? ' Each person above has separate credentials.' : ''}</span></Notice></div>
        </section>
      </RunnerShell>
    );
  }

  return (
    <RunnerShell>
      <section className="glass p-6 sm:p-8">
        <p className="eyebrow" data-testid="reg-heading" style={eyebrowSize ? { fontSize: eyebrowSize } : undefined}>{eyebrowText || (heading ? `${heading} · Registration` : 'Swadeshi Run · Registration')}</p>
        <h1 className="mt-1 text-2xl font-semibold">Register for the run</h1>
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
            <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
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
          <fieldset className="glass-inset space-y-3 p-3.5" data-testid="companions">
            <legend className="sr-only">Extra people</legend>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-800">Extra people <span className="font-normal text-slate-500">(optional — family/friends registering with you)</span></p>
              <button type="button" className="btn btn-soft-brand btn-sm shrink-0" data-testid="add-companion"
                onClick={() => setCompanionsDraft((all) => [...all, { name: '', dob: '', tshirtSize: '', gender: '', answers: {} }])}>+ Add person</button>
            </div>
            <p className="text-xs text-slate-500">Each extra person gets their <b>own QR code, username and password</b> and their own race page — shown side by side when you submit. They share this phone number.</p>
            {companionsDraft.map((c, i) => (
              <div key={i} className="space-y-3 rounded-xl border border-slate-900/10 bg-white/50 p-3" data-testid={`companion-${i}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-800">Extra person {i + 1}</p>
                  <button type="button" className="btn btn-ghost btn-sm !text-red-600" data-testid={`companion-remove-${i}`}
                    aria-label={`Remove extra person ${i + 1}`}
                    onClick={() => setCompanionsDraft((all) => all.filter((_, j) => j !== i))}>Remove</button>
                </div>
                {inc('name') && (
                  <Field label="Full name" error={showComp(i, 'name')}>
                    <input className="field" value={c.name} maxLength={100} aria-invalid={!!showComp(i, 'name')} aria-label={`Extra person ${i + 1} name`}
                      onChange={(e) => patchCompanion(i, { name: e.target.value })} placeholder="As it should appear on their certificate" />
                  </Field>
                )}
                {inc('dob') && (
                  <Field label="Date of birth" error={showComp(i, 'dob')}>
                    <DatePartsField value={c.dob} min="1906-01-01" max={today()} invalid={!!showComp(i, 'dob')} label={`Extra person ${i + 1} date of birth`}
                      onChange={(v) => patchCompanion(i, { dob: v })} />
                  </Field>
                )}
                {inc('tshirtSize') && coreQ('tshirtSize') && (
                  <Field label={coreQ('tshirtSize')!.label} error={showComp(i, 'tshirtSize')}>
                    {choiceGroup(coreQ('tshirtSize')!, c.tshirtSize, (v) => patchCompanion(i, { tshirtSize: v }))}
                  </Field>
                )}
                {inc('gender') && coreQ('gender') && (
                  <Field label={coreQ('gender')!.label} error={showComp(i, 'gender')}>
                    {choiceGroup(coreQ('gender')!, c.gender, (v) => patchCompanion(i, { gender: v }))}
                  </Field>
                )}
                {questions.filter((q) => !q.core && q.included && q.type === 'choice').map((q) => (
                  <Field key={q.id} label={q.label}>
                    {choiceGroup(q, c.answers[q.id] ?? '', (v) => patchCompanion(i, { answers: { ...c.answers, [q.id]: v } }))}
                  </Field>
                ))}
              </div>
            ))}
          </fieldset>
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
