import { useEffect, useState } from 'react';
import { data } from './data/index.ts';
import { DEFAULT_POINT_NAMES, type Participant, type ScanPoint } from '../shared/types.ts';

/** The built-in points keep their old screen names while the admin hasn't renamed them. */
const OLD_TITLES: Record<string, string> = { tshirt: 'Issue T-Shirt', certificate: 'Issue Certificate' };
export const isBuiltIn = (id: string) => id === 'tshirt' || id === 'certificate';

/** The name volunteers see on the button and the scan screen. */
export const pointTitle = (pt: ScanPoint) => (isBuiltIn(pt.id) && pt.name === DEFAULT_POINT_NAMES[pt.id] ? OLD_TITLES[pt.id] : pt.name);
/** Where its scan screen lives (the built-in ones keep their old addresses). */
export const pointPath = (id: string) => (isBuiltIn(id) ? `/volunteer/${id}` : `/volunteer/scan/${id}`);

let cache: ScanPoint[] | null = null;
/** The scan points in order (cached, refreshed every time a screen that uses them opens). */
export function useScanPoints(): [ScanPoint[] | null, string] {
  const [list, setList] = useState<ScanPoint[] | null>(cache);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    data.getScanPoints().then((l) => { cache = l; if (alive) { setList(l); setErr(''); } }, (e) => alive && setErr(e.message));
    return () => { alive = false; };
  }, []);
  return [list, err];
}

/** When this person was scanned at this point (undefined = not yet). */
export function pointDoneAt(p: Participant, id: string): string | undefined {
  return id === 'tshirt' ? p.tshirtIssuedAt : id === 'certificate' ? p.certificateIssuedAt : p.stamps?.[id]?.at;
}
