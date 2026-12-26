import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { Logo, Stitch } from '../components/ui.tsx';
import { useEventName } from '../components/runner.tsx';
import { setForcedTheme } from '../theme.tsx';

/** A printable A4 poster: "Scan to register" with the QR code of the registration link (Admin → Reg form). */
export default function Poster() {
  const [params] = useSearchParams();
  const raw = params.get('url') ?? '';
  const url = /^https?:\/\/[^\s]+$/.test(raw) ? raw : `${location.origin}/register`;
  const address = url.replace(/^https?:\/\//, ''); // what someone without a QR scanner types
  const slash = address.includes('/') ? address.indexOf('/') : address.length;
  const eventName = useEventName();
  const [qr, setQr] = useState('');
  useEffect(() => { QRCode.toDataURL(url, { margin: 1, width: 1200, errorCorrectionLevel: 'M' }).then(setQr); }, [url]);
  // a printed poster is always light, whatever the device theme
  useEffect(() => { setForcedTheme('light'); return () => setForcedTheme(null); }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-[820px] flex-col items-center px-6 py-10 text-center print:min-h-0 print:py-0">
      <style>{'@page { size: A4 portrait; margin: 14mm; }'}</style>
      <div className="no-print mb-6 flex gap-2">
        <button className="btn btn-brand" onClick={() => window.print()} data-testid="poster-print">Print poster</button>
        <button className="btn btn-outline" onClick={() => window.close()}>Close</button>
      </div>
      <section className="card flex w-full flex-col items-center px-5 py-10 sm:px-8 sm:py-12 print:border-0 print:py-4" data-testid="poster">
        <Logo />
        <p className="mt-8 text-2xl font-bold text-brand">{eventName}</p>
        <h1 className="mt-1 text-[4rem] font-extrabold leading-none" style={{ fontStretch: '108%' }}>Scan to register</h1>
        <p className="mt-4 text-2xl text-ink-2">Point your phone camera at the code</p>
        {qr && <img src={qr} alt="QR code of the registration form" className="mt-8 h-[340px] w-[340px]" data-testid="poster-qr" />}
        <p className="mt-6 text-xl font-bold [overflow-wrap:anywhere]" data-testid="poster-url">{address.slice(0, slash)}<wbr />{address.slice(slash)}</p>
        <div className="mt-10 w-full text-brand"><Stitch done={1} of={1} /></div>
        <ol className="mt-6 grid w-full gap-4 text-left sm:grid-cols-3 sm:gap-6 print:grid-cols-3 print:gap-6">
          {['Scan the code and answer a few questions', 'Your race pass appears on your phone', 'Show it at the T-shirt desk on race day'].map((t, i) => (
            <li key={i} className="flex items-start gap-3">
              <span className="race-number text-[3.5rem] text-brand">{i + 1}</span>
              <span className="self-center text-lg font-semibold leading-snug sm:self-auto sm:pt-1 print:self-auto">{t}</span>
            </li>
          ))}
        </ol>
      </section>
    </main>
  );
}
