import type { CertificateDesign, CertValues } from './certificate.ts';

/** Printing: settings, paper layout (all millimetres), queue jobs and the print agent. */

export type PrintEvent = 'ENTRY' | 'EXIT';
export type PrintJobStatus = 'HELD' | 'PENDING' | 'PRINTING' | 'PRINTED' | 'FAILED'; // HELD = waits for an admin to press Print
export type PrinterTransport = 'wifi' | 'bluetooth' | 'usb';
export type HAlign = 'left' | 'center' | 'right';
export type VAlign = 'top' | 'middle' | 'bottom';
export type FontFamily = 'sans' | 'serif' | 'mono' | 'cursive';
export type LengthUnit = 'mm' | 'cm' | 'in' | 'm';

/** Millimetres per unit. Everything is stored in mm; the page shows the unit the admin picks. */
export const UNIT_MM: Record<LengthUnit, number> = { mm: 1, cm: 10, in: 25.4, m: 1000 };
export const UNIT_DECIMALS: Record<LengthUnit, number> = { mm: 2, cm: 3, in: 4, m: 5 };
export const UNIT_STEP: Record<LengthUnit, number> = { mm: 0.5, cm: 0.05, in: 0.001, m: 0.0005 };
export const toUnit = (mm: number, u: LengthUnit) => Number((mm / UNIT_MM[u]).toFixed(UNIT_DECIMALS[u]));
export const fromUnit = (v: number, u: LengthUnit) => v * UNIT_MM[u];

export type PaperKind = 'thermal' | 'label' | 'sheet';
export interface PaperPreset {
  id: string;
  label: string;
  kind: PaperKind;
  widthMm: number;
  heightMm: number;
  headMm: number; // printable width
  margin: number; // suggested margins (mm)
}
/** Common paper sizes. "custom" = whatever is typed in the fields. */
export const PAPER_PRESETS: PaperPreset[] = [
  { id: 'roll58', label: 'Thermal roll 58 mm', kind: 'thermal', widthMm: 58, heightMm: 40, headMm: 48, margin: 2 },
  { id: 'roll80', label: 'Thermal roll 80 mm', kind: 'thermal', widthMm: 80, heightMm: 50, headMm: 72, margin: 3 },
  { id: 'label40x30', label: 'Label 40 × 30 mm', kind: 'label', widthMm: 40, heightMm: 30, headMm: 40, margin: 2 },
  { id: 'label50x30', label: 'Label 50 × 30 mm', kind: 'label', widthMm: 50, heightMm: 30, headMm: 50, margin: 2 },
  { id: 'label60x40', label: 'Label 60 × 40 mm', kind: 'label', widthMm: 60, heightMm: 40, headMm: 60, margin: 2 },
  { id: 'label100x50', label: 'Label 100 × 50 mm', kind: 'label', widthMm: 100, heightMm: 50, headMm: 100, margin: 3 },
  { id: 'label4x6', label: 'Label 4 × 6 in', kind: 'label', widthMm: 101.6, heightMm: 152.4, headMm: 101.6, margin: 4 },
  { id: 'a6', label: 'A6 (105 × 148 mm)', kind: 'sheet', widthMm: 105, heightMm: 148, headMm: 105, margin: 6 },
  { id: 'a5', label: 'A5 (148 × 210 mm)', kind: 'sheet', widthMm: 148, heightMm: 210, headMm: 148, margin: 8 },
  { id: 'a4', label: 'A4 (210 × 297 mm)', kind: 'sheet', widthMm: 210, heightMm: 297, headMm: 210, margin: 10 },
  { id: 'a3', label: 'A3 (297 × 420 mm)', kind: 'sheet', widthMm: 297, heightMm: 420, headMm: 297, margin: 12 },
  { id: 'letter', label: 'US Letter (8.5 × 11 in)', kind: 'sheet', widthMm: 215.9, heightMm: 279.4, headMm: 215.9, margin: 10 },
  { id: 'legal', label: 'US Legal (8.5 × 14 in)', kind: 'sheet', widthMm: 215.9, heightMm: 355.6, headMm: 215.9, margin: 10 },
];


/** Apply a listed paper size (size, print-head width, margins, printer type) to a layout. */
export function applyPreset(d: PaperLayout, id: string): PaperLayout {
  const p = PAPER_PRESETS.find((x) => x.id === id);
  if (!p) return { ...d, paperPreset: 'custom' };
  const sheet = p.kind === 'sheet';
  return {
    ...d,
    paperPreset: p.id,
    paperWidthMm: p.widthMm,
    paperHeightMm: p.heightMm,
    printableWidthMm: p.headMm,
    marginLeftMm: p.margin, marginRightMm: p.margin, marginTopMm: p.margin, marginBottomMm: p.margin,
    barcodeWidthMm: Math.min(d.barcodeWidthMm, Math.max(10, p.headMm - 2 * p.margin)),
    commandSet: sheet ? 'driver' : d.commandSet === 'driver' ? 'generic' : d.commandSet,
    dpi: sheet ? 300 : d.commandSet === 'driver' ? 203 : d.dpi,
    feedMm: sheet ? 0 : d.feedMm,
    cut: sheet ? false : d.cut,
  };
}

/**
 * Move a label's fields onto a resized/rotated paper: positions (and barcode sizes) scale
 * proportionally with the paper and clamp inside it, so changing paper size or orientation
 * never strands fields off-page (the invisible certificate-name bug).
 */
export function scaleElementsToPaper(els: TemplateElement[], oldW: number, oldH: number, newW: number, newH: number): TemplateElement[] {
  if (!oldW || !oldH || !newW || !newH || (oldW === newW && oldH === newH)) return els;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const fx = newW / oldW, fy = newH / oldH;
  const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));
  return els.map((e) => ({
    ...e,
    xMm: r2(clamp(e.xMm * fx, newW)),
    yMm: r2(clamp(e.yMm * fy, newH)),
    widthMm: e.widthMm > 0 ? r2(e.widthMm * fx) : e.widthMm,
    heightMm: e.heightMm > 0 ? r2(e.heightMm * fy) : e.heightMm,
  }));
}

export interface PaperLayout {
  paperPreset: string; // a PAPER_PRESETS id, or 'custom'
  unit: LengthUnit; // how lengths are shown on the page (stored in mm)
  paperWidthMm: number; // the physical paper / label
  paperHeightMm: number;
  printableWidthMm: number; // width the print head covers (58 mm roll → 48, 80 mm roll → 72)
  dpi: number; // 203 (8 dots/mm) or 300
  marginLeftMm: number;
  marginRightMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  hAlign: HAlign;
  vAlign: VAlign;
  barcodeWidthMm: number;
  barcodeHeightMm: number;
  barcodePosition: 'below-name' | 'above-name';
  barcodeText: boolean; // human-readable code under the bars
  nameFontPt: number;
  barcodeTextPt: number; // size of the code / number under the barcode (0 = automatic)
  fontFamily: FontFamily;
  nameBold: boolean;
  gapMm: number; // space between name, barcode and registration ID
  offsetXMm: number; // printer-specific calibration: + moves print right
  offsetYMm: number; // + moves print down
  darkness: number; // 1 (light) … 8 (dark): raster threshold + density command where supported
  feedMm: number; // paper fed after each print
  cut: boolean; // send the cut command (printers with a cutter)
  /** generic / epson: ESC/POS thermal & label printers. driver: an office printer (A4, A3 …) added in macOS – sent as an image at exact size. */
  commandSet: 'generic' | 'epson' | 'driver';
}

/**
 * Print numbers (bib numbers): each participant gets a number from a range (e.g. 1001–1999).
 * Only printed – the runner's page and passes keep the regular code. Volunteers can scan either.
 */
export interface NumberingSettings {
  enabled: boolean;
  from: number;
  to: number;
  entryCode: 'number' | 'barcode'; // what the QR code on the ENTRY label holds
  exitShows: 'name' | 'name-number' | 'name-number-barcode'; // the EXIT label
}
export const DEFAULT_NUMBERING: NumberingSettings = { enabled: false, from: 1001, to: 9999, entryCode: 'number', exitShows: 'name' };
export const NUMBER_MAX = 99_999_999;

export interface PrintSettings {
  auto: boolean; // master switch
  askFirst?: boolean; // labels from scans wait in the queue (HELD) until an admin presses Print
  paused?: boolean; // Stop printing: printers take no jobs (new ones still queue up) until Start printing – stopped each time RunPass starts
  entry: boolean;
  exit: boolean;
  includeRegistrationId: boolean;
  layout: PaperLayout; // the entry label (bib) – and the exit label too, unless it has its own
  exitLayout?: PaperLayout | null; // the exit label's own paper (e.g. an A4 certificate) – null = same as entry
  numbering: NumberingSettings;
  /** Office printers: 'tray' (default) = print on the paper already loaded (e.g. A4), the label at actual size in the top-left corner; 'exact' = ask for paper of exactly the label's size (load it in the manual slot). */
  officePaper?: 'tray' | 'exact';
}

export const DEFAULT_LAYOUT: PaperLayout = {
  paperPreset: 'roll58',
  unit: 'mm',
  paperWidthMm: 58,
  paperHeightMm: 40,
  printableWidthMm: 48,
  dpi: 203,
  marginLeftMm: 2,
  marginRightMm: 2,
  marginTopMm: 3,
  marginBottomMm: 3,
  hAlign: 'center',
  vAlign: 'middle',
  barcodeWidthMm: 44,
  barcodeHeightMm: 12,
  barcodePosition: 'below-name',
  barcodeText: true,
  nameFontPt: 14,
  barcodeTextPt: 0,
  fontFamily: 'sans',
  nameBold: true,
  gapMm: 2,
  offsetXMm: 0,
  offsetYMm: 0,
  darkness: 5,
  feedMm: 4,
  cut: false,
  commandSet: 'generic',
};

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  auto: true,
  entry: true,
  exit: true,
  includeRegistrationId: false,
  layout: DEFAULT_LAYOUT,
  numbering: DEFAULT_NUMBERING,
};

/** Allowed range for every number in the layout (validated on the server). */
export const LAYOUT_LIMITS: Record<string, [number, number]> = {
  paperWidthMm: [20, 450], // up to A3 landscape (420 mm)
  paperHeightMm: [10, 1000],
  printableWidthMm: [20, 450],
  dpi: [150, 600],
  marginLeftMm: [0, 100],
  marginRightMm: [0, 100],
  marginTopMm: [0, 300],
  marginBottomMm: [0, 300],
  barcodeWidthMm: [10, 400],
  barcodeHeightMm: [2, 200], // down to 0.1 in (2.54 mm)
  nameFontPt: [6, 96],
  barcodeTextPt: [0, 200],
  gapMm: [0, 50],
  offsetXMm: [-30, 30],
  offsetYMm: [-30, 30],
  darkness: [1, 8],
  feedMm: [0, 50],
};

/** Which labels a printer takes. With several printers, each job goes to the first free printer that takes it. */
export type PrinterRole = 'both' | 'entry' | 'exit';

export interface PrinterConfig {
  id: string; // e.g. PR-3F9A1C
  transport: PrinterTransport;
  address: string; // wifi: host or host:port · bluetooth: /dev/cu.<name> · usb: CUPS queue name or /dev path
  name: string; // shown in Admin
  enabled: boolean; // false = disconnected by admin (its jobs go to the other printers, or wait)
  role: PrinterRole;
  reconnectAt?: string; // bumped by Reconnect – the agent re-checks this printer
}

/** One printer as the Printer page shows it. */
export interface PrinterInfo extends PrinterConfig {
  state: PrinterState;
  error?: string;
  agentHost?: string; // the computer whose agent reaches it
  printed: number; // jobs this printer has printed
  printing?: string; // name on the label it is printing now
}

export type PrinterState = 'online' | 'standby' | 'offline' | 'error' | 'disconnected' | 'not-set-up' | 'no-agent'; // standby = nothing to print (or printing stopped): the printer is left alone

export interface AgentDevices {
  serial: { path: string; kind: 'bluetooth' | 'usb' }[];
  cups: { name: string; uri: string; usb: boolean; description?: string; ready?: boolean }[]; // printers added in macOS (System Settings → Printers)
}

export interface PrinterStatus {
  printers: PrinterInfo[];
  state: PrinterState; // overall: online if any printer is online
  /** Events with automatic printing on but no connected printer that takes them. */
  uncovered: ('ENTRY' | 'EXIT')[];
  error?: string;
  agent?: { host: string; version: string; lastSeenAt: string; online: boolean }; // the most recently seen agent
  agents: { host: string; version: string; lastSeenAt: string; online: boolean }[];
  devices?: AgentDevices;
}

export interface PrintJob {
  id: string; // unique print job ID
  transactionId: string; // the successful scan it belongs to (one job per transaction) or "REPRINT:<uuid>"
  participantId: string;
  registrationId: string;
  event: PrintEvent | 'TEST';
  template: 'entry' | 'exit' | 'calibration';
  /** What gets printed. registrationId: shown by the standard layout (when switched on); reg: always kept for templates. */
  data: { name: string; barcode?: string; registrationId?: string; reg?: string; size?: string; phone?: string; email?: string; time?: string; number?: string; values?: CertValues /* a certificate's details */ };
  createdAt: string;
  createdBy: string;
  printerId: string; // the printer that took it (PrinterConfig.id; older jobs: transport:address)
  targetPrinterId?: string; // test prints: only this printer may take it
  status: PrintJobStatus;
  attempts: number;
  leaseId?: string; // current PRINTING claim
  claimedAt?: string;
  notBefore?: string; // automatic retry wait
  printedAt?: string;
  error?: string;
  reprintOf?: string;
}

export interface PrintLogEntry {
  at: string;
  level: 'info' | 'warn' | 'error';
  msg: string;
  jobId?: string;
}

export interface PrintStats {
  entries: number;
  exits: number;
  jobs: number;
  printed: number;
  failed: number;
  pending: number;
  held: number;
  printing: number;
  lastPrinted?: { name: string; event: PrintEvent | 'TEST'; at: string };
}

// ---------- label template: one background image + the fields placed on it ----------
export type TemplateFieldKind = 'name' | 'barcode' | 'number' | 'registrationId' | 'size' | 'phone' | 'email' | 'time' | 'text';

export interface TemplateElement {
  id: string;
  kind: TemplateFieldKind;
  enabled: boolean;
  xMm: number; // from the left paper edge – the left edge, centre or right edge, by align
  yMm: number; // from the top paper edge – top of the element
  align: HAlign;
  fontPt: number; // text
  bold: boolean;
  color: string; // #rrggbb (office printers print it; thermal prints black)
  widthMm: number; // barcode width; for text: max width (0 = no limit – long text shrinks to fit)
  heightMm: number; // barcode height
  showText: boolean; // barcode: the number / code under the bars (on or off by itself)
  showBars?: boolean; // barcode: the bars themselves (default on) – off = only the number prints
  textPt?: number; // barcode: size of that code / number (0 or empty = automatic)
  rotate?: 0 | 90 | 180 | 270; // turned around its own centre, clockwise
  whiteBox: boolean; // white panel behind it, so it reads (and a barcode scans) on a busy background
  text: string; // kind 'text': your own words, may use {name} {barcode} {regId} {size} {phone} {email} {time}
}

export interface TemplateImage {
  file: string; // stored in data/templates/ locally; Blob pathname/url when hosted
  url?: string; // hosted Blob URL (Vercel) when the design was migrated off local files
  mime: 'image/png' | 'image/jpeg';
  name: string; // original file name
  widthPx: number;
  heightPx: number;
  bytes: number;
  uploadedAt: string;
}

export interface PrintTemplate {
  enabled: boolean;
  image?: TemplateImage; // the ENTRY label's design (bib) – one at a time, uploading another replaces it
  exitImage?: TemplateImage; // the EXIT label's design (certificate)
  exitFit?: 'fill' | 'contain' | 'cover';
  fit: 'fill' | 'contain' | 'cover'; // fill = stretch to the page; contain = whole image fits; cover = fills, edges cropped
  useForEntry: boolean;
  useForExit: boolean; // exit labels show only {name} (and {time} / your own text) – never the barcode
  elements: TemplateElement[]; // the ENTRY label's fields
  exitElements?: TemplateElement[]; // the EXIT label's own fields – edited separately (name, time, number, your text)
  certificate?: CertificateDesign; // made in Admin → Certificate; takes the place of exitImage + exitElements
}

export const TEMPLATE_FIELDS: { kind: TemplateFieldKind; label: string; token: string }[] = [
  { kind: 'name', label: 'Name', token: '{name}' },
  { kind: 'barcode', label: 'QR code', token: '{barcode}' },
  { kind: 'registrationId', label: 'Registration ID', token: '{regId}' },
  { kind: 'size', label: 'T-shirt size', token: '{size}' },
  { kind: 'phone', label: 'Phone', token: '{phone}' },
  { kind: 'email', label: 'Email', token: '{email}' },
  { kind: 'time', label: 'Scan time', token: '{time}' },
  { kind: 'number', label: 'Print number', token: '{number}' },
  { kind: 'text', label: 'Your own text', token: '' },
];
/** Fields an exit label may show (exit labels never carry the barcode or registration details). */
export const EXIT_FIELDS: TemplateFieldKind[] = ['name', 'time', 'text', 'number', 'barcode']; // number / barcode only when "Exit label shows" includes them

export const TEMPLATE_LIMITS = { fontPt: [4, 300], widthMm: [0, 1000], heightMm: [0, 500], pos: [-50, 1500] } as const;
export const TEMPLATE_MAX_BYTES = 30 * 1024 * 1024; // 4K / 8K photos fit
export const TEMPLATE_MAX_PX = 12000;

/** Starting positions for the fields, placed for this paper size. */
export function defaultElements(paperWidthMm: number, paperHeightMm: number): TemplateElement[] {
  const W = paperWidthMm;
  const H = paperHeightMm;
  const base = { enabled: false, xMm: W / 2, align: 'center' as HAlign, bold: false, color: '#000000', widthMm: 0, heightMm: 0, showText: true, whiteBox: false, text: '' };
  const pt = Math.max(8, Math.round(Math.min(W, H) / 4)); // name size scales with the paper
  const r = (n: number) => Math.round(n * 10) / 10;
  return [
    { ...base, id: 'name', kind: 'name', enabled: true, yMm: r(H * 0.3), fontPt: pt, bold: true },
    { ...base, id: 'barcode', kind: 'barcode', enabled: true, whiteBox: true, yMm: r(H * 0.3 + pt * 0.45 + 3), fontPt: 10, widthMm: r(Math.min(W * 0.7, 120)), heightMm: r(Math.max(8, Math.min(H * 0.15, 30))) },
    { ...base, id: 'registrationId', kind: 'registrationId', yMm: r(H * 0.72), fontPt: Math.max(7, Math.round(pt * 0.4)) },
    { ...base, id: 'size', kind: 'size', yMm: r(H * 0.78), fontPt: Math.max(7, Math.round(pt * 0.4)) },
    { ...base, id: 'phone', kind: 'phone', yMm: r(H * 0.84), fontPt: Math.max(7, Math.round(pt * 0.35)) },
    { ...base, id: 'email', kind: 'email', yMm: r(H * 0.88), fontPt: Math.max(7, Math.round(pt * 0.35)) },
    { ...base, id: 'time', kind: 'time', yMm: r(H * 0.92), fontPt: Math.max(7, Math.round(pt * 0.35)) },
    { ...base, id: 'number', kind: 'number', yMm: r(H * 0.62), fontPt: Math.max(8, Math.round(pt * 0.8)), bold: true },
  ];
}

/** Starting fields for the EXIT label: the name, centred (plus the optional exit fields, switched off). */
export function defaultExitElements(paperWidthMm: number, paperHeightMm: number): TemplateElement[] {
  return defaultElements(paperWidthMm, paperHeightMm)
    .filter((e) => EXIT_FIELDS.includes(e.kind))
    .map((e) => ({ ...e, id: `exit-${e.id}`, enabled: e.kind === 'name', yMm: e.kind === 'name' ? Math.round(paperHeightMm * 0.4 * 10) / 10 : e.yMm }));
}

const PT = 25.4 / 72; // mm per point
const r1 = (n: number) => Math.round(n * 10) / 10;
/**
 * Ready-made BIB: the bib number big in the middle, the name above it and a scannable barcode
 * of the same number below. Other fields are there, switched off.
 */
export function bibElements(W: number, H: number): TemplateElement[] {
  const base = defaultElements(W, H).map((e) => ({ ...e, enabled: false }));
  const numPt = Math.round((H * 0.34) / PT);
  const namePt = Math.round((H * 0.08) / PT);
  return base.map((e) => {
    // widthMm: a long name / number shrinks to fit the bib instead of running off the edge
    if (e.kind === 'name') return { ...e, enabled: true, yMm: r1(H * 0.07), fontPt: namePt, bold: true, align: 'center', xMm: r1(W / 2), widthMm: r1(W * 0.88) };
    if (e.kind === 'number') return { ...e, enabled: true, yMm: r1(H * 0.2), fontPt: numPt, bold: true, align: 'center', xMm: r1(W / 2), whiteBox: false, widthMm: r1(W * 0.86) };
    if (e.kind === 'barcode') return { ...e, enabled: true, showBars: true, showText: false, yMm: r1(H * 0.68), widthMm: r1(W * 0.6), heightMm: r1(H * 0.16), align: 'center', xMm: r1(W / 2), whiteBox: true };
    return e;
  });
}
/** Ready-made CERTIFICATE: the name large across the middle and the finish time under it (your design behind). */
export function certificateElements(W: number, H: number): TemplateElement[] {
  return defaultElements(W, H)
    .filter((e) => EXIT_FIELDS.includes(e.kind))
    .map((e) => {
      const x = { ...e, id: `exit-${e.id}`, enabled: false, xMm: r1(W / 2), align: 'center' as HAlign, whiteBox: false };
      if (e.kind === 'name') return { ...x, enabled: true, yMm: r1(H * 0.42), fontPt: Math.round((H * 0.08) / PT), bold: true, widthMm: r1(W * 0.8) };
      if (e.kind === 'time') return { ...x, enabled: true, yMm: r1(H * 0.56), fontPt: Math.round((H * 0.035) / PT) };
      if (e.kind === 'number') return { ...x, yMm: r1(H * 0.64), fontPt: Math.round((H * 0.035) / PT) };
      return x;
    });
}

export const DEFAULT_TEMPLATE: PrintTemplate = { enabled: false, fit: 'fill', useForEntry: true, useForExit: true, elements: defaultElements(58, 40) };

export interface PrintOverview {
  /** Monotonic change counter (local rev / hosted document version): the dashboard ignores
   *  older snapshots so a slow poll response can't overwrite a fresher save. */
  rev?: number;
  /** Print numbers so far: given out, still waiting (range full), and the next one. */
  numbering: { assigned: number; waiting: number; next: number | null; lowest: number | null; highest: number | null };
  template: PrintTemplate; // without the certificate design (it has its own page, and this is asked for every few seconds)
  hasCertificate: boolean;
  settings: PrintSettings;
  status: PrinterStatus;
  stats: PrintStats;
  jobs: PrintJob[]; // newest first (recent 200)
  log: PrintLogEntry[]; // newest first (recent 100)
  agentKeyHint: string; // last 4 characters
}
