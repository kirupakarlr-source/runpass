export type Role = 'admin' | 'volunteer' | 'vendor';
export const TSHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'] as const;
export type TshirtSize = (typeof TSHIRT_SIZES)[number];

export interface Participant {
  id: string;
  barcode: string; // random, e.g. "RUN-7K3QX9MP"
  name: string; // '' if not given (older registrations)
  email: string; // lowercased, '' if not answered
  phone: string; // digits only, '' if not answered
  tshirtSize: TshirtSize | ''; // '' if not answered / not asked
  submittedAt: string; // ISO
  tshirtIssuedAt?: string;
  tshirtIssuedBy?: string;
  certificateIssuedAt?: string;
  certificateIssuedBy?: string;
  printNumber?: number; // print (bib) number – on labels, and in messages via {bib}
  blockedAt?: string; // blocked by an admin: scans show red "Blocked"
  blockedBy?: string;
  /** Older registrations (Google Form): other questions, question → answer. Used by the census in Admin → Reg form. */
  answers?: Record<string, string>;
  /** Scans at the scan points the admin added (beyond the first two), point id → when / by whom. */
  stamps?: Record<string, { at: string; by: string }>;
  /** The scratch card this runner scratched on /me (Admin → Scratch cards), once revealed. */
  scratch?: { cardId: string; at: string };
  /** The scratch card assigned to this runner (random, persisted on first assignment). */
  scratchCardId?: string;
  /** Second scratch card, assigned after check-out (certificate), and its reveal. */
  scratchFinishCardId?: string;
  scratchFinish?: { cardId: string; at: string };
  // ---- Registration form (own form) ----
  dob?: string; // YYYY-MM-DD
  age?: number;
  gender?: Gender;
  emergencyName?: string;
  emergencyPhone?: string;
  // ---- Runner login (personal page) ----
  username?: string; // e.g. nir_swadeshi
  passwordHash?: string;
  loginFails?: number; // wrong passwords in a row (5 → locked for 15 min)
  lockedUntil?: string;
  sessionVersion?: number; // bumped on a new password: older sign-ins stop working
  /** Messages on the runner's page (and as phone notifications when they allowed them). */
  notifications?: RunnerNotification[];
  pushSubs?: PushSub[];
  /** Copy of the registration in the Google Sheet (backup). */
  backedUpAt?: string;
  backupError?: string;
  /** Extra person registered together with this one (same submission). Companions are full
   *  separate runner accounts (own QR/username/password//me); `primaryId` points back here. */
  primaryId?: string; // on a companion: the primary participant's id
  companionIds?: string[]; // on a primary: its companions' ids, in order
}

export const GENDER = ['Male', 'Female'] as const;
export type Gender = (typeof GENDER)[number];
/** Sizes offered on the registration form (older registrations may also have XS). */
export const FORM_TSHIRT_SIZES = ['S', 'M', 'L', 'XL', 'XXL'] as const;

export type NotificationKind = 'registered' | 'checkin' | 'checkout' | 'duplicate';
/** Placeholder values captured when a template message was sent, so it can re-render in the viewer's language. */
export interface TplSnapshot { name?: string; barcode?: string; bib?: string | number; size?: string; checkinAt?: string; checkoutAt?: string; item?: number; placedAt?: string; phone?: string }
export interface RunnerNotification { id: string; kind: NotificationKind; at: string; read?: boolean; text?: string /* rendered Admin → Messages template, frozen at send time */; tpl?: TplSnapshot }
export const NOTIFICATION_TEXT: Record<NotificationKind, { title: string; body: string }> = {
  registered: { title: 'Registration confirmed', body: 'Your registration is confirmed. A unique QR code has been created for you – please log in to view it.' },
  checkin: { title: 'Your BIB NUMBER is ready', body: 'You have been checked in. Your BIB NUMBER is ready – kindly collect it at the bib counter.' },
  checkout: { title: 'Your CERTIFICATE is ready', body: 'Congratulations on completing the run! Your CERTIFICATE is ready – please download and keep it as a memento of your achievement.' },
  duplicate: { title: 'Already registered', body: 'You are already registered for this event – please log in to see your QR code.' },
};
export interface PushSub { endpoint: string; keys: { p256dh: string; auth: string }; at: string }

/** A scratch card (Admin → Scratch cards): the image revealed when a runner scratches it, + phone. */
export interface ScratchCard {
  id: string;
  display: string; // legacy text message (older cards); '' when the card is image-based
  phone: string; // phone number shown under the image
  active: boolean;
  imageDataUrl?: string; // uploaded image shown on reveal (base64 locally; hosted URL after Blob migration)
  imageUrl?: string; // hosted image URL (Vercel Blob) when migrated from the local data URL
  products?: string[]; // up to 3 uploaded product images shown via "Display Products" (base64 locally, or hosted URLs)
  productVendors?: string[]; // vendor username linked to each product (index-aligned, '' = no vendor / no Cash on Delivery button)
}
/** A Cash on Delivery order a runner placed from a product – it lands in that vendor's account. */
export interface ProductOrder {
  id: string;
  vendor: string; // vendor username the product is linked to (snapshot at order time)
  cardId: string;
  product: number; // index into the card's products (0–2)
  participantId: string;
  name: string; // buyer details pulled from the event registration
  phone: string;
  at: string; // ISO
}
export interface VendorOrderView extends ProductOrder {
  imageUrl: string | null; // versioned URL of the ordered product image (null when the card/product is gone)
  waText?: string; // the vendor's WhatsApp reply, rendered from Admin → Messages (Vendor reply message)
}

export interface ScratchView {
  cardId: string;
  display: string;
  phone: string;
  imageUrl: string | null; // versioned URL of the card image (null for legacy text cards)
  products: string[]; // versioned URLs of the card's product images (max 3)
  orderable?: boolean[]; // per product: a vendor is linked, so Cash on Delivery can be offered
  ordered?: boolean[]; // per product: this runner already placed the order
  revealed: boolean; // this runner has already scratched this card
}

/** What the runner sees on their personal page. */
export interface RunnerView {
  name: string;
  username: string;
  barcode: string;
  bib?: number; // after check-in
  checkedInAt?: string;
  checkedOutAt?: string;
  eventName: string;
  notifications: (RunnerNotification & { title: string; body: string })[];
  pushKey: string; // for "Turn on notifications"
  pushOn: boolean; // this runner has at least one phone/browser subscribed
  bibOn?: boolean; // Admin → Reg form toggle (default on)
  messageTextSize?: MessageTextSize; // Admin → Messages text size (default m)
  scratch?: ScratchView; // the runner's random scratch card (Admin → Scratch cards), when any are active
  scratchFinish?: ScratchView; // second card, unlocked at check-out (certificate received)
}
export interface RunnerCredentials { username: string; password: string }

/** Admin → Reg form: the runner page, certificate design and backup. */
export type MessageTextSize = 's' | 'm' | 'l' | 'xl';
export interface RunnerPageSettings {
  eventName: string; // on the bib picture
  subHeading?: string; // second line on the bib picture (default "RUN FOR SWADESHI")
  bibOn?: boolean; // Admin → Reg form toggle: show the bib number card on /me (default on)
  bibFrom: number; // the certificate is the one designed in Printer → Bib & certificate
  regHeading?: string; // registration form header, before "· Registration" (e.g. Swadeshi, Karyalaya)
  regEyebrow?: string; // full eyebrow line at the top of the registration form (overrides "<regHeading> · Registration")
  regEyebrowSize?: number; // font size (px, 10–36) of that eyebrow line; unset = default eyebrow size
  regTitle?: string; // main heading on the registration form (default "Register for the run")
  regDescription?: string; // legacy single description pill (e.g. 5 Kms)
  regDescriptions?: string[]; // unlimited description pills (e.g. 5 Kms, 10 Kms, 21 Kms) — supersedes regDescription
}
export interface SheetBackupStatus {
  enabled: boolean;
  url: string; // Google Apps Script web app address ('' = not connected)
  backedUp: number;
  waiting: number;
  lastAt?: string;
  lastError?: string;
}

/**
 * A place where volunteers scan passes – e.g. Check-in, Water station, Check-out.
 * The first two built-in ones ('tshirt', 'certificate') keep their extras: the bib number / certificate on the
 * runner's page, the bib / certificate print, and the T-shirt size on the scan screen.
 */
export interface ScanPoint {
  id: string; // 'tshirt' | 'certificate' | 'p-…'
  name: string; // shown to volunteers and on the totals box
  /** Only counts after this point was scanned (e.g. Check-out only after Check-in). */
  after?: string;
}
export const BUILT_IN_POINTS = ['tshirt', 'certificate'] as const;
export const MAX_SCAN_POINTS = 100;
/** Default names of the two built-in points (the names the totals boxes always had). */
export const DEFAULT_POINT_NAMES: Record<string, string> = { tshirt: 'T-shirts issued', certificate: 'Certificates issued' };

/** Admin-chosen names for the two totals boxes (blank = default name). */
/** Word in front of every new barcode, e.g. RUN-7K3QX9MP or EXPO-7K3QX9MP. 1–5 letters/digits. */
export const DEFAULT_BARCODE_PREFIX = 'RUN';
export interface BarcodeWords { prefix: string; suffix: string; default: string }
export const BARCODE_PREFIX_RE = /^[A-Z0-9]{1,5}$/;
/** Optional word after every new barcode, e.g. RUN-7K3QX9MP-CHENNAI25. 0–10 letters/digits ('' = none). */
export const BARCODE_SUFFIX_RE = /^[A-Z0-9]{0,10}$/;

export interface BoxLabels {
  tshirts: string;
  certificates: string;
}
export const DEFAULT_BOX_LABELS: BoxLabels = { tshirts: 'T-shirts issued', certificates: 'Certificates issued' };

export interface ShareConfigInfo {
  permanent: { hostname: string; tokenHint: string } | null; // legacy field kept for API compatibility; always null now
}

/**
 * Public-link status. Cloudflare tunnels were removed: on Vercel the public URL is the deployment
 * domain itself. Locally it is the configured PUBLIC_BASE_URL, else http://localhost:<API_PORT>.
 * `state`/`mode` remain for compatibility with older clients/tests.
 */
export interface ShareStatus {
  state: 'live';
  url: string;
  mode: 'permanent';
  startedAt?: string;
  /** Legacy tunnel-watchdog fields, retained for compatibility; always undefined/0 now. */
  reconnects?: number;
  lastReconnectAt?: string;
  urlChangedAt?: string;
  now?: string; // server time
  config?: ShareConfigInfo;
  available: true;
  source?: 'env' | 'vercel' | 'request' | 'localhost';
}

export interface AccountWarnings {
  adminDefaultPassword: boolean; // admin still uses admin123 → no public link
  volunteersWithDefaultPassword: string[];
}

export interface User {
  id: string;
  username: string;
  passwordHash: string;
  role: Role;
  disabled?: boolean; // needed for "disable volunteer"
  lastLoginAt?: string; // last successful sign-in (Volunteers tab: who is present)
  sessionVersion?: number; // bumped on logout/password change: invalidates all outstanding staff tokens for this user
}

export interface DuplicateLog {
  id?: string; // always set (older entries get one when RunPass starts)
  email: string;
  phone: string;
  attemptedAt: string;
  name?: string;
}

/** Advertisement shown on user-facing pages (registration form + runner account). */
export interface Advertisement {
  id: string; // random id
  imageUrl: string; // base64 data URL locally, or a hosted Blob URL on Vercel deployments
  linkUrl: string; // URL opened when the ad is clicked
  duration: number; // seconds to display this poster (1, 5, 10, 30, 60 …)
  active: boolean; // shown or hidden
  createdAt: string; // ISO
}

/** A successful entry (T-shirt) or exit (certificate) scan. Append-only: never edited or removed. */
export interface ScanTransaction {
  id: string;
  type: 'ENTRY' | 'EXIT' | 'SCAN'; // SCAN = one of the scan points the admin added
  point?: string; // SCAN: which scan point
  participantId: string;
  barcode: string;
  at: string;
  by: string;
}

export interface RegistrationInput {
  name: string;
  phone: string;
  dob: string; // YYYY-MM-DD
  tshirtSize: string;
  gender: string;
  emergencyName: string;
  emergencyPhone: string;
  answers?: Record<string, string>; // custom questions (Admin → Reg form → Questions), keyed by question id
  /** Extra people on the same submission. Each becomes a separate runner account with their
   *  own QR, username, password and /me page; they may carry their own contact phone
   *  (unset = inherit the primary's). */
  companions?: Array<{
    name: string;
    dob: string;
    phone?: string; // the extra person's own contact number (optional; defaults to the primary's)
    tshirtSize: string;
    gender: string;
    answers?: Record<string, string>;
  }>;
}

/** One question on the registration form (Admin → Reg form → Questions). Core questions bind to the fixed fields above. */
export type FormQuestionType = 'text' | 'tel' | 'date' | 'number' | 'choice';
export interface RegQuestion {
  id: string; // core: the field key; custom: q-…
  key?: string; // core field key (name/phone/dob/tshirtSize/gender/emergencyName/emergencyPhone)
  label: string;
  type: FormQuestionType;
  options?: string[]; // choice only
  limits?: Record<string, number>; // choice only: option → total seats (''/unset = unlimited). Registrations count against it live.
  required: boolean;
  included: boolean;
  core?: boolean;
  locked?: boolean; // essential core (name/phone/dob): always included + required, for login/forgot-password
}

/** Live seat counts for one choice question: total set by the admin, how many registered, how many remain. */
export interface ChoiceQuota {
  questionId: string;
  label: string;
  options: Array<{ option: string; limit: number | null; taken: number; remaining: number | null }>;
}
export const DEFAULT_FORM_QUESTIONS: RegQuestion[] = [
  { id: 'name', key: 'name', label: 'Full name', type: 'text', required: true, included: true, core: true, locked: true },
  { id: 'phone', key: 'phone', label: 'Phone number', type: 'tel', required: true, included: true, core: true, locked: true },
  { id: 'dob', key: 'dob', label: 'Date of birth', type: 'date', required: true, included: true, core: true, locked: true },
  { id: 'tshirtSize', key: 'tshirtSize', label: 'T-shirt size', type: 'choice', options: [...FORM_TSHIRT_SIZES], required: true, included: true, core: true },
  { id: 'gender', key: 'gender', label: 'Gender', type: 'choice', options: [...GENDER], required: true, included: true, core: true },
  // Emergency contact is off by default (matches the Swadeshi form); re-include it in Admin → Reg form → Questions if needed.
  { id: 'emergencyName', key: 'emergencyName', label: 'Emergency contact name', type: 'text', required: false, included: false, core: true },
  { id: 'emergencyPhone', key: 'emergencyPhone', label: 'Emergency contact phone', type: 'tel', required: false, included: false, core: true },
  // Blood Group ships as a dynamic default question (not hard-coded into the form markup):
  // admins can show/hide it, make it required/optional, edit its options or reorder it
  // in Admin → Reg form → Questions.
  { id: 'q-bloodgroup', label: 'Blood Group', type: 'choice', options: ['A+', 'A−', 'B+', 'B−', 'AB+', 'AB−', 'O+', 'O−'], required: true, included: true },
];

export type RegisterResult =
  | {
      ok: true; barcode: string; username: string; password: string; message?: string /* rendered Admin → Messages registration text */; messageVariants?: { en?: string; ta?: string; hi?: string } /* the same text in every language, for the success screen */;
      /** Extra people registered with this one — each with their OWN login + QR (shown beside the primary's). */
      companions?: Array<{ name: string; barcode: string; username: string; password: string }>;
    }
  | { ok: false; reason: 'duplicate'; message: 'Already registered' };

export interface PublicPass {
  barcode: string;
  name: string;
}

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
  sessionVersion?: number; // token version at issue time (revocation check server-side)
}

/** An account in the Volunteers or Admin Reg tab. */
export interface VolunteerUser {
  id: string;
  username: string;
  disabled: boolean;
  isYou?: boolean; // the admin currently signed in
}
export type AccountUser = VolunteerUser;
/** A vendor account (Admin → Vendors), same shape as a volunteer account. */
export type VendorUser = VolunteerUser;

/** Volunteers tab, bottom: who turned up and how many check-ins / check-outs each one made. */
export interface VolunteerActivityRow {
  username: string;
  account: 'volunteer' | 'admin' | 'removed';
  disabled: boolean;
  present: boolean; // signed in or made a scan
  lastLoginAt?: string;
  checkins: number;
  checkouts: number;
  others?: number; // scans at the scan points the admin added
  lastScanAt?: string;
}
export interface VolunteerActivity {
  rows: VolunteerActivityRow[];
  present: number; // volunteer accounts present
  total: number; // volunteer accounts
  checkins: number;
  checkouts: number;
  others: number;
  clearedAt?: string; // Clear pressed: only sign-ins and scans after this count (the scan log itself is kept)
}

/** Only the fields the flash message needs. */
export type ScanResult =
  | { color: 'green'; kind: 'tshirt'; time: string; name: string; tshirtSize: TshirtSize | '' }
  | { color: 'green'; kind: 'certificate'; time: string; name?: string }
  | { color: 'green'; kind: 'point'; point: string; time: string; name: string }
  | { color: 'amber'; kind: 'tshirt' | 'certificate' | 'point'; time: string; name?: string }
  | { color: 'red'; reason: 'invalid' | 'entry-not-made' | 'blocked' | 'removed'; name?: string }
  | { color: 'red'; reason: 'needs'; needs: string; name?: string }; // needs = name of the point that must be scanned first

/** One line of a batch scan response (industrial bulk mode: up to 100000 codes per request). */
export interface BatchScanItem { barcode: string; result: ScanResult }
