import type { DataService } from './DataService.ts';
import type { Advertisement, BatchScanItem, DuplicateLog, MessageTextSize, Participant, ProductOrder, RegistrationInput, RegQuestion, Role, ScratchCard, ScratchView, VolunteerUser, VolunteerActivity, ShareStatus, AccountWarnings, BoxLabels, RunnerPageSettings, VendorOrderView } from '../../shared/types.ts';
import type { MessageTemplates } from '../../shared/messages.ts';

/**
 * NOT CONNECTED. Placeholder so the switch is a one-line env change later.
 * Nothing here imports the Firebase SDK yet – that happens only when you say "connect Firebase".
 *
 * TODO (when connecting):
 *  - npm install firebase; initialise with the VITE_FIREBASE_* config from .env
 *  - Collections: participants, users (role/disabled), duplicates
 *  - Auth: Firebase Auth (email/password); role via custom claims or users/{uid}.role
 *  - Dedupe + barcode creation must run server-side (Cloud Function / Apps Script w/ Admin SDK),
 *    using a transaction over lookup docs keyed by email and phone
 *  - Scans: runTransaction(db, tx => read participant, check rules, update) – no double issue
 *  - Volunteers must not be able to list participants → scans go through a callable function
 *    that returns only the flash-message fields
 *  - subscribe*: onSnapshot instead of polling
 *  - Security rules file (firestore.rules) to be written at connect time
 */
const notConnected = (method: string): never => {
  throw new Error(`FirebaseDataService.${method}: Firebase is not connected yet. Use VITE_BACKEND=mock.`);
};

export class FirebaseDataService implements DataService {
  // TODO: callable function "register" (dedupe on email OR phone, log duplicate, create random barcode)
  async register(_input: RegistrationInput) { return notConnected('register'); }
  // TODO: read a public projection {barcode, name} by barcode
  async getPass(_barcode: string) { return notConnected('getPass'); }
  async getEvent() { return notConnected('getEvent'); }
  async runnerLogin(_u: string, _p: string) { return notConnected('runnerLogin'); }
  async runnerLogout() { return notConnected('runnerLogout'); }
  async runnerForgot(_phone: string, _dob: string) { return notConnected('runnerForgot'); }
  async runnerMe() { return notConnected('runnerMe'); }
  async markNotificationsRead() { return notConnected('markNotificationsRead'); }
  async scratchCard(_slot?: 'first' | 'finish'): Promise<ScratchView> { return notConnected('scratchCard'); }
  async savePushSubscription(_s: PushSubscriptionJSON) { return notConnected('savePushSubscription'); }
  subscribeRunner(_cb: () => void) { return () => {}; }
  subscribeEventConfig(_cb: () => void) { return () => {}; }
  subscribePublicChanges(_cb: () => void) { return () => {}; }
  subscribeVendorOrders(_cb: unknown, _onError?: unknown) { return () => {}; }
  async getRunnerPage() { return notConnected('getRunnerPage'); }
  async saveRunnerPage(_p: Partial<RunnerPageSettings>) { return notConnected('saveRunnerPage'); }
  async saveSheetBackup(_p: { enabled?: boolean; url?: string }) { return notConnected('saveSheetBackup'); }
  async runSheetBackup() { return notConnected('runSheetBackup'); }
  async resetRunnerLogin(_id: string) { return notConnected('resetRunnerLogin'); }
  async adminScan(_id: string, _point: string) { return notConnected('adminScan'); }
  // TODO: signInWithEmailAndPassword, then verify role === portal
  async login(_u: string, _p: string, _portal: Role) { return notConnected('login'); }
  // TODO: signOut(auth)
  async logout(_portal?: Role) { return notConnected('logout'); }
  // TODO: updatePassword(auth.currentUser, next) after reauthenticate
  async changePassword(_c: string, _n: string) { return notConnected('changePassword'); }
  // TODO: onAuthStateChanged + role lookup
  async me(_portal?: Role) { return notConnected('me'); }
  // TODO: callable function → Firestore transaction
  async issueTshirt(_barcode: string) { return notConnected('issueTshirt'); }
  // TODO: callable function → Firestore transaction (requires tshirtIssuedAt)
  async issueCertificate(_barcode: string) { return notConnected('issueCertificate'); }
  async scanAt(_point: string, _barcode: string): Promise<never> { return notConnected('scanAt'); }
  async scanBatch(_point: string, _barcodes: string[]): Promise<BatchScanItem[]> { return notConnected('scanBatch'); }
  async getScanPoints(): Promise<never> { return notConnected('getScanPoints'); }
  async saveScanPoints(_p: unknown[]): Promise<never> { return notConnected('saveScanPoints'); }
  async getParticipants(): Promise<Participant[]> { return notConnected('getParticipants'); }
  async getDuplicates(): Promise<DuplicateLog[]> { return notConnected('getDuplicates'); }
  // TODO: onSnapshot(collection(db, 'participants'))
  subscribeParticipants(_cb: (rows: Participant[]) => void, onError?: (e: Error) => void) {
    onError?.(new Error('Firebase is not connected yet'));
    return () => {};
  }
  // TODO: onSnapshot(collection(db, 'duplicates'))
  subscribeDuplicates(_cb: (rows: DuplicateLog[]) => void, onError?: (e: Error) => void) {
    onError?.(new Error('Firebase is not connected yet'));
    return () => {};
  }
  // TODO: query users where role == 'volunteer'
  async listVolunteers(): Promise<VolunteerUser[]> { return notConnected('listVolunteers'); }
  async getVolunteerActivity(): Promise<VolunteerActivity> { return notConnected('getVolunteerActivity'); }
  async clearVolunteerActivity(_undo?: boolean): Promise<VolunteerActivity> { return notConnected('clearVolunteerActivity'); }
  // TODO: callable function (Admin SDK createUser + users doc)
  async createVolunteer(_u: string, _p: string): Promise<VolunteerUser> { return notConnected('createVolunteer'); }
  // TODO: callable function (Admin SDK updateUser disabled + users doc)
  async setVolunteerDisabled(_id: string, _d: boolean) { return notConnected('setVolunteerDisabled'); }
  async listVendors(): Promise<VolunteerUser[]> { return notConnected('listVendors'); }
  async createVendor(_u: string, _p: string): Promise<VolunteerUser> { return notConnected('createVendor'); }
  async setVendorDisabled(_id: string, _d: boolean) { return notConnected('setVendorDisabled'); }
  async removeVendor(_id: string) { return notConnected('removeVendor'); }
  async setOrderDone(_id: string, _done: boolean): Promise<VendorOrderView> { return notConnected('setOrderDone'); }
  async setStaffPassword(_kind: 'volunteers' | 'vendors' | 'admins', _id: string, _password: string) { return notConnected('setStaffPassword'); }
  async getVendorOrders(): Promise<{ orders: VendorOrderView[] }> { return notConnected('getVendorOrders'); }
  async placeOrder(_input: { cardId: string; product: number }): Promise<{ ok: true; order: ProductOrder; already?: boolean }> { return notConnected('placeOrder'); }
  // Firebase Hosting gives a permanent public URL – no tunnel needed
  async getShare(): Promise<ShareStatus & { warnings: AccountWarnings }> { return notConnected('getShare'); }
  async startShare(): Promise<ShareStatus & { warnings: AccountWarnings }> { return notConnected('startShare'); }
  async stopShare(): Promise<ShareStatus & { warnings: AccountWarnings }> { return notConnected('stopShare'); }
  async extendShare(): Promise<ShareStatus & { warnings: AccountWarnings }> { return notConnected('extendShare'); }
  async saveShareConfig(_c: unknown): Promise<ShareStatus & { warnings: AccountWarnings }> { return notConnected('saveShareConfig'); }
  async getAds(): Promise<Advertisement[]> { return notConnected('getAds'); }
  async getPublicAds(): Promise<Advertisement[]> { return notConnected('getPublicAds'); }
  async saveAd(_ad: Partial<Advertisement> & { id?: string }): Promise<Advertisement> { return notConnected('saveAd'); }
  async removeAd(_id: string): Promise<void> { return notConnected('removeAd'); }
  async getScratchAdmin(): Promise<{ cards: ScratchCard[] }> { return notConnected('getScratchAdmin'); }
  async saveScratchAdmin(_cards: ScratchCard[]): Promise<{ cards: ScratchCard[] }> { return notConnected('saveScratchAdmin'); }
  async getFormQuestions(): Promise<{ questions: RegQuestion[] }> { return notConnected('getFormQuestions'); }
  async saveFormQuestions(_q: RegQuestion[]): Promise<{ questions: RegQuestion[] }> { return notConnected('saveFormQuestions'); }
  async getMessages(): Promise<{ templates: MessageTemplates; defaults: MessageTemplates; textSize: MessageTextSize }> { return notConnected('getMessages'); }
  async saveMessages(_t: MessageTemplates, _ts?: MessageTextSize): Promise<{ templates: MessageTemplates; defaults: MessageTemplates; textSize: MessageTextSize }> { return notConnected('saveMessages'); }
  async getBoxLabels(): Promise<BoxLabels> { return notConnected('getBoxLabels'); }
  async setBoxLabels(_l: Partial<BoxLabels>): Promise<BoxLabels> { return notConnected('setBoxLabels'); }
  // TODO: callable functions (Admin SDK deleteUser / updateUser) + users docs
  async removeVolunteer(_id: string) { return notConnected('removeVolunteer'); }
  async listAdmins(): Promise<VolunteerUser[]> { return notConnected('listAdmins'); }
  async createAdmin(_u: string, _p: string): Promise<VolunteerUser> { return notConnected('createAdmin'); }
  async setAdminDisabled(_id: string, _d: boolean) { return notConnected('setAdminDisabled'); }
  async removeAdmin(_id: string) { return notConnected('removeAdmin'); }
  // Printing settings – not connected to Firebase yet
  async blockParticipants(_i: string[], _b: boolean): Promise<never> { return notConnected('blockParticipants'); }
  async removeDuplicates(_i: string[]): Promise<never> { return notConnected('removeDuplicates'); }
  async removeParticipants(_i: string[]): Promise<never> { return notConnected('removeParticipants'); }
  async getBarcodePrefix(): Promise<never> { return notConnected('getBarcodePrefix'); }
  async getCensusCategories(): Promise<never> { return notConnected('getCensusCategories'); }
  async setCensusCategories(_c: string[]): Promise<never> { return notConnected('setCensusCategories'); }
  async setBarcodePrefix(_p: string, _s?: string): Promise<never> { return notConnected('setBarcodePrefix'); }
  async getPrint(..._a: unknown[]): Promise<never> { return notConnected('getPrint'); }
  async savePrintSettings(..._a: unknown[]): Promise<never> { return notConnected('savePrintSettings'); }
  async addPrinter(..._a: unknown[]): Promise<never> { return notConnected('addPrinter'); }
  async updatePrinter(..._a: unknown[]): Promise<never> { return notConnected('updatePrinter'); }
  async printerAction(..._a: unknown[]): Promise<never> { return notConnected('printerAction'); }
  async removePrinter(..._a: unknown[]): Promise<never> { return notConnected('removePrinter'); }
  async testPrint(..._a: unknown[]): Promise<never> { return notConnected('testPrint'); }
  async printJobAction(..._a: unknown[]): Promise<never> { return notConnected('printJobAction'); }
  async retryFailedPrints(..._a: unknown[]): Promise<never> { return notConnected('retryFailedPrints'); }
  async getAgentKey(..._a: unknown[]): Promise<never> { return notConnected('getAgentKey'); }
  async regenerateAgentKey(..._a: unknown[]): Promise<never> { return notConnected('regenerateAgentKey'); }
  printPreviewUrl(): string { return notConnected('printPreviewUrl'); }
  async printPreviewBoxes() { return notConnected('printPreviewBoxes'); }
  async removePrintJobs(_i: string[]): Promise<never> { return notConnected('removePrintJobs'); }
  async releasePrintJobs(_i?: string[]): Promise<never> { return notConnected('releasePrintJobs'); }
  async quickSetup(..._a: unknown[]): Promise<never> { return notConnected('quickSetup'); }
  async renumber(): Promise<never> { return notConnected('renumber'); }
  async saveTemplate(..._a: unknown[]): Promise<never> { return notConnected('saveTemplate'); }
  async uploadTemplateImage(..._a: unknown[]): Promise<never> { return notConnected('uploadTemplateImage'); }
  async removeTemplateImage(): Promise<never> { return notConnected('removeTemplateImage'); }
  templateImageUrl(): string { return notConnected('templateImageUrl'); }
  async getCertificate(): Promise<never> { return notConnected('getCertificate'); }
  async saveCertificate(..._a: unknown[]): Promise<never> { return notConnected('saveCertificate'); }
  async uploadCertificatePicture(..._a: unknown[]): Promise<never> { return notConnected('uploadCertificatePicture'); }
  certificatePictureUrl(): string { return notConnected('certificatePictureUrl'); }
  async certificateFont(..._a: unknown[]): Promise<never> { return notConnected('certificateFont'); }
  async certificateSample(..._a: unknown[]): Promise<never> { return notConnected('certificateSample'); }

}
