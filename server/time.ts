const TIMEZONE = process.env.EVENT_TIMEZONE ?? 'Asia/Kolkata';

/** "6 Dec, 6:42 am" in the event's time zone (locale = the viewer's language). */
export const fmtTime = (iso?: string, locale = 'en-IN') =>
  iso
    ? new Date(iso).toLocaleString(locale, { timeZone: TIMEZONE, hour: 'numeric', minute: '2-digit', hour12: true, day: 'numeric', month: 'short' })
    : '';

/** The start of the run as a moment in time – the date and time the organiser typed are the event's own clock. */
export function startOfRun(s?: { eventDate?: string; eventTime?: string }): string | undefined {
  const typed = s?.eventDate && s.eventTime ? Date.parse(`${s.eventDate}T${s.eventTime}:00Z`) : NaN;
  if (Number.isNaN(typed)) return undefined;
  const clock = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(typed).map((p) => [p.type, p.value]));
  const ahead = Date.parse(`${clock.year}-${clock.month}-${clock.day}T${clock.hour}:${clock.minute}:00Z`) - typed; // of UTC
  return new Date(typed - ahead).toISOString();
}

/** "6 December 2026" in the event's time zone. */
export const fmtDate = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone: TIMEZONE, day: 'numeric', month: 'long', year: 'numeric' }) : '';

/** "6:42 am" in the event's time zone. */
export const fmtClock = (iso?: string) =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: TIMEZONE, hour: 'numeric', minute: '2-digit', hour12: true }) : '';
