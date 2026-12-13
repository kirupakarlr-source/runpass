import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Button, Notice } from '../components/ui.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { Badge, Credentials, RunnerShell, useRunnerManifest } from '../components/runner.tsx';

/** Forgot password: phone + date of birth → their username and a NEW password. */
export default function RunnerForgot() {
  useRunnerManifest();
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [creds, setCreds] = useState<{ username: string; password: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setCreds(await data.runnerForgot(phone, dob));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (creds) {
    return (
      <RunnerShell>
        <section className="glass p-6 sm:p-8" data-testid="forgot-done">
          <Badge>✓</Badge>
          <h1 className="text-2xl font-semibold">Here is your login</h1>
          <p className="mb-4 mt-1 text-sm text-slate-500">This is a new password – the old one no longer works.</p>
          <Credentials username={creds.username} password={creds.password} />
          <div className="mt-4"><Notice tone="warn"><span><b className="font-semibold">Save these in your notes</b> – you will need them to log in.</span></Notice></div>
          <Link to={`/login?u=${encodeURIComponent(creds.username)}`} className="btn btn-brand btn-lg btn-block mt-6">Log in now</Link>
        </section>
      </RunnerShell>
    );
  }
  return (
    <RunnerShell>
      <>
      <section className="glass p-6 sm:p-8">
        <h1 className="text-2xl font-semibold">Forgot password</h1>
        <p className="mt-1 text-sm text-slate-500">Enter the phone number and date of birth you registered with. We'll show your username and a new password.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <label className="block">
            <span className="field-label">Phone number</span>
            <input className="field font-mono tracking-wide" type="tel" inputMode="numeric" autoComplete="tel-national" required aria-label="Phone number"
              value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="98400 12345" />
          </label>
          <label className="block">
            <span className="field-label">Date of birth</span>
            <input className="field" type="date" required aria-label="Date of birth" min="1906-01-01" max={new Date().toISOString().slice(0, 10)}
              value={dob} onChange={(e) => setDob(e.target.value)} />
          </label>
          {error && <Notice tone="error" data-testid="forgot-error">{error}</Notice>}
          <Button variant="brand" size="lg" block disabled={busy} data-testid="forgot-submit">{busy ? 'Checking…' : 'Submit'}</Button>
          <AdvertisementBar />
        </form>
        <p className="mt-4 text-center text-sm"><Link to="/login" className="font-semibold text-brand-700 underline-offset-2 hover:underline">← Back to log in</Link></p>
      </section>
      <div className="mt-5">
        <p className="text-center text-sm text-slate-500">Are you a volunteer?</p>
        <Link to="/volunteer/login" data-testid="forgot-login-as-volunteer" className="btn btn-glass mt-2.5 min-h-12 w-full !text-[15px]">
          Login as Volunteer <span aria-hidden>→</span>
        </Link>
      </div>
      </>
    </RunnerShell>
  );
}
