// What the tips endpoints send (workers/edge/src/tips.rs).
export type HoldMode = 'off' | 'delay' | 'approve';
export interface TipSettings {
  enabled: boolean; currency: string; min: number; max: number; suggested: number[];
  hold: HoldMode; holdOver: number; holdFirst: boolean; holdUnverified: boolean; delaySeconds: number;
  mismatch: 'allow' | 'hold' | 'block';
  tts: boolean; ttsGuard: boolean; ttsMin: number;
  ttsTemplate: string; ttsDelayMs: number; ttsVolume: number; ttsMaxChars: number; ttsWords: string[]; ttsWordMode: 'remove' | 'skip';
  note: string; supportEmail?: string;
  avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number;
}
export type TipStatus = 'pending' | 'held' | 'shown' | 'rejected' | 'refunded' | 'disputed' | 'failed'
  | 'hidden' | 'refund_pending' | 'refund_failed' | 'partially_refunded';
export interface Tip {
  id: string; name: string; message: string; amount: number; currency: string; base: number; email: string;
  paymentIntent?: string | null; connectedPayment: boolean; refundedAmount?: number; refundStatus?: string | null;
  method?: string; status: TipStatus; paymentState?: string;
  verified: boolean; risk?: string; holdReason?: string; needsApproval: boolean; releaseAt?: number;
  createdAt: number; agreedAt?: number; policy?: string | null; paidAt?: number; shownAt?: number; country?: string; cardCountry?: string;
  warningReceivedAt?: number; warningReviewedAt?: number;
  disputeId?: string; disputeStatus?: string; disputeReason?: string; disputeDueAt?: number;
  disputeAmount?: number; disputeCurrency?: string;
  clip?: string; evidenceSent: boolean; blocked: boolean; listed?: boolean; note?: string; test?: boolean;
}
export interface StripeAccount { id: string; country: string; testMode?: boolean | null; payoutsEnabled?: boolean; chargesEnabled: boolean; detailsSubmitted: boolean; due: number; domain: string; stripeStatus?: string; reasons?: string[]; needs?: string[] }
export interface TipsView {
  platformReady: boolean; testMode?: boolean; account: StripeAccount | null; settings: TipSettings; tips: Tip[];
  currencyRules?: Record<string, { min: number; max: number; decimals: number; perUsd?: number }>;
  pageUrl: string | null; currencies: string[]; countries: string[]; ttsReady?: boolean;
}

const METHOD_NAMES: Record<string, string> = {
  card: 'Card', apple_pay: 'Apple Pay', google_pay: 'Google Pay', samsung_pay: 'Samsung Pay', link: 'Link',
  alipay: 'Alipay', amazon_pay: 'Amazon Pay', cashapp: 'Cash App Pay', grabpay: 'GrabPay',
  kakao_pay: 'Kakao Pay', kr_card: 'Korean card', mb_way: 'MB WAY', mobilepay: 'MobilePay',
  naver_pay: 'Naver Pay', payco: 'PAYCO', paypal: 'PayPal', paypay: 'PayPay', revolut_pay: 'Revolut Pay',
  wechat_pay: 'WeChat Pay', satispay: 'Satispay', twint: 'TWINT', swish: 'Swish',
  us_bank_account: 'ACH Direct Debit', sepa_debit: 'SEPA Direct Debit',
  au_becs_debit: 'BECS Direct Debit', bacs_debit: 'Bacs Direct Debit', nz_bank_account: 'New Zealand bank account',
  bank_transfer: 'Bank transfer', pay_by_bank: 'Pay by Bank', payto: 'PayTo',
  ideal: 'iDEAL', bancontact: 'Bancontact', blik: 'BLIK', eps: 'EPS', p24: 'Przelewy24', bizum: 'Bizum',
  pix: 'Pix', promptpay: 'PromptPay', paynow: 'PayNow', fpx: 'FPX', upi: 'UPI', multibanco: 'Multibanco',
  oxxo: 'OXXO', boleto: 'Boleto', konbini: 'Konbini',
};
export const methodName = (m?: string) => m
  ? METHOD_NAMES[m] || m.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase()) : '';

// Preserve fractional units on historical payments or refunds even when the
// browser's default currency precision is lower than Stripe's.
export function tipMoney(amount: number, currency: string, includeCode = false) {
  const formatted = new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 3 }).format(amount);
  return includeCode && !formatted.includes(currency) ? formatted + ' ' + currency : formatted;
}

const REGIONS = (() => {
  try { return new Intl.DisplayNames(undefined, { type: 'region' }); } catch { return null; }
})();
export const countryName = (c: string) => /^[a-z]{2}$/i.test(c) ? REGIONS?.of(c) || c : c;
