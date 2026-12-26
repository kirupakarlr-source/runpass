import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Button, Notice } from '../components/ui.tsx';
import { DobField, PhoneField, focusFirstMistake } from '../components/fields.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { Credentials, RunnerShell, useRunnerManifest } from '../components/runner.tsx';
import { indianMobile } from '../../shared/phone.ts';

/** Forgot password: phone + date of birth → their username and a NEW password. */
export default function RunnerForgot() {
  useRunnerManifest();
  const nav = useNavigate();
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('');
  const [tried, setTried] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [creds, setCreds] = useState<{ username: string; password: string } | null>(null);
  const wrong = { phone: indianMobile(phone) ? '' : 'Enter your 10-digit mobile number', dob: dob ? '' : 'Enter the day, month and year you were born' };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    setError('');
    if (wrong.phone || wrong.dob) { requestAnimationFrame(() => focusFirstMistake()); return; }
    setBusy(true);
    try {
      setCreds(await data.runnerForgot(phone, dob));
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** They have just proved who they are: no need to type the new password straight away. */
  async function open() {
    try { await data.runnerLogin(creds!.username, creds!.password); nav('/me'); } catch { nav(`/login?u=${encodeURIComponent(creds!.username)}`); }
  }

  if (creds) {
    return (
      <RunnerShell hero={<><h1 className="text-3xl font-extrabold">Here is your login</h1><p className="mt-1.5 text-lg text-on-cloth-2">This is a new password – the old one no longer works.</p></>}>
        <section className="card p-5 sm:p-7" data-testid="forgot-done">
          <Credentials username={creds.username} password={creds.password} />
          <div className="mt-4"><Notice tone="warn">Write these down or save them in your notes. You need them to log in on another phone.</Notice></div>
          <Button size="lg" block className="mt-5" onClick={open} data-testid="forgot-open">Open my race pass</Button>
        </section>
      </RunnerShell>
    );
  }
  return (
    <RunnerShell hero={<><h1 className="text-3xl font-extrabold">Forgot password</h1><p className="mt-1.5 text-lg text-on-cloth-2">Tell us the phone number and date of birth you registered with, and get a new one.</p></>}>
      <section className="card p-5 sm:p-7">
        <form onSubmit={submit} noValidate className="space-y-6">
          <PhoneField label="Phone number" value={phone} onChange={setPhone} error={tried && wrong.phone ? wrong.phone : undefined} />
          <DobField label="Date of birth" value={dob} onChange={setDob} error={tried && wrong.dob ? wrong.dob : undefined} />
          {error && <Notice tone="error" data-testid="forgot-error">{error}</Notice>}
          <Button size="lg" block disabled={busy} data-testid="forgot-submit">{busy ? 'Checking…' : 'Get a new password'}</Button>
        </form>
        <Link to="/login" className="btn btn-ghost btn-block mt-2">Back to log in</Link>
      </section>
      <div className="mt-6"><AdvertisementBar /></div>
    </RunnerShell>
  );
}
