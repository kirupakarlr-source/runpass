import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import { useSession } from '../useSession.ts';
import type { Participant } from '../../shared/types.ts';
import { QrCode } from '../components/QrCode.tsx';
import { Button, Splash } from '../components/ui.tsx';

export default function AdminPrint() {
  const [user] = useSession('admin');
  const [rows, setRows] = useState<Participant[] | null>(null);

  useEffect(() => {
    if (user?.role !== 'admin') return;
    const unsub = data.subscribeParticipants((r) => {
      setRows([...r].sort((a, b) => a.name.localeCompare(b.name)));
      unsub();
    });
    return unsub;
  }, [user]);

  if (user === undefined) return <Splash />;
  if (user?.role !== 'admin') return <p className="p-8 text-center">Please <Link className="underline" to="/admin">sign in as admin</Link> first.</p>;
  if (!rows) return <p className="p-8 text-center">Loading…</p>;
  return (
    <div className="p-4">
      <div className="no-print mb-4 flex items-center gap-3">
        <h1 className="mr-auto text-xl font-bold">All QR codes ({rows.length})</h1>
        <Button onClick={() => window.print()}>Print</Button>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 print:grid-cols-3">
        {rows.map((r) => (
          <div key={r.id} className="break-inside-avoid rounded-lg border border-line p-2 text-center">
            <div className="flex justify-center"><QrCode value={r.barcode} name={r.name} height={45} width={1.5} fontSize={12} /></div>
            <p className="font-mono text-xs text-ink-2">{r.phone || '—'}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
