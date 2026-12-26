import type { Participant } from './types.ts';

/**
 * How long a runner took – from two scans the desks make anyway: the T-shirt (check-in) and the certificate (finish).
 *
 * Everyone who was checked in before the run started counts from the start time (Admin → Registration form); who came
 * later, or when no start time is set, counts from their T-shirt. Shared by the admin list, the export and the certificate.
 */
export interface RunTime {
  ms: number;
  /** Counted from the start time of the run – otherwise from the T-shirt. */
  official: boolean;
  from: string; // ISO
  /** Still on the way: `ms` is the time so far. */
  running: boolean;
}

/** Someone who has not come to the finish after this long is no longer "running" (went home, or was never scanned). */
const GIVEN_UP_MS = 12 * 3_600_000;

export function runTime(p: Pick<Participant, 'tshirtIssuedAt' | 'certificateIssuedAt'>, startsAt?: string, now = Date.now()): RunTime | null {
  if (!p.tshirtIssuedAt) return null;
  const shirt = Date.parse(p.tshirtIssuedAt), start = startsAt ? Date.parse(startsAt) : NaN;
  const end = p.certificateIssuedAt ? Date.parse(p.certificateIssuedAt) : now;
  const official = shirt <= start && start <= end; // false as well when no start time is set (NaN)
  const from = official ? start : shirt, ms = end - from;
  if (!(ms >= 0) || (!p.certificateIssuedAt && ms > GIVEN_UP_MS)) return null;
  return { ms, official, from: new Date(from).toISOString(), running: !p.certificateIssuedAt };
}

/** The run's name for headings: "Swadeshi" → "Swadeshi Run" (the event name itself, e.g. "5 km Run", goes on the bib). */
export const nameOfRun = (heading?: string) => { const h = heading?.trim() || 'Swadeshi Run'; return /run|marathon|walk/i.test(h) ? h : `${h} Run`; };

/** "35 min", "1 h 12 min" – whole minutes, because a scan at a desk is not a finish line. */
export function fmtRunTime(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'under 1 min';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}
