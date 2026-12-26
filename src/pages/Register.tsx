import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { data } from '../data/index.ts';
import { DEFAULT_FORM_QUESTIONS, NOTIFICATION_TEXT, type RegisterResult, type RegistrationInput, type RegQuestion } from '../../shared/types.ts';
import { indianMobile, spacedMobile } from '../../shared/phone.ts';
import { Bib, Button, FormattedText, MESSAGE_TEXT_SIZE_CLASS, Notice, Stitch } from '../components/ui.tsx';
import { ChoiceField, DobField, PhoneField, TextField, ageFrom, focusFirstMistake } from '../components/fields.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { Credentials, RunnerShell, SharePass, useEvent, useRunnerManifest } from '../components/runner.tsx';
import { QrCode, downloadQrPng } from '../components/QrCode.tsx';
import { Icon } from '../components/icons.tsx';
import { languageOf } from '../i18nRuntime.ts';
import { useLanguage } from '../i18n.tsx';
import { forgetPass, savePass } from '../offlinePass.ts';

const EMPTY: RegistrationInput = { name: '', phone: '', dob: '', tshirtSize: '', gender: '', emergencyName: '', emergencyPhone: '' };
type CoreKey = Exclude<keyof RegistrationInput, 'answers'>;
type StepId = 'you' | 'contact' | 'kit' | 'check';
const STEP_TITLE: Record<StepId, string> = { you: 'About you', contact: 'How to reach you', kit: 'T-shirt and details', check: 'Check your details' };
const CORE_STEP: Record<CoreKey, StepId> = { name: 'you', dob: 'you', gender: 'you', phone: 'contact', emergencyName: 'contact', emergencyPhone: 'contact', tshirtSize: 'kit' };
type Done = Extract<RegisterResult, { ok: true }> & { name: string };

/** What was typed so far, for this tab only: a reload or a slip of the finger on "back" loses nothing. */
const DRAFT = 'runpass-form';
const readDraft = (): { form: RegistrationInput; answers: Record<string, string> } => {
  try { const d = JSON.parse(sessionStorage.getItem(DRAFT) ?? 'null'); return { form: { ...EMPTY, ...d?.form }, answers: { ...d?.answers } }; } catch { return { form: EMPTY, answers: {} }; }
};

/**
 * The public registration form – opened from the link or its QR code. One small group of questions at a time, then a
 * look at everything before it is sent. The phone's own Back button goes one step back.
 */
export default function Register() {
  useRunnerManifest();
  const nav = useNavigate();
  const { lang } = useLanguage();
  const event = useEvent();
  const [params, setParams] = useSearchParams();
  const [draft] = useState(readDraft);
  const [form, setForm] = useState<RegistrationInput>(draft.form);
  const [answers, setAnswers] = useState<Record<string, string>>(draft.answers);
  const [tried, setTried] = useState<StepId | null>(null); // "Next" was pressed on this step with something missing
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<Done | 'duplicate' | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => { try { sessionStorage.setItem(DRAFT, JSON.stringify({ form, answers })); } catch { /* private mode */ } }, [form, answers]);

  // Questions as set in Admin → Registration form (the server sends the included ones; a missing standard question = left out)
  const questions = useMemo<RegQuestion[]>(() => {
    if (!event?.form?.length) return DEFAULT_FORM_QUESTIONS;
    const standard = DEFAULT_FORM_QUESTIONS.filter((d) => d.core).map((d) => {
      const s = event.form!.find((q) => q.key === d.key);
      return s ? { ...d, ...s, core: true, locked: d.locked } : { ...d, included: false };
    });
    return [...standard, ...event.form.filter((q) => !q.core)];
  }, [event]);
  const q = (key: CoreKey) => questions.find((x) => x.core && x.key === key && x.included);
  const extra = questions.filter((x) => !x.core && x.included);
  const set = (k: CoreKey) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  /** What still needs attention, by question. */
  const problems = useMemo(() => {
    const p: Record<string, string> = {};
    const need = (k: CoreKey) => q(k)?.required !== false;
    const age = Number(ageFrom(form.dob));
    if (q('name') && form.name.trim().length < 2) p.name = 'Enter your full name';
    if (q('dob')) {
      if (!form.dob) p.dob = 'Enter the day, month and year you were born';
      else if (!age || age > 120) p.dob = 'Please check the year';
    }
    if (q('gender') && need('gender') && !form.gender) p.gender = 'Choose one';
    if (q('phone') && !indianMobile(form.phone)) p.phone = 'Enter your 10-digit mobile number';
    if (q('emergencyName') && need('emergencyName') && form.emergencyName.trim().length < 2) p.emergencyName = 'Enter the name of someone we can call';
    if (q('emergencyPhone') && (need('emergencyPhone') || form.emergencyPhone)) {
      if (!indianMobile(form.emergencyPhone)) p.emergencyPhone = 'Enter their 10-digit mobile number';
      else if (indianMobile(form.emergencyPhone) === indianMobile(form.phone)) p.emergencyPhone = 'Enter someone else’s number, not your own';
    }
    if (q('tshirtSize') && need('tshirtSize') && !form.tshirtSize) p.tshirtSize = 'Choose a T-shirt size';
    for (const x of extra) {
      const v = (answers[x.id] ?? '').trim();
      if (x.required && !v) p[x.id] = `${x.label} is required`;
      else if (v && x.type === 'tel' && !indianMobile(v)) p[x.id] = 'Enter a 10-digit mobile number';
      else if (v && x.type === 'number' && !/^-?\d+(\.\d+)?$/.test(v)) p[x.id] = 'Enter a number';
    }
    return p;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, answers, questions]);
  const stepOf = (key: string): StepId => CORE_STEP[key as CoreKey] ?? 'kit';
  const steps: StepId[] = [...(['you', 'contact', 'kit'] as const).filter((s) => (Object.keys(CORE_STEP) as CoreKey[]).some((k) => CORE_STEP[k] === s && q(k)) || (s === 'kit' && extra.length)), 'check'];
  // never past the first step that still has something missing (a reload, or an address typed by hand)
  const firstOpen = steps.findIndex((s) => Object.keys(problems).some((k) => stepOf(k) === s));
  const at = Math.max(0, Math.min((Number(params.get('step')) || 1) - 1, firstOpen < 0 ? steps.length - 1 : firstOpen));
  const step = steps[at];
  const show = (k: string) => (tried === step ? problems[k] : undefined);

  const go = (i: number, replace = false) => { setTried(null); setError(''); setParams(i ? { step: String(i + 1) } : {}, { replace }); };
  const back = () => ((window.history.state?.idx ?? 0) > 0 ? nav(-1) : go(at - 1, true));
  // a new step: start at its title (screen readers hear it), at the top of the page
  const last = useRef(at);
  useEffect(() => {
    if (last.current === at) return;
    last.current = at;
    window.scrollTo({ top: 0 });
    title.current?.focus({ preventScroll: true });
  }, [at]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (step !== 'check') {
      if (Object.keys(problems).some((k) => stepOf(k) === step)) {
        setTried(step);
        requestAnimationFrame(() => focusFirstMistake());
        return;
      }
      go(at + 1);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await data.register({ ...form, answers });
      if (!r.ok) { setDone('duplicate'); return; }
      setDone({ ...r, name: form.name.trim().replace(/\s+/g, ' ') });
      setForm(EMPTY);
      setAnswers({});
      void savePass({ name: form.name.trim(), barcode: r.barcode, eventName: event?.eventName ?? 'RunPass' }); // opens without internet from now on
      // signed in on this phone right away, so the pass opens with one tap – now and on race day
      data.runnerLogin(r.username, r.password).catch(() => {});
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      window.scrollTo({ top: 0 });
    }
  }

  if (done === 'duplicate') {
    return (
      <RunnerShell hero={<h1 className="text-3xl font-extrabold">Already registered</h1>}>
        <section className="card p-5 sm:p-7" data-testid="register-duplicate">
          <p className="text-lg">{`The number ${spacedMobile(form.phone)} already has a race pass.`}</p>
          <p className="mt-2 text-base text-ink-2">Log in to see it. If you don’t have the password, get a new one with your date of birth.</p>
          <div className="mt-6 grid gap-3">
            <Link to="/login" state={{ u: form.phone }} className="btn btn-brand btn-lg">Log in</Link>
            <Link to="/forgot" className="btn btn-outline btn-lg">Forgot password?</Link>
            <Button variant="ghost" onClick={() => { setDone(null); go(steps.indexOf('contact')); }}>Use a different number</Button>
          </div>
        </section>
      </RunnerShell>
    );
  }
  if (done) return <Registered done={done} lang={lang} eventName={event?.eventName ?? ''} textSize={event?.messageTextSize ?? 'm'} onAnother={async () => { await data.runnerLogout().catch(() => {}); await forgetPass(); setDone(null); go(0, true); }} />;

  const heading = event?.regEyebrow || (event?.heading ? `${event.heading} · Registration` : 'Swadeshi Run · Registration');
  const text = (key: 'name' | 'emergencyName', more: Partial<Parameters<typeof TextField>[0]>) => q(key) && (
    <TextField label={q(key)!.label} error={show(key)} value={form[key]} maxLength={100} onChange={(e) => set(key)(e.target.value)} {...more} />
  );
  const choice = (key: 'gender' | 'tshirtSize') => q(key) && <ChoiceField label={q(key)!.label} error={show(key)} options={q(key)!.options ?? []} value={form[key]} onChange={set(key)} />;
  return (
    <RunnerShell hero={(
      <>
        <p className="text-base font-semibold text-on-cloth-2" data-testid="reg-heading" style={event?.regEyebrowSize ? { fontSize: event.regEyebrowSize } : undefined}>{heading}</p>
        <h1 className="mt-0.5 text-3xl font-extrabold">Register for the run</h1>
        {!!event?.descriptions?.length && (
          <p className="mt-2.5 flex flex-wrap gap-1.5" data-testid="reg-description">
            {event.descriptions.map((d, i) => <span key={i} className="rounded-full bg-mango px-3 py-0.5 text-base font-bold text-on-mango">{d}</span>)}
          </p>
        )}
        <WhenLine event={event} locale={languageOf(lang).locale} />
        <div className="mt-5" role="progressbar" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={at + 1} aria-label="Registration progress">
          <Stitch done={at + 1} of={steps.length} />
          <p className="mt-2 text-base font-semibold text-on-cloth-2" data-testid="reg-step">{`Step ${at + 1} of ${steps.length}`}</p>
        </div>
      </>
    )}>
      <form onSubmit={submit} noValidate className="card p-5 sm:p-7" data-step={step}>
        <h2 ref={title} tabIndex={-1} className="text-2xl font-bold focus:outline-none">{STEP_TITLE[step]}</h2>
        <div className="mt-5 space-y-6">
          {step === 'you' && (
            <>
              {text('name', { autoComplete: 'name', hint: 'As you want it on your certificate.' })}
              {q('dob') && <DobField label={q('dob')!.label} error={show('dob')} value={form.dob} onChange={set('dob')} showAge />}
              {choice('gender')}
            </>
          )}
          {step === 'contact' && (
            <>
              {q('phone') && <PhoneField label={q('phone')!.label} hint="Each runner needs their own number. You can log in with it later." error={show('phone')} value={form.phone} onChange={set('phone')} />}
              {(q('emergencyName') || q('emergencyPhone')) && (
                <fieldset className="space-y-5 border-t border-line pt-5">
                  <legend className="sr-only">Emergency contact</legend>
                  <p className="text-lg font-bold">Emergency contact</p>
                  {text('emergencyName', { hint: 'A parent, partner or friend who is not running.' })}
                  {q('emergencyPhone') && <PhoneField label={q('emergencyPhone')!.label} autoComplete="off" error={show('emergencyPhone')} value={form.emergencyPhone} onChange={set('emergencyPhone')} />}
                </fieldset>
              )}
            </>
          )}
          {step === 'kit' && (
            <>
              {choice('tshirtSize')}
              {extra.map((x) => <CustomField key={x.id} q={x} value={answers[x.id] ?? ''} error={show(x.id)} onChange={(v) => setAnswers((a) => ({ ...a, [x.id]: v }))} />)}
            </>
          )}
          {step === 'check' && (
            <>
              <Bib band={event?.eventName || 'RunPass'} className="px-6 pb-7 pt-1 text-center">
                <p translate="no" className="break-words text-3xl font-extrabold" style={{ fontStretch: '96%' }}>{form.name.trim()}</p>
                <p className="mt-1.5 text-base text-ink-2">Your bib and certificate will show this name.</p>
              </Bib>
              <dl className="divide-y divide-line">
                {questions.filter((x) => x.included && (x.core ? form[x.key as CoreKey] : answers[x.id])).map((x) => {
                  const raw = x.core ? form[x.key as CoreKey] : answers[x.id];
                  const shown = x.type === 'tel' ? spacedMobile(raw) : x.type === 'date' ? new Date(`${raw}T00:00:00`).toLocaleDateString(languageOf(lang).locale, { day: 'numeric', month: 'long', year: 'numeric' }) : raw;
                  return (
                    <div key={x.id} className="flex items-center gap-3 py-3" data-testid="review-row">
                      <div className="min-w-0 flex-1">
                        <dt className="text-base text-ink-2">{x.label}</dt>
                        <dd className="break-words text-lg font-semibold">{shown}</dd>
                      </div>
                      <button type="button" className="chip !min-h-11 !text-base" aria-label={`Change ${x.label}`} onClick={() => go(steps.indexOf(stepOf(x.core ? x.key! : x.id)))}>Change</button>
                    </div>
                  );
                })}
              </dl>
            </>
          )}
          {error && <Notice tone="error" data-testid="register-error">{error}</Notice>}
        </div>
        <div className="mt-7 flex gap-3">
          {at > 0 && <Button variant="outline" size="lg" onClick={back} type="button" data-testid="register-back">Back</Button>}
          {step === 'check'
            ? <Button size="lg" className="min-w-0 flex-1" disabled={busy} data-testid="register-submit">{busy ? 'Registering…' : 'Register'}</Button>
            : <Button size="lg" className="min-w-0 flex-1" data-testid="register-next">Next<Icon name="right" /></Button>}
        </div>
      </form>
      {at === 0 && <p className="mt-5 text-center text-base text-ink-2">Already registered? <Link to="/login" className="font-semibold text-brand underline underline-offset-4">Log in</Link></p>}
      <div className="mt-6"><AdvertisementBar /></div>
    </RunnerShell>
  );
}

/** "Sunday, 10 January 2027, 6:00 am · Gandhi Stadium, Salem" – as much of it as the organiser filled in. */
function WhenLine({ event, locale }: { event: ReturnType<typeof useEvent>; locale: string }) {
  const parts = [
    event?.eventDate && new Date(`${event.eventDate}T00:00:00`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    event?.eventTime && new Date(`2024-01-01T${event.eventTime}:00`).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }),
  ].filter(Boolean).join(', ');
  const line = [parts, event?.venue].filter(Boolean).join(' · ');
  return line ? <p translate="no" className="mt-2 text-base text-on-cloth-2">{line}</p> : null;
}

/** A question the organiser added. */
function CustomField({ q, value, error, onChange }: { q: RegQuestion; value: string; error?: string; onChange: (v: string) => void }) {
  if (q.type === 'choice') return <ChoiceField label={q.label} error={error} options={q.options ?? []} value={value} onChange={onChange} />;
  if (q.type === 'tel') return <PhoneField label={q.label} autoComplete="off" error={error} value={value} onChange={onChange} />;
  return (
    <TextField label={q.label} error={error} value={value} onChange={(e) => onChange(e.target.value)} type={q.type === 'date' ? 'date' : 'text'}
      inputMode={q.type === 'number' ? 'decimal' : undefined} maxLength={q.type === 'text' ? 500 : undefined} />
  );
}

/** Registered: the pass itself comes first, then the login to keep. */
function Registered({ done, lang, eventName, textSize, onAnother }: { done: Done; lang: 'en' | 'ta' | 'hi'; eventName: string; textSize: string; onAnother: () => void }) {
  const nav = useNavigate();
  const message: ReactNode = done.messageVariants?.[lang] || done.messageVariants?.en || done.message;
  return (
    <RunnerShell hero={<><h1 className="text-3xl font-extrabold">You're registered!</h1><p className="mt-1.5 text-lg text-on-cloth-2">This is your race pass. Show it at the T-shirt desk on race day.</p></>}>
      <div data-testid="register-done">
        <Bib band={eventName || 'RunPass'} animate className="px-5 pb-7">
          <div className="flex justify-center [&_svg]:h-auto [&_svg]:max-w-full"><QrCode value={done.barcode} name={done.name} height={115} fontSize={18} /></div>
        </Bib>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <Button variant="outline" onClick={() => downloadQrPng(done.barcode, done.name)}><Icon name="download" />Save picture</Button>
          <SharePass barcode={done.barcode} name={done.name} eventName={eventName} />
        </div>
        <Button size="lg" block className="mt-3" onClick={() => nav('/me')} data-testid="open-pass">Open my race page</Button>
        <section className="card mt-6 p-5 sm:p-7">
          <h2 className="text-xl font-bold">Your login</h2>
          <p className="mb-4 mt-1 text-base text-ink-2">You need this to open your pass on another phone. Write it down or save it in your notes.</p>
          <Credentials username={done.username} password={done.password} />
        </section>
        <div className="mt-5"><Notice tone="ok" data-testid="register-notification"><b className="block font-bold">{NOTIFICATION_TEXT.registered.title}</b><span className={`notranslate whitespace-pre-wrap text-ink ${MESSAGE_TEXT_SIZE_CLASS[textSize] ?? MESSAGE_TEXT_SIZE_CLASS.m}`}>{message ? <FormattedText text={String(message)} /> : NOTIFICATION_TEXT.registered.body}</span></Notice></div>
        <Button variant="ghost" block className="mt-4" onClick={onAnother} data-testid="register-another"><Icon name="plus" />Register someone else</Button>
        <div className="mt-6"><AdvertisementBar /></div>
      </div>
    </RunnerShell>
  );
}
