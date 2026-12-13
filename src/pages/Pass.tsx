import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { data } from '../data/index.ts';
import type { PublicPass } from '../../shared/types.ts';
import { Barcode, downloadBarcodePng } from '../components/Barcode.tsx';
import { Button, Logo } from '../components/ui.tsx';
import { LanguageButton } from '../i18n.tsx';

export default function Pass() {
  const { barcode = '' } = useParams();
  const [pass, setPass] = useState<PublicPass | null | undefined>(undefined);
  useEffect(() => {
    data.getPass(barcode).then(setPass, () => setPass(null));
  }, [barcode]);

  return (
    <main className="relative flex min-h-dvh flex-col items-center px-4 py-10" style={{ paddingTop: 'calc(1.25rem + env(safe-area-inset-top, 0px))', paddingBottom: 'calc(2.5rem + env(safe-area-inset-bottom, 0px))', paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))', paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))' }}>
      <div className="w-full max-w-[440px]">
        <div className="mb-6 flex items-center gap-3">
          <span className="min-w-0 shrink"><Logo /></span>
          <span className="ml-auto" />
          <LanguageButton />
        </div>
        {pass === undefined ? (
          <p className="text-center text-slate-500">Loading…</p>
        ) : !pass ? (
          <section className="glass p-8 text-center"><h1 className="text-xl font-semibold">Pass not found</h1><p className="mt-1 text-slate-500">Check the link and try again.</p></section>
        ) : (
          <section className="glass overflow-hidden text-center">
            <div className="px-6 pb-5 pt-7">
              <p className="eyebrow">5 km Run · Race pass</p>
              <h1 className="mt-1.5 break-words text-2xl font-semibold">{pass.name || 'Your pass'}</h1>
            </div>
            {/* perforation */}
            <div className="relative h-0 border-t-2 border-dashed border-slate-900/10">
              <span className="absolute -left-3 -top-3 h-6 w-6 rounded-full bg-[#eef2f7]" />
              <span className="absolute -right-3 -top-3 h-6 w-6 rounded-full bg-[#eef2f7]" />
            </div>
            <div className="px-6 py-6">
              <div className="mx-auto flex max-w-full justify-center overflow-hidden rounded-2xl bg-white p-3 shadow-[inset_0_0_0_1px_rgb(15_23_42/0.06)] [&_svg]:h-auto [&_svg]:max-w-full">
                <Barcode value={pass.barcode} name={pass.name} height={90} />
              </div>
              <p className="mt-4 text-sm text-slate-600">Show this barcode at the T-shirt desk and the certificate desk.</p>
              <Button variant="primary" size="lg" block className="mt-5" onClick={() => downloadBarcodePng(pass.barcode, pass.name)}>Download PNG</Button>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
