/** Runner message templates, editable in Admin → Messages (per language). *text* shows bold in the app. */
export interface TemplateVariants { en: string; ta: string; hi: string }
export interface MessageTemplates {
  barcode: TemplateVariants; // registration message (right after registering)
  checkin: TemplateVariants; // after a GREEN T-shirt-point scan (check-in)
  checkout: TemplateVariants; // after a GREEN certificate-point scan (check-out)
  duplicate: TemplateVariants; // to the already-registered runner when their number is registered again (empty = the registration message)
  vendor: TemplateVariants; // the vendor's WhatsApp reply to a buyer about their Cash on Delivery order (empty = the standard order message)
}

export const TEMPLATE_LANGS = ['en', 'ta', 'hi'] as const;
export type TemplateLang = (typeof TEMPLATE_LANGS)[number];
export const localeForLang = (lang: string): string => (lang === 'ta' ? 'ta-IN' : lang === 'hi' ? 'hi-IN' : 'en-IN');

export const PLACEHOLDERS = [
  ['{name}', 'Participant name'],
  ['{barcode}', 'Their QR code, e.g. RUN-5N8TMQQQ'],
  ['{bib}', 'Their bib number, e.g. 1001'],
  ['{size}', 'T-shirt size'],
  ['{checkinTime}', 'Time of the T-shirt scan'],
  ['{checkoutTime}', 'Time of the certificate scan'],
  ['{item}', 'Order item number, e.g. 1'],
  ['{placedTime}', 'When the order was placed'],
  ['{image}', 'Product picture link'],
  ['{phone}', 'Buyer phone number'],
] as const;

export const DEFAULT_TEMPLATES: MessageTemplates = {
  barcode: {
    en: 'Your registration is confirmed. A unique QR code has been created for you – show it at the T-shirt desk on race day.',
    ta: 'உங்கள் பதிவு உறுதி செய்யப்பட்டது. உங்களுக்கென ஒரு தனித்துவமான QR குறியீடு உருவாக்கப்பட்டது – ஓட்ட நாளில் டி-ஷர்ட் மேசையில் அதைக் காட்டவும்.',
    hi: 'आपका पंजीकरण पक्का हो गया है। आपके लिए एक अनोखा QR कोड बनाया गया है – दौड़ के दिन टी-शर्ट डेस्क पर इसे दिखाएँ।',
  },
  checkin: {
    en: 'You have been checked in. Your BIB NUMBER is ready – kindly collect it at the bib counter.',
    ta: 'நீங்கள் செக்-இன் செய்துவிட்டீர்கள். உங்கள் பிப் எண் தயாராக உள்ளது – பிப் கவுண்டரில் பெறவும்.',
    hi: 'आप चेक-इन हो गए हैं। आपका बिब नंबर तैयार है – कृपया बिब काउंटर से लें।',
  },
  checkout: {
    en: 'Congratulations on completing the run! Your CERTIFICATE is ready – please download and keep it as a memento of your achievement.',
    ta: 'ஓட்டத்தை முடித்ததற்கு வாழ்த்துகள்! உங்கள் சான்றிதழ் தயாராக உள்ளது – பதிவிறக்கி நினைவாக வைத்துக்கொள்ளவும்.',
    hi: 'दौड़ पूरी करने पर बधाई! आपका प्रमाणपत्र तैयार है – डाउनलोड करके याद के रूप में रखें।',
  },
  duplicate: {
    en: 'Hi {name}! You are already registered for this event – here is your QR code again: *{barcode}*',
    ta: 'வணக்கம் {name}! நீங்கள் ஏற்கனவே பதிவு செய்துள்ளீர்கள் – உங்கள் QR குறியீடு மீண்டும்: *{barcode}*',
    hi: 'नमस्ते {name}! आप पहले से पंजीकृत हैं – आपका QR कोड फिर से: *{barcode}*',
  },
  vendor: {
    en: 'Hi {name}! About your Cash on Delivery order on RunPass (item {item}, placed {placedTime}).\n{image}',
    ta: 'வணக்கம் {name}! RunPass-இல் உங்கள் கேஷ் ஆன் டெலிவரி ஆர்டரைப் பற்றி (பொருள் {item}, வைக்கப்பட்ட நேரம் {placedTime}).\n{image}',
    hi: 'नमस्ते {name}! RunPass पर आपके कैश ऑन डिलीवरी ऑर्डर के बारे में (वस्तु {item}, रखा गया {placedTime})।\n{image}',
  },
};

export interface TemplateValues {
  name?: string;
  barcode?: string;
  bib?: string | number; // print (bib) number
  size?: string;
  checkinTime?: string;
  checkoutTime?: string;
  item?: string | number; // vendor orders: which product (1-based)
  placedTime?: string; // vendor orders: when the order was placed
  image?: string; // vendor orders: absolute URL of the product picture ('' when unavailable)
  phone?: string; // vendor orders: buyer phone number
}

/** Fill {placeholders}. Blank values get a friendly fallback; unknown {words} are left as typed. */
export function renderTemplate(template: string, v: TemplateValues): string {
  const values: Record<string, string> = {
    name: v.name || 'there',
    barcode: v.barcode ?? '',
    bib: v.bib !== undefined && v.bib !== '' ? String(v.bib) : '(not given yet)',
    size: v.size || '(not recorded)',
    checkinTime: v.checkinTime || '–',
    checkoutTime: v.checkoutTime || '–',
    item: v.item !== undefined && v.item !== '' ? String(v.item) : '(not given yet)',
    placedTime: v.placedTime || '–',
    image: v.image || '',
    phone: v.phone || '',
  };
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k] : m));
}
