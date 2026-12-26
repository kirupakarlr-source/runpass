import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../data/MockDataService.ts';
import { data } from '../data/index.ts';
import type { Role, SessionUser } from '../../shared/types.ts';
import { PasswordField, TextField } from './fields.tsx';
import { RunnerShell } from './runner.tsx';
import { Button, Notice } from './ui.tsx';

const SUB: Record<Role, string> = { volunteer: 'Sign in to scan QR codes at the desk.', vendor: 'Sign in to see your Cash on Delivery orders.', admin: 'Sign in to manage registrations.' };
const DOOR: Record<Role, { to: string; name: string }> = { admin: { to: '/admin', name: 'Admin' }, volunteer: { to: '/volunteer/login', name: 'Volunteer' }, vendor: { to: '/vendor/login', name: 'Vendor' } };

/** Sign-in for the people who work at the run (admin, volunteers, vendors). */
export function LoginForm({ portal, title, onDone, footer }: { portal: Role; title: string; onDone: (u: SessionUser) => void; footer?: ReactNode }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [otherPortal, setOtherPortal] = useState<Role | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setOtherPortal(null);
    try {
      onDone(await data.login(username, password, portal));
    } catch (err) {
      setError((err as Error).message);
      const role = err instanceof ApiError ? err.body.role : undefined;
      if (role === 'admin' || role === 'volunteer' || role === 'vendor') setOtherPortal(role);
    } finally {
      setBusy(false);
    }
  }

  return (
    <RunnerShell staff={false} hero={<><h1 className="text-3xl font-extrabold">{title}</h1><p className="mt-1.5 text-lg text-on-cloth-2">{SUB[portal]}</p></>}>
      <section className="card p-5 sm:p-7">
        <form onSubmit={submit} className="space-y-5">
          <TextField label="Username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
          <PasswordField label="Password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          {error && (
            <Notice tone="error">
              {error}{' '}
              {otherPortal && <Link className="font-bold underline underline-offset-4" to={DOOR[otherPortal].to}>{`Go to ${DOOR[otherPortal].name} login →`}</Link>}
            </Notice>
          )}
          <Button size="lg" block disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
        </form>
      </section>
      {footer && <div className="mt-7">{footer}</div>}
    </RunnerShell>
  );
}
