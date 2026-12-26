import type { DataService, Unsubscribe } from './DataService.ts';
import type {
  Advertisement, BatchScanItem, DuplicateLog, MessageTextSize, Participant, ProductOrder, PublicPass, RegisterResult, RegistrationInput, Role, ScanResult, ScratchCard, ScratchView, SessionUser, VolunteerUser, ShareStatus, AccountWarnings, BoxLabels, VendorOrderView,
  RunnerCredentials, RunnerPageSettings, RunnerView, SheetBackupStatus,
} from '../../shared/types.ts';
import type { BarcodeWords, RegQuestion, ScanPoint, VolunteerActivity } from '../../shared/types.ts';
import type { PaperLayout, PrintOverview, PrintSettings, PrintTemplate, TemplateImage } from '../../shared/print.ts';
import type { CertificateDesign, CertValues } from '../../shared/certificate.ts';
import type { MessageTemplates } from '../../shared/messages.ts';
import type { EventInfo, PrinterInput, PreviewBox, RunnerPageAdmin } from './DataService.ts';
import { storedLanguage } from '../i18nRuntime.ts';

export class ApiError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

async function api<T>(path: string, init: RequestInit = {}, okStatuses: number[] = []): Promise<T> {
  // Self-healing: a dropped connection or a server restarting (502/503/504) is retried by itself.
  // Only for reads and saves that are safe to repeat (GET / PUT / DELETE) – never a POST, which could act twice.
  const safe = !init.method || ['GET', 'PUT', 'DELETE'].includes(init.method.toUpperCase());
  let res: Response | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(path, {
        credentials: 'include',
        ...init,
        headers: { 'Content-Type': 'application/json', 'x-runpass-lang': storedLanguage() ?? 'en', ...(init.headers ?? {}) },
      });
      if (!(safe && [502, 503, 504].includes(res.status) && attempt < 4)) break;
    } catch (e) {
      if (!safe || attempt >= 4) throw new ApiError(0, 'No connection. Check your internet and try again.');
    }
    await new Promise((r) => setTimeout(r, [300, 700, 1500, 3000][attempt]));
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok && !okStatuses.includes(res.status)) throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`, body);
  return body as T;
}
const post = <T>(path: string, data?: unknown, ok: number[] = []) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(data ?? {}) }, ok);

/**
 * Conditional GET for the big admin lists: sends the last ETag, so an unchanged list costs a
 * tiny 304 instead of re-downloading (and re-parsing) every participant. `force` (manual
 * Refresh) skips the ETag. The server's ETag keys on its revision/document version, so it can
 * never wrongly say "unchanged" across a change.
 */
const listCache = new Map<string, { etag: string; rows: unknown }>();
async function conditionalGet<T>(path: string, force = false): Promise<T> {
  const hit = force ? undefined : listCache.get(path);
  const headers: Record<string, string> = { 'x-runpass-lang': storedLanguage() ?? 'en' };
  if (hit) headers['if-none-match'] = hit.etag;
  let res: Response | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(path, { credentials: 'include', headers });
      if (![502, 503, 504].includes(res.status) || attempt >= 4) break;
    } catch (e) {
      if (attempt >= 4) throw new ApiError(0, 'No connection. Check your internet and try again.');
    }
    await new Promise((r) => setTimeout(r, [300, 700, 1500, 3000][attempt]));
  }
  if (res!.status === 304 && hit) return hit.rows as T; // unchanged: same array, no re-render churn
  if (!res!.ok) {
    const body = await res!.json().catch(() => ({} as Record<string, unknown>));
    throw new ApiError(res!.status, (body.error as string) ?? `Request failed (${res!.status})`, body);
  }
  const rows = (await res!.json()) as T;
  const etag = res!.headers.get('etag');
  if (etag) listCache.set(path, { etag, rows });
  return rows;
}

const POLL_MS = 3000;
function poll<T>(path: string, cb: (rows: T) => void, onError?: (e: Error) => void): Unsubscribe {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async () => {
    try {
      const rows = await api<T>(path);
      if (!stopped) cb(rows);
    } catch (e) {
      if (!stopped) onError?.(e as Error);
    }
    if (!stopped) timer = setTimeout(tick, POLL_MS);
  };
  tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

// ---- live updates ---------------------------------------------------------------
// Local mode: SSE /api/events pushes a revision bump on every write.
// Hosted (Vercel serverless) mode: SSE cannot hold, so poll /api/revision (ETag'd, cheap)
// and fire only when the revision actually changes. Both degrade to each other.
const LIVE_EVENT_MS = 1500;
const liveListeners = new Set<(rev: number) => void>();
let liveStarted = false;
let liveRev = -1;
let liveAbort: AbortController | null = null;

function notifyLive(rev: number) {
  if (rev === liveRev) return;
  liveRev = rev;
  for (const fn of [...liveListeners]) { try { fn(rev); } catch { /* one bad listener must not break others */ } }
}

async function pollRevision(signal?: AbortSignal): Promise<number> {
  const r = await fetch('/api/revision', { credentials: 'include', signal, headers: liveRev >= 0 ? { 'if-none-match': `"rev-${liveRev}"` } : {} });
  if (r.status === 304) return liveRev;
  if (!r.ok) throw new Error(`revision ${r.status}`);
  const body = (await r.json().catch(() => ({}))) as { rev?: number };
  return typeof body.rev === 'number' ? body.rev : liveRev;
}

/** Hosted (Vercel) pages must never open SSE: serverless functions cannot hold a stream,
 *  so EventSource only produced failed/forbidden request noise and reconnect loops. */
export function hostedPage(): boolean {
  return typeof window !== 'undefined' && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(window.location.hostname);
}

/**
 * A live line (SSE) from the server – on this computer only, hosted pages never open one. It is held only while the
 * tab is on screen: a browser allows six connections to one address, so a handful of tabs left open would use them
 * all up and the next page would never load. Back on screen it is opened again.
 */
function liveLine(path: string, event: string, on: (e: MessageEvent) => void): Unsubscribe {
  if (hostedPage() || typeof EventSource === 'undefined') return () => {};
  let es: EventSource | null = null;
  const sync = () => {
    if (document.hidden) { es?.close(); es = null; return; }
    if (es && es.readyState !== EventSource.CLOSED) return;
    es = new EventSource(path, { withCredentials: true }); // the browser reconnects by itself; polling is the safety net
    es.addEventListener(event, on);
  };
  sync();
  document.addEventListener('visibilitychange', sync);
  return () => { document.removeEventListener('visibilitychange', sync); es?.close(); };
}

function startLive() {
  if (liveStarted) return;
  liveStarted = true;
  // The live line first (instant locally; its first message is the current revision, so nothing is missed in between).
  // On Vercel serverless it cannot hold – polling alone does it there.
  const isHosted = hostedPage();
  liveLine('/api/events', 'revision', (e) => {
    const rev = Number(e.data);
    if (Number.isFinite(rev)) notifyLive(rev);
  });
  // Polling safety net (also the primary mechanism on Vercel): cheap ETag checks.
  // Single-flight: never start a second poll while one is in flight (the previous version
  // raced the initial fetch against the loop and aborted requests on slow cold starts).
  let stopped = false;
  liveAbort = new AbortController();
  const steadyMs = isHosted ? 10_000 : LIVE_EVENT_MS; // hosted: gentler on serverless/DB quota (see docs/capacity.md)
  // The phone comes out of the pocket, or is back in reach: check now, not at the end of the long wait.
  let wake = () => {};
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  window.addEventListener('online', () => wake());
  const tick = async () => {
    let delay = steadyMs;
    while (!stopped) {
      try {
        notifyLive(await pollRevision(liveAbort?.signal));
        delay = steadyMs;
      } catch {
        delay = Math.min(delay * 2, 30_000); // back off hard on errors (e.g. DB quota 402) — stop hammering
      }
      // A backgrounded tab (runner saved their QR and pocketed the phone) polls at most every
      // 30 s — with thousands of phones open this is the difference between fitting the free
      // invocation quota and blowing through it on revision polls alone.
      const wait = document.hidden ? Math.max(delay, 30_000) : delay;
      await new Promise<void>((r) => {
        const t = setTimeout(r, wait);
        wake = () => { clearTimeout(t); r(); };
      });
    }
  };
  void tick();
}

/** Subscribe to data-revision bumps. Returns unsubscribe. */
function onRevision(fn: (rev: number) => void): Unsubscribe {
  startLive();
  liveListeners.add(fn);
  return () => { liveListeners.delete(fn); };
}

export class MockDataService implements DataService {
  register(input: RegistrationInput) {
    return post<RegisterResult>('/api/register', input, [409]);
  }
  // ---- Runners (registration form → login → personal page) ----
  getEvent() {
    return api<EventInfo>('/api/event');
  }
  runnerLogin(username: string, password: string) {
    return post<{ ok: true }>('/api/runner/login', { username, password });
  }
  async runnerLogout() {
    await post('/api/runner/logout');
  }
  runnerForgot(phone: string, dob: string) {
    return post<RunnerCredentials>('/api/runner/forgot', { phone, dob });
  }
  async runnerMe() {
    try {
      return await api<RunnerView>('/api/runner/me');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }
  }
  async markNotificationsRead() {
    await post('/api/runner/notifications/read');
  }
  async scratchCard(slot: 'first' | 'finish' = 'first') {
    const r = await post<{ ok: boolean; scratch: ScratchView }>('/api/runner/scratch', { slot });
    return r.scratch;
  }
  async savePushSubscription(subscription: PushSubscriptionJSON) {
    await post('/api/runner/push', { subscription });
  }
  subscribeRunner(onChange: () => void): Unsubscribe {
    // Hosted: no live line at all (serverless can't stream — it only errored/reconnected);
    // the revision poll below drives check-in/check-out/certificate updates just as fast.
    const offLine = liveLine('/api/runner/stream', 'update', onChange);
    const offRev = onRevision(() => onChange()); // hosted fallback (revision feed)
    const slow = setInterval(onChange, 60_000); // in case every live line drops unnoticed
    return () => { offLine(); offRev(); clearInterval(slow); };
  }
  subscribeEventConfig(onChange: () => void): Unsubscribe {
    return onRevision(() => onChange());
  }
  subscribePublicChanges(onChange: () => void): Unsubscribe {
    return onRevision(() => onChange());
  }
  subscribeVendorOrders(cb: (orders: VendorOrderView[]) => void, onError?: (e: Error) => void): Unsubscribe {
    let stopped = false;
    const load = () => this.getVendorOrders().then((r) => { if (!stopped) cb(r.orders); }, (e) => { if (!stopped) onError?.(e as Error); });
    load();
    const off = onRevision(() => load());
    return () => { stopped = true; off(); };
  }
  getRunnerPage() {
    return api<RunnerPageAdmin>('/api/admin/runner-page');
  }
  saveRunnerPage(patch: Partial<RunnerPageSettings>) {
    return api<RunnerPageAdmin>('/api/admin/runner-page', { method: 'PUT', body: JSON.stringify(patch) });
  }
  saveSheetBackup(patch: { enabled?: boolean; url?: string }) {
    return api<SheetBackupStatus>('/api/admin/sheet-backup', { method: 'PUT', body: JSON.stringify(patch) });
  }
  runSheetBackup() {
    return post<SheetBackupStatus>('/api/admin/sheet-backup/run');
  }
  resetRunnerLogin(participantId: string) {
    return post<RunnerCredentials>(`/api/admin/participants/${participantId}/login`);
  }
  adminScan(participantId: string, point: string) {
    return post<ScanResult>(`/api/admin/participants/${participantId}/scan/${encodeURIComponent(point)}`);
  }
  async getPass(barcode: string) {
    try {
      return await api<PublicPass>(`/api/pass/${encodeURIComponent(barcode)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }
  login(username: string, password: string, portal: Role) {
    return post<SessionUser>('/api/auth/login', { username, password, portal });
  }
  async logout(portal?: Role) {
    await post('/api/auth/logout', portal ? { portal } : {});
  }
  async changePassword(current: string, next: string) {
    await post('/api/auth/password', { current, next });
  }
  me(portal?: Role) {
    return api<SessionUser | null>(`/api/auth/me${portal ? `?portal=${portal}` : ''}`);
  }
  issueTshirt(barcode: string) {
    return post<ScanResult>('/api/scan/tshirt', { barcode });
  }
  scanAt(point: string, barcode: string) {
    return post<ScanResult>(`/api/scan/${encodeURIComponent(point)}`, { barcode });
  }
  async scanBatch(point: string, barcodes: string[], unanswered?: Record<string, number>) {
    const r = await post<{ results: BatchScanItem[] }>('/api/scan/batch', { point, barcodes, unanswered });
    return r.results;
  }
  getScanPoints() {
    return api<ScanPoint[]>('/api/scan-points');
  }
  saveScanPoints(points: (Partial<ScanPoint> & { ref?: string })[]) {
    return api<ScanPoint[]>('/api/admin/scan-points', { method: 'PUT', body: JSON.stringify({ points }) });
  }
  issueCertificate(barcode: string) {
    return post<ScanResult>('/api/scan/certificate', { barcode });
  }
  getParticipants(force = false) {
    return conditionalGet<Participant[]>('/api/admin/participants', force);
  }
  getDuplicates(force = false) {
    return conditionalGet<DuplicateLog[]>('/api/admin/duplicates', force);
  }
  subscribeParticipants(cb: (rows: Participant[]) => void, onError?: (e: Error) => void) {
    return poll('/api/admin/participants', cb, onError);
  }
  subscribeDuplicates(cb: (rows: DuplicateLog[]) => void, onError?: (e: Error) => void) {
    return poll('/api/admin/duplicates', cb, onError);
  }
  listVolunteers() {
    return api<VolunteerUser[]>('/api/admin/volunteers');
  }
  getVolunteerActivity() {
    return api<VolunteerActivity>('/api/admin/volunteer-activity');
  }
  clearVolunteerActivity(undo = false) {
    return post<VolunteerActivity>('/api/admin/volunteer-activity/clear', { undo });
  }
  createVolunteer(username: string, password: string) {
    return post<VolunteerUser>('/api/admin/volunteers', { username, password });
  }
  async setVolunteerDisabled(id: string, disabled: boolean) {
    await api(`/api/admin/volunteers/${id}`, { method: 'PATCH', body: JSON.stringify({ disabled }) });
  }
  async removeVolunteer(id: string) {
    await api(`/api/admin/volunteers/${id}`, { method: 'DELETE' });
  }
  listVendors() {
    return api<VolunteerUser[]>('/api/admin/vendors');
  }
  createVendor(username: string, password: string) {
    return post<VolunteerUser>('/api/admin/vendors', { username, password });
  }
  async setVendorDisabled(id: string, disabled: boolean) {
    await api(`/api/admin/vendors/${id}`, { method: 'PATCH', body: JSON.stringify({ disabled }) });
  }
  async removeVendor(id: string) {
    await api(`/api/admin/vendors/${id}`, { method: 'DELETE' });
  }
  getVendorOrders() {
    return api<{ orders: VendorOrderView[] }>('/api/vendor/orders');
  }
  async setOrderDone(id: string, done: boolean) {
    return (await api<{ order: VendorOrderView }>(`/api/vendor/orders/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ done }) })).order;
  }
  async setStaffPassword(kind: 'volunteers' | 'vendors' | 'admins', id: string, password: string) {
    await api(`/api/admin/${kind}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ password }) });
  }
  placeOrder(input: { cardId: string; product: number }) {
    return post<{ ok: true; order: ProductOrder; already?: boolean }>('/api/runner/order', input);
  }
  listAdmins() {
    return api<VolunteerUser[]>('/api/admin/admins');
  }
  createAdmin(username: string, password: string) {
    return post<VolunteerUser>('/api/admin/admins', { username, password });
  }
  async setAdminDisabled(id: string, disabled: boolean) {
    await api(`/api/admin/admins/${id}`, { method: 'PATCH', body: JSON.stringify({ disabled }) });
  }
  async removeAdmin(id: string) {
    await api(`/api/admin/admins/${id}`, { method: 'DELETE' });
  }
  getBoxLabels() {
    return api<BoxLabels>('/api/admin/labels');
  }
  setBoxLabels(labels: Partial<BoxLabels>) {
    return api<BoxLabels>('/api/admin/labels', { method: 'PUT', body: JSON.stringify(labels) });
  }
  getShare() {
    return api<ShareStatus & { warnings: AccountWarnings }>('/api/admin/share');
  }
  startShare() {
    return post<ShareStatus & { warnings: AccountWarnings }>('/api/admin/share/start');
  }
  stopShare() {
    return post<ShareStatus & { warnings: AccountWarnings }>('/api/admin/share/stop');
  }
  extendShare() {
    return post<ShareStatus & { warnings: AccountWarnings }>('/api/admin/share/extend', {});
  }
  saveShareConfig(c: { permanent?: { token?: string; hostname: string } | null }) {
    return api<ShareStatus & { warnings: AccountWarnings }>('/api/admin/share/config', { method: 'PUT', body: JSON.stringify(c) });
  }
  getAds() {
    return api<Advertisement[]>('/api/admin/ads/all');
  }
  getPublicAds() {
    return api<Advertisement[]>('/api/ads');
  }
  saveAd(ad: Partial<Advertisement> & { id?: string }) {
    if (ad.id) {
      return api<Advertisement>(`/api/admin/ads/${ad.id}`, { method: 'PATCH', body: JSON.stringify(ad) });
    }
    return post<Advertisement>('/api/admin/ads', ad);
  }
  removeAd(id: string) {
    return api<{ ok: boolean }>(`/api/admin/ads/${id}`, { method: 'DELETE' }).then(() => undefined);
  }
  getScratchAdmin() {
    return api<{ cards: ScratchCard[] }>('/api/admin/scratch');
  }
  saveScratchAdmin(cards: ScratchCard[]) {
    return api<{ cards: ScratchCard[] }>('/api/admin/scratch', { method: 'PUT', body: JSON.stringify({ cards }) });
  }
  getFormQuestions() {
    return api<{ questions: RegQuestion[] }>('/api/admin/reg-form/questions');
  }
  saveFormQuestions(questions: RegQuestion[]) {
    return api<{ questions: RegQuestion[] }>('/api/admin/reg-form/questions', { method: 'PUT', body: JSON.stringify({ questions }) });
  }
  getMessages() {
    return api<{ templates: MessageTemplates; defaults: MessageTemplates; textSize: MessageTextSize }>('/api/admin/messages');
  }
  saveMessages(templates: MessageTemplates, textSize?: MessageTextSize) {
    return api<{ templates: MessageTemplates; defaults: MessageTemplates; textSize: MessageTextSize }>('/api/admin/messages', { method: 'PUT', body: JSON.stringify(textSize ? { ...templates, textSize } : templates) });
  }
  getCensusCategories() {
    return api<{ categories: string[] }>('/api/admin/census-categories');
  }
  setCensusCategories(categories: string[]) {
    return api<{ categories: string[] }>('/api/admin/census-categories', { method: 'PUT', body: JSON.stringify({ categories }) });
  }
  getBarcodePrefix() {
    return api<BarcodeWords>('/api/admin/barcode-prefix');
  }
  setBarcodePrefix(prefix: string, suffix?: string) {
    return api<BarcodeWords>('/api/admin/barcode-prefix', { method: 'PUT', body: JSON.stringify({ prefix, suffix }) });
  }
  blockParticipants(ids: string[], blocked: boolean) {
    return post<{ updated: number }>('/api/admin/participants/block', { ids, blocked });
  }
  removeDuplicates(ids: string[]) {
    return post<{ removed: number }>('/api/admin/duplicates/remove', { ids });
  }
  removeParticipants(ids: string[]) {
    return post<{ removed: number }>('/api/admin/participants/remove', { ids });
  }
  getPrint() {
    return api<PrintOverview>('/api/admin/print');
  }
  savePrintSettings(patch: Partial<Omit<PrintSettings, 'layout' | 'numbering' | 'exitLayout'>> & { layout?: Partial<PaperLayout>; exitLayout?: Partial<PaperLayout> | null; numbering?: Partial<PrintSettings['numbering']> }) {
    return api<PrintOverview>('/api/admin/print/settings', { method: 'PUT', body: JSON.stringify(patch) });
  }
  addPrinter(p: PrinterInput) {
    return post<PrintOverview>('/api/admin/print/printers', p);
  }
  updatePrinter(id: string, p: Partial<PrinterInput>) {
    return api<PrintOverview>(`/api/admin/print/printers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(p) });
  }
  printerAction(id: string, action: 'disconnect' | 'reconnect') {
    return post<PrintOverview>(`/api/admin/print/printers/${encodeURIComponent(id)}/${action}`);
  }
  removePrinter(id: string) {
    return api<PrintOverview>(`/api/admin/print/printers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  testPrint(template: 'entry' | 'exit' | 'calibration', printerId?: string) {
    return post<PrintOverview>('/api/admin/print/test', { template, printerId });
  }
  releasePrintJobs(ids?: string[]) {
    return post<PrintOverview & { released: number }>('/api/admin/print/jobs/release', ids ? { ids } : {});
  }
  printJobAction(id: string, action: 'retry' | 'reprint' | 'cancel' | 'print') {
    return post<PrintOverview>(`/api/admin/print/jobs/${encodeURIComponent(id)}/${action}`);
  }
  renumber() {
    return post<PrintOverview>('/api/admin/print/numbering/renumber');
  }
  removePrintJobs(ids: string[]) {
    return post<PrintOverview & { removed: number; kept: number }>('/api/admin/print/jobs/remove', { ids });
  }
  retryFailedPrints() {
    return post<PrintOverview>('/api/admin/print/retry-failed');
  }
  getAgentKey() {
    return api<{ key: string }>('/api/admin/print/agent-key');
  }
  regenerateAgentKey() {
    return post<{ key: string }>('/api/admin/print/agent-key');
  }
  printPreviewUrl(template: 'entry' | 'exit' | 'calibration', layout: PaperLayout, withRegistrationId: boolean, tpl?: PrintTemplate) {
    const t = tpl ? `&shift=1&tpl=${encodeURIComponent(JSON.stringify({ ...tpl, image: undefined, exitImage: undefined, certificate: undefined }))}` : '';
    return `/api/admin/print/preview?template=${template}&reg=${withRegistrationId ? 1 : 0}&layout=${encodeURIComponent(JSON.stringify(layout))}${t}`;
  }
  printPreviewBoxes(template: 'entry' | 'exit', layout: PaperLayout, withRegistrationId: boolean, tpl: PrintTemplate) {
    return api<{ boxes: PreviewBox[] }>(this.printPreviewUrl(template, layout, withRegistrationId, tpl) + '&boxes=1');
  }
  saveTemplate(t: Partial<PrintTemplate>) {
    return api<PrintOverview>('/api/admin/print/template', { method: 'PUT', body: JSON.stringify({ ...t, image: undefined, exitImage: undefined }) });
  }
  async uploadTemplateImage(file: File, forExit = false) {
    const res = await fetch(`/api/admin/print/template/image${forExit ? '?for=exit' : ''}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) },
      body: file,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, body?.error ?? (res.status === 413 ? 'Image is too big – up to 30 MB' : `Upload failed (${res.status})`), body);
    return body as PrintOverview;
  }
  removeTemplateImage(forExit = false) {
    return api<PrintOverview>(`/api/admin/print/template/image${forExit ? '?for=exit' : ''}`, { method: 'DELETE' });
  }
  templateImageUrl(file: string, forExit = false) {
    return `/api/admin/print/template/image?${forExit ? 'for=exit&' : ''}v=${encodeURIComponent(file)}`;
  }
  quickSetup(opts: { bibPaper?: string; certificatePaper?: string }) {
    return post<PrintOverview>('/api/admin/print/quick-setup', opts);
  }

  // ---- Certificate ----
  getCertificate() {
    return api<{ design: CertificateDesign | null; earlier: CertificateDesign | null; values: CertValues }>('/api/admin/certificate');
  }
  saveCertificate(design: CertificateDesign) {
    return api<{ design: CertificateDesign }>('/api/admin/certificate', { method: 'PUT', body: JSON.stringify({ design }) });
  }
  async uploadCertificatePicture(file: Blob, name: string) {
    const res = await fetch('/api/admin/certificate/picture', { method: 'POST', credentials: 'include', headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(name) }, body: file });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, body?.error ?? (res.status === 413 ? 'This picture is too big' : `Upload failed (${res.status})`), body);
    return body.image as TemplateImage;
  }
  certificatePictureUrl(i: TemplateImage) {
    return `/api/admin/certificate/picture?file=${encodeURIComponent(i.file)}${i.url ? `&url=${encodeURIComponent(i.url)}` : ''}`;
  }
  async certificateFont(file: string) {
    const res = await fetch(`/api/admin/certificate/font?file=${encodeURIComponent(file)}`, { credentials: 'include' });
    if (!res.ok) throw new ApiError(res.status, 'The letters for the certificate could not be loaded');
    return new Uint8Array(await res.arrayBuffer());
  }
  async certificateSample(design: CertificateDesign, as: 'pdf' | 'png', name: string) {
    const res = await fetch('/api/admin/certificate/sample', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design, as, name }) });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null))?.error ?? 'The sample could not be made');
    return res.blob();
  }

}
