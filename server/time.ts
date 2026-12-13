const TIMEZONE = process.env.EVENT_TIMEZONE ?? 'Asia/Kolkata';

/** "6 Dec, 6:42 am" in the event's time zone (locale = the viewer's language). */
export const fmtTime = (iso?: string, locale = 'en-IN') =>
  iso
    ? new Date(iso).toLocaleString(locale, { timeZone: TIMEZONE, hour: 'numeric', minute: '2-digit', hour12: true, day: 'numeric', month: 'short' })
    : '';

/** "6 December 2026" in the event's time zone. */
export const fmtDate = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone: TIMEZONE, day: 'numeric', month: 'long', year: 'numeric' }) : '';

/** "6:42 am" in the event's time zone. */
export const fmtClock = (iso?: string) =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: TIMEZONE, hour: 'numeric', minute: '2-digit', hour12: true }) : '';
