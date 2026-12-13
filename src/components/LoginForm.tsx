import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../data/MockDataService.ts';
import { data } from '../data/index.ts';
import type { Role, SessionUser } from '../../shared/types.ts';
import { Button, Input, Logo, Notice } from './ui.tsx';
import { LanguageButton } from '../i18n.tsx';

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
      if (role === 'admin' || role === 'volunteer') setOtherPortal(role);
    } finally {
      setBusy(false);
    }
  }

  const dark = portal === 'volunteer'; // volunteer-styled login (follows the device theme like every other screen)
  return (
    <main className={`relative flex min-h-dvh items-center justify-center px-4 py-10 ${dark ? 'vol-root vol-bg' : ''}`} style={{ paddingTop: 'calc(2.5rem + env(safe-area-inset-top, 0px))', paddingBottom: 'calc(2.5rem + env(safe-area-inset-bottom, 0px))' }}>
      <div className="w-full max-w-[440px]">
        <div className="mb-6 flex items-center gap-3">
          <span className="min-w-0 shrink"><Logo dark={dark} /></span>
          <span className="ml-auto" />
          <LanguageButton variant={dark ? 'plain' : 'liquid'} />
        </div>
        <section className="glass p-6 sm:p-8">
          <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {portal === 'volunteer' ? 'Sign in to scan barcodes at the desk.' : portal === 'vendor' ? 'Sign in to see your Cash on Delivery orders.' : 'Sign in to manage registrations.'}
          </p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <Input label="Username" autoCapitalize="none" autoCorrect="off" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
            <Input label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            {error && (
              <Notice tone="error">
                <span>
                  {error}{' '}
                  {otherPortal && (
                    <Link className="font-semibold underline underline-offset-2" to={otherPortal === 'volunteer' ? '/volunteer/login' : '/admin'}>
                      {`Go to ${otherPortal === 'volunteer' ? 'Volunteer' : 'Admin'} login →`}
                    </Link>
                  )}
                </span>
              </Notice>
            )}
            <Button variant={dark ? 'brand' : 'primary'} size="lg" block disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
          </form>
          {footer}
        </section>
      </div>
    </main>
  );
}
