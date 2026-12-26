import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { data } from '../data/index.ts';
import { useSession } from '../useSession.ts';
import { TopBar } from '../components/runner.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { Notice, Splash } from '../components/ui.tsx';
import { useInstall } from '../install.ts';
import { pointPath, pointTitle, useScanPoints } from '../scanPoints.ts';

const BUILT_IN_LOOK: Record<string, { sub: string; icon: IconName; tint: string }> = {
  tshirt: { sub: 'Check-in · scan the runner’s QR code', icon: 'shirt', tint: 'bg-brand text-on-brand' },
  certificate: { sub: 'Finish · after the 5 km run', icon: 'medal', tint: 'bg-mango text-on-mango' },
};

/** Where are you scanning? One big button per scan point. */
export default function VolunteerHome() {
  const [user] = useSession('volunteer');
  const nav = useNavigate();
  const [points, err] = useScanPoints();
  const [q, setQ] = useState('');
  if (user === undefined) return <Splash />;
  if (user?.role !== 'volunteer') return <Navigate to="/volunteer/login" replace />;
  const few = !!points && points.length <= 4;
  const shown = (points ?? []).filter((pt) => few || pointTitle(pt).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="flex min-h-dvh flex-col" data-testid="volunteer-home">
      <div className="cloth pb-14" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}>
        <div className="mx-auto w-full max-w-2xl px-4">
          <TopBar home="/volunteer" />
          <h1 className="mt-6 text-3xl font-extrabold">Where are you scanning?</h1>
        </div>
      </div>
      <main id="main-content" tabIndex={-1} className="mx-auto -mt-9 flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 pb-6 focus:outline-none">
        {err && !points && <Notice tone="error">Couldn't load the scan points: {err}</Notice>}
        {points && points.length > 8 && (
          <input className="field" placeholder="Search scan points…" aria-label="Search scan points" value={q} onChange={(e) => setQ(e.target.value)} data-testid="point-search" />
        )}
        <div className={few ? 'grid gap-4' : 'grid gap-3 min-[26rem]:grid-cols-2'}>
          {shown.map((pt) => {
            const i = points!.indexOf(pt), look = BUILT_IN_LOOK[pt.id], title = pointTitle(pt);
            return (
              <Link key={pt.id} to={pointPath(pt.id)} data-testid="point-tile" data-point={pt.id}
                className={`card flex items-center gap-4 text-ink no-underline hover:border-brand ${few ? 'p-5 sm:p-6' : 'p-3.5'}`}>
                <span className={`grid shrink-0 place-items-center rounded-[var(--radius-control)] font-bold ${few ? 'h-20 w-20 text-4xl' : 'h-12 w-12 text-xl'} ${look?.tint ?? 'bg-brand-tint text-brand'}`}>
                  {look ? <Icon name={look.icon} className={few ? 'h-11 w-11' : 'h-7 w-7'} /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block break-words font-bold leading-tight ${few ? 'text-2xl' : 'text-lg'}`}>{title}</span>
                  {few && <span className="mt-0.5 block text-base text-ink-2">{look && pt.name !== title ? look.sub /* built-in, not renamed */ : `Scan point ${i + 1} of ${points!.length}`}</span>}
                </span>
                {few && <Icon name="right" className="h-7 w-7 text-brand" />}
              </Link>
            );
          })}
        </div>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <p className="text-base text-ink-2">Signed in as <b translate="no" className="font-semibold text-ink">{user.username}</b></p>
          <InstallApp />
          <button type="button" className="btn btn-ghost" onClick={async () => { await data.logout('volunteer'); nav('/volunteer/login', { replace: true }); }}><Icon name="logout" />Log out</button>
        </div>
      </main>
    </div>
  );
}

/** "Install app" – shown only when the phone offers it (Android Chrome), so the scanner opens like an app. */
export function InstallApp() {
  const install = useInstall();
  if (!install) return null;
  return <button type="button" onClick={install} data-testid="install-app" className="btn btn-outline"><Icon name="download" />Install the app</button>;
}
