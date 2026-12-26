import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Button, Notice } from '../components/ui.tsx';
import { PasswordField, TextField } from '../components/fields.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { RunnerShell, useRunnerManifest } from '../components/runner.tsx';

/** Runner login: phone number (or username) and the password they got after registering. */
export default function RunnerLogin() {
  useRunnerManifest();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { state } = useLocation(); // the phone number just typed on the form: handed over here, never in the address
  const [username, setUsername] = useState(params.get('u') ?? (state as { u?: string } | null)?.u ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // already signed in on this phone → straight to My page
  useEffect(() => { data.runnerMe().then((me) => { if (me) nav('/me', { replace: true }); }, () => {}); }, [nav]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await data.runnerLogin(username, password);
      nav('/me');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <RunnerShell hero={<><h1 className="text-3xl font-extrabold">Log in</h1><p className="mt-1.5 text-lg text-on-cloth-2">See your race pass, bib number and certificate.</p></>}>
      <section className="card p-5 sm:p-7">
        <form onSubmit={submit} className="space-y-5">
          <TextField label="Phone number or username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username" required
            value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} />
          <PasswordField label="Password" hint="The 5 numbers you got when you registered." inputMode="numeric" autoComplete="current-password" required
            value={password} onChange={(e) => setPassword(e.target.value.trim())} />
          {error && <Notice tone="error" data-testid="login-error">{error}</Notice>}
          <Button size="lg" block disabled={busy} data-testid="runner-login">{busy ? 'Logging in…' : 'Log in'}</Button>
        </form>
        <Link to="/forgot" className="btn btn-outline btn-block mt-3" data-testid="forgot-link">Forgot password?</Link>
        <p className="mt-5 text-center text-base text-ink-2">Not registered yet? <Link to="/register" className="font-semibold text-brand underline underline-offset-4">Register</Link></p>
      </section>
      <div className="mt-6"><AdvertisementBar /></div>
    </RunnerShell>
  );
}
