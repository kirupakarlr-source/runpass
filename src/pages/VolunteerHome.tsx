import { Link, Navigate, useNavigate } from 'react-router-dom';
import { data } from '../data/index.ts';
import { useSession } from '../useSession.ts';
import { Logo } from '../components/ui.tsx';
import { LanguageButton } from '../i18n.tsx';
import { useInstall } from '../install.ts';
import { useState } from 'react';
import { pointPath, pointTitle, useScanPoints } from '../scanPoints.ts';

const TINTS = ['from-sky-400/35 to-sky-600/20', 'from-emerald-400/35 to-emerald-600/20', 'from-violet-400/35 to-violet-600/20', 'from-amber-400/35 to-amber-600/20', 'from-rose-400/35 to-rose-600/20', 'from-teal-400/35 to-teal-600/20'];
const BUILT_IN_LOOK: Record<string, { sub: string; icon: string }> = {
  tshirt: { sub: 'Check-in · scan the runner’s QR code', icon: '👕' },
  certificate: { sub: 'Finish · after the 5 km run', icon: '🏅' },
};

export default function VolunteerHome() {
  const [user] = useSession('volunteer');
  const nav = useNavigate();
  const [points, err] = useScanPoints();
  const [q, setQ] = useState('');
  if (user === undefined) return null;
  if (user?.role !== 'volunteer') return <Navigate to="/volunteer/login" replace />;
  return (
    <div className="vol-root vol-bg flex min-h-dvh flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
      <header className="glass-dark app-header mx-auto w-full max-w-xl">
        <Logo dark />
        <span className="ml-auto min-w-0 flex-1 truncate text-right text-sm text-slate-300">{user.username}</span>
        <LanguageButton variant="plain" />
        <button className="btn btn-sm border border-white/20 bg-white/10 text-white hover:bg-white/20"
          onClick={async () => { await data.logout('volunteer'); nav('/volunteer/login', { replace: true }); }}>Log out</button>
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4 py-4">
        {err && !points && <p className="rounded-2xl bg-red-500/20 px-4 py-3 text-sm">Couldn't load the scan points: {err}</p>}
        {points && (points.length <= 3 ? (
          // a few points: big tiles that fill the screen
          points.map((pt, i) => {
            const look = BUILT_IN_LOOK[pt.id];
            const title = pointTitle(pt);
            return (
              <Link key={pt.id} to={pointPath(pt.id)} aria-label={title} data-testid="point-tile" data-point={pt.id}
                className={`glass-dark group relative flex flex-1 flex-col items-center justify-center gap-3 overflow-hidden rounded-[2rem] bg-gradient-to-br ${TINTS[i % TINTS.length]} px-6 py-8 text-center transition active:scale-[0.98]`}>
                <span className="grid h-16 w-16 place-items-center rounded-2xl bg-white/15 text-4xl font-bold shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]">{look?.icon ?? i + 1}</span>
                <span className="text-[clamp(1.75rem,8vw,2.5rem)] font-bold leading-tight tracking-tight">{title}</span>
                <span className="text-sm text-white/70">{look && pt.name !== title ? look.sub /* built-in, not renamed */ : `Scan point ${i + 1} of ${points.length}`}</span>
              </Link>
            );
          })
        ) : (
          // many points: a compact list with a search box
          <>
            <p className="px-1 text-sm text-white/70">Choose where you are scanning ({points.length} scan points)</p>
            {points.length > 8 && (
              <input className="w-full rounded-2xl border border-white/15 bg-white/10 px-4 py-3 text-base text-white placeholder:text-white/50 focus:outline-none focus:ring-2 focus:ring-emerald-400/60"
                placeholder="Search scan points…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="point-search" />
            )}
            <div className="grid grid-cols-2 gap-3">
              {points.filter((pt) => pointTitle(pt).toLowerCase().includes(q.trim().toLowerCase())).map((pt) => {
                const i = points.indexOf(pt);
                const title = pointTitle(pt);
                return (
                  <Link key={pt.id} to={pointPath(pt.id)} aria-label={title} data-testid="point-tile" data-point={pt.id}
                    className={`glass-dark flex min-h-[96px] items-center gap-3 rounded-2xl bg-gradient-to-br ${TINTS[i % TINTS.length]} px-4 py-3 transition active:scale-[0.98]`}>
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white/15 text-lg font-bold">{BUILT_IN_LOOK[pt.id]?.icon ?? i + 1}</span>
                    <span className="min-w-0 break-words text-lg font-semibold leading-tight">{title}</span>
                  </Link>
                );
              })}
            </div>
          </>
        ))}
        <div className="flex justify-center"><InstallApp /></div>
      </main>
    </div>
  );
}

/** "Install app" – shown only when the phone offers it (Android Chrome), so the scanner opens like an app. */
export function InstallApp() {
  const install = useInstall();
  if (!install) return null;
  return (
    <button type="button" onClick={install} data-testid="install-app"
      className="btn btn-sm btn-glass px-4">
      ⤓ Install RunPass app
    </button>
  );
}
