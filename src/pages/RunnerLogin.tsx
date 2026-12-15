import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Button, Notice } from '../components/ui.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { RunnerShell, useRunnerManifest } from '../components/runner.tsx';

/** Runner login: the username and password they got after registering. */
export default function RunnerLogin() {
  useRunnerManifest();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [username, setUsername] = useState(params.get('u') ?? '');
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
    <RunnerShell>
      <section className="glass p-6 sm:p-8">
        <p className="eyebrow">Swadeshi Run · Runners</p>
        <h1 className="mt-1 text-2xl font-semibold">Log in</h1>
        <p className="mt-1 text-sm text-slate-500">See your QR code, your bib number after check-in and your certificate after the run.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <label className="block">
            <span className="field-label">Username</span>
            <input className="field font-mono" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username" required
              value={username} onChange={(e) => setUsername(e.target.value.trim().toLowerCase())} placeholder="e.g. nir_swadeshi" aria-label="Username" />
          </label>
          <label className="block">
            <span className="field-label">Password</span>
            <input className="field font-mono" type="password" inputMode="numeric" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value.trim())} aria-label="Password" />
          </label>
          {error && <Notice tone="error" data-testid="login-error">{error}</Notice>}
          <Button variant="brand" size="lg" block disabled={busy} data-testid="runner-login">{busy ? 'Logging in…' : 'Log in'}</Button>
          <AdvertisementBar />
        </form>
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <Link to="/forgot" className="font-semibold text-brand-700 underline-offset-2 hover:underline" data-testid="forgot-link">Forgot password?</Link>
          <Link to="/register" className="text-slate-500 underline-offset-2 hover:underline">New? Register</Link>
        </div>
      </section>
    </RunnerShell>
  );
}
