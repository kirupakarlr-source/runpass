import type {
  Advertisement, BatchScanItem, DuplicateLog, MessageTextSize, Participant, ProductOrder, PublicPass, RegisterResult, RegistrationInput, Role, ScanResult, SessionUser, VolunteerUser, VolunteerActivity, ShareStatus, AccountWarnings, BoxLabels, VendorOrderView,
  RunnerCredentials, RunnerPageSettings, RunnerView, ScratchCard, ScratchView, SheetBackupStatus,
} from '../../shared/types.ts';
import type { BarcodeWords, RegQuestion, ScanPoint } from '../../shared/types.ts';
import type { PaperLayout, PrintOverview, PrintSettings, PrintTemplate, PrinterConfig, TemplateImage } from '../../shared/print.ts';
import type { CertificateDesign, CertValues } from '../../shared/certificate.ts';
import type { MessageTemplates } from '../../shared/messages.ts';
export type PrinterInput = Pick<PrinterConfig, 'transport' | 'address' | 'name' | 'role'>;

/** What the public pages need to know about the run. */
export type EventInfo = {
  eventName: string; heading?: string; description?: string; descriptions?: string[]; form?: RegQuestion[]; messageTextSize?: MessageTextSize;
  regEyebrow?: string; regEyebrowSize?: number;
  eventDate?: string; eventTime?: string; venue?: string; mapUrl?: string; // when and where – only what the admin filled in
  startsAt?: string; // the same date and time as a moment (ISO)
};

export type Unsubscribe = () => void;

/**
 * The ONLY way the UI touches data. Two implementations:
 *  - MockDataService     → local Express API (now)
 *  - FirebaseDataService → Firestore + Firebase Auth (later)
 * Business rules live server-side (Express now; Firestore transaction + rules later).
 */
export interface DataService {
  // Public (no login)
  register(input: RegistrationInput): Promise<RegisterResult>;
  getPass(barcode: string): Promise<PublicPass | null>;
  getEvent(): Promise<EventInfo>;
  /** Admin → Reg form → Questions: the registration form's questions. */
  getFormQuestions(): Promise<{ questions: RegQuestion[] }>;
  saveFormQuestions(questions: RegQuestion[]): Promise<{ questions: RegQuestion[] }>;

  // Runners – their own login (username or phone number + the password given after the registration form)
  runnerLogin(username: string, password: string): Promise<{ ok: true }>;
  runnerLogout(): Promise<void>;
  /** Forgot password: phone + date of birth → username and a new password. */
  runnerForgot(phone: string, dob: string): Promise<RunnerCredentials>;
  /** The signed-in runner's page (null = not signed in). */
  runnerMe(): Promise<RunnerView | null>;
  /** Live public config (heading, descriptions, event name, form questions, message size): fires when Admin changes them. */
  subscribeEventConfig(onChange: () => void): Unsubscribe;
  /** Live public content (ads, scan points, runner-page settings): fires on any data revision. */
  subscribePublicChanges(onChange: () => void): Unsubscribe;
  /** Vendor orders, live (SSE locally, short polling on serverless). */
  subscribeVendorOrders(cb: (orders: VendorOrderView[]) => void, onError?: (e: Error) => void): Unsubscribe;
  markNotificationsRead(): Promise<void>;
  /** Scratch this runner's card in a slot (first login / at certificate): permanently reveal it. */
  scratchCard(slot?: 'first' | 'finish'): Promise<ScratchView>;
  savePushSubscription(subscription: PushSubscriptionJSON): Promise<void>;
  /** Calls back when this runner is checked in / out (live), so the page reloads its data. */
  subscribeRunner(onChange: () => void): Unsubscribe;

  // Auth — sessions are per-portal cookies, so one browser can hold admin + volunteer +
  // vendor sign-ins at once; me/logout take the portal they mean.
  login(username: string, password: string, portal: Role): Promise<SessionUser>;
  logout(portal?: Role): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  me(portal?: Role): Promise<SessionUser | null>;

  // Volunteer – server enforces every rule, atomically
  issueTshirt(barcode: string): Promise<ScanResult>;
  issueCertificate(barcode: string): Promise<ScanResult>;
  /** A scan at any scan point (the two built-in ones are 'tshirt' and 'certificate'). */
  scanAt(point: string, barcode: string): Promise<ScanResult>;
  /** Industrial bulk scan: many codes in one request (server scans them in order, up to 100000). */
  /** `unanswered`: codes sent before without getting an answer → ms since then (the server then repeats that answer). */
  scanBatch(point: string, barcodes: string[], unanswered?: Record<string, number>): Promise<BatchScanItem[]>;
  getScanPoints(): Promise<ScanPoint[]>;
  saveScanPoints(points: (Partial<ScanPoint> & { ref?: string })[]): Promise<ScanPoint[]>;

  // Admin – Registrations list: conditional (ETag) fetch; auto-refreshed every 5 s and on changes.
  // `force` bypasses the cached ETag (the manual Refresh buttons).
  getParticipants(force?: boolean): Promise<Participant[]>;
  getDuplicates(force?: boolean): Promise<DuplicateLog[]>;
  subscribeParticipants(cb: (rows: Participant[]) => void, onError?: (e: Error) => void): Unsubscribe;
  subscribeDuplicates(cb: (rows: DuplicateLog[]) => void, onError?: (e: Error) => void): Unsubscribe;
  /** Block (true) or unblock (false) participants. */
  blockParticipants(ids: string[], blocked: boolean): Promise<{ updated: number }>;
  /** Remove entries from the Duplicates list (the registrations stay). */
  removeDuplicates(ids: string[]): Promise<{ removed: number }>;
  /** Remove participants for good. */
  removeParticipants(ids: string[]): Promise<{ removed: number }>;
  listVolunteers(): Promise<VolunteerUser[]>;
  /** Volunteers tab, bottom: who is present and the check-ins / check-outs each one made. */
  getVolunteerActivity(): Promise<VolunteerActivity>;
  /** Clear: count from now on (undo = count everything again). The scan log is kept. */
  clearVolunteerActivity(undo?: boolean): Promise<VolunteerActivity>;
  createVolunteer(username: string, password: string): Promise<VolunteerUser>;
  removeVolunteer(id: string): Promise<void>;
  // Vendor accounts (same shape as volunteers) – sellers linked to scratch-card products
  listVendors(): Promise<VolunteerUser[]>;
  createVendor(username: string, password: string): Promise<VolunteerUser>;
  setVendorDisabled(id: string, disabled: boolean): Promise<void>;
  removeVendor(id: string): Promise<void>;
  /** The signed-in vendor's Cash on Delivery orders, oldest first. */
  getVendorOrders(): Promise<{ orders: VendorOrderView[] }>;
  /** Runner placing a Cash on Delivery order for one product on their scratch card. */
  placeOrder(input: { cardId: string; product: number }): Promise<{ ok: true; order: ProductOrder; already?: boolean }>;
  /** The vendor marks one of their orders as delivered (or puts it back on the to-do list). */
  setOrderDone(id: string, done: boolean): Promise<VendorOrderView>;
  /** A new password for a volunteer / vendor / other admin (they forgot theirs). Signs them out everywhere. */
  setStaffPassword(kind: 'volunteers' | 'vendors' | 'admins', id: string, password: string): Promise<void>;
  // Admin Reg tab – admin accounts (same shape as volunteers)
  listAdmins(): Promise<VolunteerUser[]>;
  createAdmin(username: string, password: string): Promise<VolunteerUser>;
  setAdminDisabled(id: string, disabled: boolean): Promise<void>;
  removeAdmin(id: string): Promise<void>;
  setVolunteerDisabled(id: string, disabled: boolean): Promise<void>;


  /** Names of the T-shirts / Certificates boxes (renamed in place in Admin). */
  getBoxLabels(): Promise<BoxLabels>;
  setBoxLabels(labels: Partial<BoxLabels>): Promise<BoxLabels>;


  // Admin – Reg form tab: runner page, certificate, bib numbers, Google Sheet backup
  getRunnerPage(): Promise<RunnerPageAdmin>;
  saveRunnerPage(patch: Partial<RunnerPageSettings>): Promise<RunnerPageAdmin>;
  saveSheetBackup(patch: { enabled?: boolean; url?: string }): Promise<SheetBackupStatus>;
  runSheetBackup(): Promise<SheetBackupStatus>;
  /** Help desk: a new password for a runner (also gives older registrations a login). */
  resetRunnerLogin(participantId: string): Promise<RunnerCredentials>;
  /** Check in / out by hand from Registrations – same as a volunteer's scan. */
  adminScan(participantId: string, point: string): Promise<ScanResult>;

  // Admin – word in front of new barcodes (RUN, EXPO, MEET …)
  getBarcodePrefix(): Promise<BarcodeWords>;
  getCensusCategories(): Promise<{ categories: string[] }>;
  setCensusCategories(categories: string[]): Promise<{ categories: string[] }>;
  /** Either or both; suffix '' = no suffix. */
  setBarcodePrefix(prefix: string, suffix?: string): Promise<BarcodeWords>;


  // Admin – Printer (automatic entry / exit labels via the local print agent)
  getPrint(): Promise<PrintOverview>;
  savePrintSettings(patch: Partial<Omit<PrintSettings, 'layout' | 'numbering' | 'exitLayout'>> & { layout?: Partial<PaperLayout>; exitLayout?: Partial<PaperLayout> | null; numbering?: Partial<PrintSettings['numbering']> }): Promise<PrintOverview>;
  addPrinter(p: PrinterInput): Promise<PrintOverview>;
  updatePrinter(id: string, p: Partial<PrinterInput>): Promise<PrintOverview>;
  printerAction(id: string, action: 'disconnect' | 'reconnect'): Promise<PrintOverview>;
  removePrinter(id: string): Promise<PrintOverview>;
  /** Test / calibration print – on one printer (default: the first connected one). */
  testPrint(template: 'entry' | 'exit' | 'calibration', printerId?: string): Promise<PrintOverview>;
  printJobAction(id: string, action: 'retry' | 'reprint' | 'cancel' | 'print'): Promise<PrintOverview>;
  /** Ask before printing: send held labels to the printer – the given ones, or all of them. */
  releasePrintJobs(ids?: string[]): Promise<PrintOverview & { released: number }>;
  retryFailedPrints(): Promise<PrintOverview>;
  /** Remove jobs from the print queue (jobs printing right now are kept). */
  removePrintJobs(ids: string[]): Promise<PrintOverview & { removed: number; kept: number }>;
  /** Print numbers: start again from "from", in registration order. */
  renumber(): Promise<PrintOverview>;
  getAgentKey(): Promise<{ key: string }>;
  regenerateAgentKey(): Promise<{ key: string }>;
  /** URL of a PNG preview (exactly what prints) for a layout – and a label template – saved or not. */
  printPreviewUrl(template: 'entry' | 'exit' | 'calibration', layout: PaperLayout, withRegistrationId: boolean, tpl?: PrintTemplate): string;
  /** Where each field sits on that preview (paper mm) – for dragging fields with the mouse / finger. */
  printPreviewBoxes(template: 'entry' | 'exit', layout: PaperLayout, withRegistrationId: boolean, tpl: PrintTemplate): Promise<{ boxes: PreviewBox[] }>;
  // Label template: one background image (PNG / JPEG) + the fields placed on it
  saveTemplate(t: Partial<PrintTemplate>): Promise<PrintOverview>;
  /** forExit: the certificate design (exit label); otherwise the bib design (entry label). */
  uploadTemplateImage(file: File, forExit?: boolean): Promise<PrintOverview>;
  removeTemplateImage(forExit?: boolean): Promise<PrintOverview>;
  templateImageUrl(file: string, forExit?: boolean): string;
  /** One click: bib (number + scannable barcode) at check-in, certificate at check-out. */
  quickSetup(opts: { bibPaper?: string; certificatePaper?: string }): Promise<PrintOverview>;

  // Certificate (Admin → Certificate)
  /** design: saved there · earlier: made before in Printer → Bib & certificate · values: a sample runner's details */
  getCertificate(): Promise<{ design: CertificateDesign | null; earlier: CertificateDesign | null; values: CertValues }>;
  saveCertificate(design: CertificateDesign): Promise<{ design: CertificateDesign }>;
  uploadCertificatePicture(file: Blob, name: string): Promise<TemplateImage>;
  certificatePictureUrl(image: TemplateImage): string;
  certificateFont(file: string): Promise<Uint8Array>;
  /** Exactly what a runner downloads, for a design that need not be saved. */
  certificateSample(design: CertificateDesign, as: 'pdf' | 'png', name: string): Promise<Blob>;

  // Admin – public share link (any network)
  getShare(): Promise<ShareStatus & { warnings: AccountWarnings }>;
  startShare(): Promise<ShareStatus & { warnings: AccountWarnings }>;
  stopShare(): Promise<ShareStatus & { warnings: AccountWarnings }>;
  /** Unlimited sharing: no time to extend. Kept for API compatibility. */
  extendShare(): Promise<ShareStatus & { warnings: AccountWarnings }>;
  /** The permanent tunnel (token + hostname; null removes it). */
  saveShareConfig(c: { permanent?: { token?: string; hostname: string } | null }): Promise<ShareStatus & { warnings: AccountWarnings }>;

  // Admin – advertisements (unlimited posters with link + duration)
  getAds(): Promise<Advertisement[]>;
  /** Public active ads for the runner-facing bars (no admin login). */
  getPublicAds(): Promise<Advertisement[]>;
  saveAd(ad: Partial<Advertisement> & { id?: string }): Promise<Advertisement>;
  removeAd(id: string): Promise<void>;
  // Admin – scratch cards (after Share link): display + phone per card, random per runner
  getScratchAdmin(): Promise<{ cards: ScratchCard[] }>;
  saveScratchAdmin(cards: ScratchCard[]): Promise<{ cards: ScratchCard[] }>;
  // Admin – messages: the texts runners receive (registration / check-in / check-out / duplicate)
  getMessages(): Promise<{ templates: MessageTemplates; defaults: MessageTemplates; textSize: MessageTextSize }>;
  saveMessages(templates: MessageTemplates, textSize?: MessageTextSize): Promise<{ templates: MessageTemplates; defaults: MessageTemplates; textSize: MessageTextSize }>;

}

export type RunnerPageAdmin = { settings: RunnerPageSettings; defaults: Omit<RunnerPageSettings, 'bibFrom'>; backup: SheetBackupStatus; script: string; columns: string[]; /** a certificate design is uploaded in Printer → Bib & certificate (runners get that one) */ uploadedCertificate?: boolean; certificatePaper?: { widthMm: number; heightMm: number; preset: string } };
export type PreviewBox = { id: string; kind: string; x: number; y: number; w: number; h: number; rotate: number };
