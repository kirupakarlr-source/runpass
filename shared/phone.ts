/**
 * Indian mobile numbers, however they are typed, pasted or filled in by the phone:
 * "+91 98400 12345", "0091…", "098400 12345", "98400-12345" → "9840012345".
 */
const digitsOf = (raw: string) => String(raw ?? '').replace(/\D/g, '');

/** Takes the country code or leading 0 off a complete number; anything else stays as it is (digits only). */
export function localDigits(raw: string): string {
  const d = digitsOf(raw);
  if (d.length === 14 && d.startsWith('0091')) return d.slice(4);
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 11 && d.startsWith('0')) return d.slice(1);
  return d;
}
/** The 10-digit number, or '' when it isn't an Indian mobile number. */
export function indianMobile(raw: string): string {
  const d = localDigits(raw);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}
/**
 * What a phone field shows while someone types. Ten digits at most – but a number that starts like a country code
 * (91… or 0…) may run on until it is complete, then the code drops off. (Simply cutting after ten digits turned a
 * pasted "+91 98400 12345" into 9198400123: a valid-looking, wrong number.)
 */
export function typedMobile(raw: string): string {
  const d = localDigits(raw);
  if (d.length <= 10) return d;
  if (d.length <= 13 && (d.startsWith('0091') || (d.length < 12 && d.startsWith('91')))) return d;
  return d.slice(0, 10);
}
/** 9840012345 → "98400 12345", the way people read it out. */
export const spacedMobile = (d: string) => (/^\d{10}$/.test(d) ? `${d.slice(0, 5)} ${d.slice(5)}` : d);
