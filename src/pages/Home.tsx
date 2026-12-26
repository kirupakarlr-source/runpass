import { Link } from 'react-router-dom';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { StaffDoors, TopBar, WhenWhere, runName, useEvent, useRunnerManifest } from '../components/runner.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { Bib, Stitch } from '../components/ui.tsx';

const STEPS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'form', title: 'Register', text: 'Answer a few questions. Your race pass is ready straight away.' },
  { icon: 'qr', title: 'Show your pass', text: 'A volunteer scans it at the desk and gives you your T-shirt.' },
  { icon: 'medal', title: 'Finish the run', text: 'Show it once more. Your certificate appears on your phone.' },
];

/** The front door: register, or open the pass you already have. */
export default function Home() {
  useRunnerManifest();
  const event = useEvent();
  const distance = event?.descriptions?.[0] || '5 km';
  const [, number = '5', unit = 'km'] = distance.match(/^\s*(\d+(?:\.\d+)?)\s*(\S*)/) ?? [];
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="cloth pb-16" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}>
        <div className="mx-auto max-w-[64rem] px-4">
          <TopBar />
          <div className="grid items-center gap-8 pt-8 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:gap-14 md:pt-14">
            <div>
              <h1 className="break-words text-4xl font-extrabold md:text-[3.75rem]" style={{ fontStretch: '112%' }}>{event ? runName(event) : '\u00a0'}</h1>
              <p className="mt-3 max-w-[34ch] text-lg text-on-cloth-2 md:text-xl">Register in about two minutes and carry your race pass on your phone.</p>
              <div className="mt-6 grid gap-3 sm:max-w-md">
                <Link to="/register" className="btn btn-mango btn-lg" data-testid="home-register">Register for the run</Link>
                <Link to="/login" className="btn btn-cloth btn-lg" data-testid="home-pass"><Icon name="qr" />Show my race pass</Link>
              </div>
            </div>
            <div className="mx-auto w-full max-w-[21rem] rotate-[-2.5deg] md:max-w-[25rem]" aria-hidden>
              <Bib animate band={event?.eventName ?? '\u00a0'} className="px-6 pb-7 text-center">
                <p translate="no" className="race-number text-[9.5rem] text-ink md:text-[12rem]">{number}<span className="text-[0.4em]">{unit.toUpperCase()}</span></p>
                <p className="mt-4 border-t-2 border-dashed border-edge pt-3 text-xl font-bold text-ink-2">Your name here</p>
              </Bib>
            </div>
          </div>
        </div>
      </div>
      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[64rem] flex-1 px-4 pb-10 focus:outline-none">
        {event && (event.eventDate || event.eventTime || event.venue) && <div className="card relative -mt-8 p-5 sm:max-w-xl"><WhenWhere event={event} /></div>}
        <section className="pt-10" aria-labelledby="how">
          <h2 id="how" className="text-2xl font-bold">How it works</h2>
          <div className="mt-4 text-brand"><Stitch done={0} of={1} /></div>
          <ol className="mt-5 grid gap-5 md:grid-cols-3 md:gap-8">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex gap-4 md:block">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[var(--radius-control)] bg-mango text-on-mango"><Icon name={s.icon} className="h-6 w-6" /></span>
                <div className="md:mt-3">
                  <h3 className="text-xl font-bold">{`${i + 1}. ${s.title}`}</h3>
                  <p className="mt-0.5 max-w-[36ch] text-base text-ink-2">{s.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
        <div className="mx-auto mt-10 max-w-[31rem]"><AdvertisementBar /></div>
      </main>
      <StaffDoors />
    </div>
  );
}
