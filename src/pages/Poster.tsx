import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { Logo } from '../components/ui.tsx';
import { useEventName } from '../components/runner.tsx';
import { setForcedTheme } from '../theme.tsx';

/** A printable A4 poster: "Scan to register" with the QR code of the registration link (Admin → Reg form). */
export default function Poster() {
  const [params] = useSearchParams();
  const raw = params.get('url') ?? '';
  const url = /^https?:\/\/[^\s]+$/.test(raw) ? raw : `${location.origin}/register`;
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
        <button className="btn btn-glass" onClick={() => window.close()}>Close</button>
      </div>
      <section className="glass flex w-full flex-col items-center px-8 py-12 print:border-0 print:py-4" data-testid="poster">
        <Logo />
        <p className="eyebrow mt-8 !text-base">{eventName}</p>
        <h1 className="mt-2 text-5xl font-bold tracking-tight text-slate-900">Scan to register</h1>
        <p className="mt-3 text-lg text-slate-600">Point your phone camera at the code</p>
        <div className="mt-8 rounded-3xl bg-white p-5 shadow-[0_0_0_1px_rgb(15_23_42/0.08),0_20px_50px_-24px_rgb(15_23_42/0.45)]">
          {qr && <img src={qr} alt="QR code of the registration form" className="h-[340px] w-[340px]" data-testid="poster-qr" />}
        </div>
        <p className="mt-6 break-all font-mono text-lg font-semibold text-slate-800" data-testid="poster-url">{url}</p>
        <ol className="mt-10 grid w-full grid-cols-3 gap-4 text-left">
          {['Scan the code and fill in the form', 'Save your username and password', 'Log in to see your barcode'].map((t, i) => (
            <li key={i} className="glass-inset flex items-start gap-3 p-4 print:border print:border-slate-300">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-600 font-bold text-white">{i + 1}</span>
              <span className="text-[15px] font-medium leading-snug text-slate-800">{t}</span>
            </li>
          ))}
        </ol>
      </section>
    </main>
  );
}
