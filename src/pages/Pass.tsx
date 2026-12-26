import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { data } from '../data/index.ts';
import type { PublicPass } from '../../shared/types.ts';
import { QrCode, downloadQrPng } from '../components/QrCode.tsx';
import { Icon } from '../components/icons.tsx';
import { RunnerShell, SharePass, WhenWhere, useEvent } from '../components/runner.tsx';
import { Bib, Button } from '../components/ui.tsx';

/** A race pass opened from a shared link: the QR code, ready to show at the desk. No login. */
export default function Pass() {
  const { barcode = '' } = useParams();
  const event = useEvent();
  const [pass, setPass] = useState<PublicPass | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    data.getPass(barcode).then(setPass, () => { setPass(null); setFailed(true); }); // no connection is not "no such pass"
  }, [barcode]);

  if (!pass) {
    return (
      <RunnerShell hero={<h1 className="text-3xl font-extrabold">{pass === undefined ? 'Race pass' : failed ? 'Could not load this pass' : 'Pass not found'}</h1>}>
        <section className="card p-6">
          <p className="text-lg" role="status">{pass === undefined ? 'Loading…' : failed ? 'Check your internet connection, then reload the page.' : 'Check the link, or log in to see your pass.'}</p>
          {pass === null && <Link to="/login" className="btn btn-brand btn-lg btn-block mt-5">Log in</Link>}
        </section>
      </RunnerShell>
    );
  }
  return (
    <RunnerShell hero={<><h1 className="break-words text-3xl font-extrabold">{pass.name || 'Your pass'}</h1><p className="mt-1.5 text-lg text-on-cloth-2">Show this code at the T-shirt desk, and again at the finish.</p></>}>
      <Bib band={event?.eventName} animate className="px-5 pb-7">
        <div className="flex justify-center [&_svg]:h-auto [&_svg]:max-w-full"><QrCode value={pass.barcode} name={pass.name} height={125} fontSize={18} /></div>
      </Bib>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <Button variant="primary" onClick={() => downloadQrPng(pass.barcode, pass.name)}><Icon name="download" />Save picture</Button>
        <SharePass barcode={pass.barcode} name={pass.name} eventName={event?.eventName ?? ''} />
      </div>
      {event && (event.eventDate || event.venue) && <section className="card mt-5 p-5"><WhenWhere event={event} /></section>}
    </RunnerShell>
  );
}
