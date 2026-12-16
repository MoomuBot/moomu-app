// What the tips endpoints send (workers/edge/src/tips.rs).
export type HoldMode = 'off' | 'delay' | 'approve';
export interface TipSettings {
  enabled: boolean; currency: string; min: number; max: number; suggested: number[];
  hold: HoldMode; holdOver: number; holdFirst: boolean; holdUnverified: boolean; delaySeconds: number;
  mismatch: 'allow' | 'hold' | 'block'; refundOnWarning: boolean; autoEvidence: boolean;
  tts: boolean; ttsMin: number;
  ttsTemplate: string; ttsDelayMs: number; ttsVolume: number; ttsMaxChars: number; ttsWords: string[]; ttsWordMode: 'remove' | 'skip';
  note: string; supportEmail?: string;
  avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number;
}
export type TipStatus = 'held' | 'shown' | 'rejected' | 'refunded' | 'disputed' | 'failed'
  | 'hidden' | 'refund_pending' | 'refund_failed' | 'partially_refunded';
export interface Tip {
  id: string; name: string; message: string; amount: number; currency: string; base: number; email: string;
  paymentIntent?: string | null; canRefund: boolean; refundedAmount?: number; refundStatus?: string | null;
  method?: string; status: TipStatus;
  verified: boolean; risk?: string; holdReason?: string; needsApproval: boolean; releaseAt?: number;
  createdAt: number; paidAt?: number; shownAt?: number; country?: string; cardCountry?: string;
  clip?: string; disputeStatus?: string; evidenceSent: boolean; blocked: boolean; note?: string; test?: boolean;
}
export interface StripeAccount { id: string; country: string; testMode?: boolean | null; payoutsEnabled?: boolean; chargesEnabled: boolean; detailsSubmitted: boolean; due: number; domain: string; stripeStatus?: string; reasons?: string[]; needs?: string[] }
export interface TipsView {
  platformReady: boolean; testMode?: boolean; account: StripeAccount | null; settings: TipSettings; tips: Tip[];
  /** Test tips left out of `tips` (all but held ones), when not asked for. */
  testTips?: number;
  currencyRules?: Record<string, { min: number; max: number; decimals: number; perUsd?: number }>;
  pageUrl: string | null; currencies: string[]; countries: string[]; brianReady?: boolean;
}

const METHOD_NAMES: Record<string, string> = {
  card: 'Card', apple_pay: 'Apple Pay', google_pay: 'Google Pay', link: 'Link', ideal: 'iDEAL',
  bancontact: 'Bancontact', blik: 'BLIK', eps: 'EPS', p24: 'Przelewy24', twint: 'TWINT', swish: 'Swish',
  pix: 'Pix', promptpay: 'PromptPay', paynow: 'PayNow', grabpay: 'GrabPay', fpx: 'FPX', oxxo: 'OXXO',
  boleto: 'Boleto', konbini: 'Konbini', mobilepay: 'MobilePay',
};
export const methodName = (m?: string) => (m ? METHOD_NAMES[m] || m.replace(/_/g, ' ') : '');

const REGIONS = (() => {
  try { return new Intl.DisplayNames(undefined, { type: 'region' }); } catch { return null; }
})();
export const countryName = (c: string) => /^[a-z]{2}$/i.test(c) ? REGIONS?.of(c) || c : c;
