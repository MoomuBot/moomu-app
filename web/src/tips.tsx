// The public tip page (/tip/{login}), where viewers pay, and helpers the
// dashboard's Tips page (tipsAdmin.tsx) shares. Money goes straight to the
// streamer's Stripe account; the rules live in crates/moomu-core/src/tips.rs.

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { api, mediaUrl, type PublicTipPage, type TipCurrency } from './api';
import { Link } from './router';
import { Avatar, errorText, Icon, Logo, SkelRows } from './ui';
import { Select } from './dropdown';


export function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

const METHOD_NAMES: Record<string, string> = {
  card: 'Card', apple_pay: 'Apple Pay', google_pay: 'Google Pay', link: 'Link', ideal: 'iDEAL',
  bancontact: 'Bancontact', blik: 'BLIK', eps: 'EPS', p24: 'Przelewy24', twint: 'TWINT', swish: 'Swish',
  pix: 'Pix', promptpay: 'PromptPay', paynow: 'PayNow', grabpay: 'GrabPay', fpx: 'FPX', oxxo: 'OXXO',
  boleto: 'Boleto', konbini: 'Konbini', mobilepay: 'MobilePay',
};
export const methodName = (m?: string) => (m ? METHOD_NAMES[m] || m.replace(/_/g, ' ') : '');



const COUNTRY_NAMES = (() => {
  try { return new Intl.DisplayNames(undefined, { type: 'region' }); } catch { return null; }
})();
export const countryName = (c: string) => COUNTRY_NAMES?.of(c) || c;


/* ---------------- Public tip page ---------------- */

// Stripe.js, loaded once, only on tip pages.
type StripeJs = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let stripeScript: Promise<void> | null = null;
function loadStripe(): Promise<void> {
  if ((window as any).Stripe) return Promise.resolve(); // eslint-disable-line @typescript-eslint/no-explicit-any
  stripeScript ??= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'https://js.stripe.com/v3/';
    s.onload = () => ok();
    s.onerror = () => { stripeScript = null; fail(new Error('Stripe could not be loaded')); };
    document.head.appendChild(s);
  });
  return stripeScript;
}

function cssVar(name: string, fallback: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Stripe's payment form in the dashboard's neutral greys for the theme on
 * screen: fields with the same edge as Moomu's, a raised fill and a 2px bar
 * while typing, and the picked method filled with ink, like the amount keys. */
function stripeAppearance() {
  const light = document.documentElement.dataset.theme === 'light';
  const v = (name: string, lightFallback: string, darkFallback: string) => cssVar(name, light ? lightFallback : darkFallback);
  const paper = v('--paper', '#ffffff', '#141516');
  const raised = v('--raised', '#ffffff', '#1c1d1f');
  const ink = v('--ink', '#191a1c', '#ececed');
  const muted = v('--muted', '#5f646a', '#9b9fa5');
  const edge = v('--edge', '#8a8f96', '#7d838a');
  const bar = v('--bar', '#f1f2f3', '#222427');
  const barHover = v('--bar-hover', '#e7e8ea', '#2c2f32');
  const focus = v('--field-focus', '#2f56d6', '#7d9bff');
  return {
    theme: light ? 'stripe' : 'night',
    variables: {
      colorPrimary: ink,
      colorBackground: paper,
      colorText: ink,
      colorTextSecondary: muted,
      colorTextPlaceholder: muted,
      colorDanger: v('--danger', '#6b1424', '#ff8577'),
      borderRadius: '4px',
      fontFamily: '"Stack Sans Text", ui-sans-serif, system-ui, sans-serif',
      fontSizeBase: '16px',
      spacingUnit: '4px',
    },
    rules: {
      '.Input': { backgroundColor: paper, border: `1px solid ${edge}`, boxShadow: 'none' },
      '.Input:focus': { backgroundColor: raised, border: `1px solid ${edge}`, boxShadow: `inset 0 -2px 0 ${focus}` },
      '.Tab': { backgroundColor: bar, border: '1px solid transparent', boxShadow: 'none' },
      '.Tab:hover': { backgroundColor: barHover },
      '.Tab:focus': { boxShadow: `0 0 0 2px ${ink}` },
      '.Tab--selected': { backgroundColor: ink, color: paper, border: '1px solid transparent', boxShadow: 'none' },
      '.Tab--selected:hover': { backgroundColor: ink, color: paper },
      '.TabIcon--selected': { fill: paper },
      '.TabLabel--selected': { color: paper },
      '.Label': { fontSize: '14px', fontWeight: '500', color: ink },
    },
  };
}

/** Moomu's text face for Stripe's form, which runs in its own frame. */
function stripeFonts() {
  return [400, 500].map((w) => ({ family: 'Stack Sans Text', weight: String(w), src: `url(${location.origin}/fonts/stack-sans-text-${w}.woff2)` }));
}

/** Where the currency's sign goes, before the number (US$) or after it (€ in
 * most of Europe), for the big amount field. */
function sign(currency: string): { text: string; before: boolean } {
  try {
    const parts = new Intl.NumberFormat(undefined, { style: 'currency', currency }).formatToParts(1);
    const at = parts.findIndex((p) => p.type === 'currency');
    const num = parts.findIndex((p) => p.type === 'integer');
    return { text: at >= 0 ? parts[at].value : currency, before: at < num };
  } catch {
    return { text: currency, before: false };
  }
}

const short = (amount: number, currency: string) => money(amount, currency).replace(/\.00$/, '');

const finite = (n: unknown, fallback: number) => (typeof n === 'number' && Number.isFinite(n) ? n : fallback);
const strings = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []);

/** The page as sent, made safe to draw: a streamer whose settings predate a
 * field, or a field the server leaves out, never takes the page down. */
function tidy(p: PublicTipPage): PublicTipPage {
  const currencies = (Array.isArray(p.currencies) ? p.currencies : [])
    .filter((c) => c && typeof c.code === 'string' && c.code)
    .map((c) => {
      const min = finite(c.min, 1);
      return {
        code: c.code,
        decimals: finite(c.decimals, 2),
        min,
        max: Math.max(min, finite(c.max, 1000)),
        suggested: (Array.isArray(c.suggested) ? c.suggested : []).filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0),
        video: typeof c.video === 'number' && Number.isFinite(c.video) && c.video > 0 ? c.video : null,
        clips: (Array.isArray(c.clips) ? c.clips : []).map((n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0)),
      };
    });
  const currency = currencies.some((c) => c.code === p.currency) ? p.currency : currencies[0]?.code ?? 'USD';
  return {
    ...p,
    open: !!p.open && currencies.length > 0,
    name: p.name || p.login,
    currency,
    baseCurrency: typeof p.baseCurrency === 'string' && p.baseCurrency ? p.baseCurrency : currency,
    currencies,
    excluded: strings(p.excluded),
    order: strings(p.order),
    messageMax: finite(p.messageMax, 300),
    nameMax: finite(p.nameMax, 40),
    note: typeof p.note === 'string' ? p.note : '',
    top: (Array.isArray(p.top) ? p.top : []).filter((t) => t && typeof t.name === 'string' && typeof t.amount === 'number' && Number.isFinite(t.amount)),
    look: p.look && typeof p.look === 'object' ? p.look : undefined,
    clips: strings(p.clips),
  };
}

const pickFor = (c: TipCurrency | undefined) => (c?.suggested.length ? String(c.suggested[Math.min(1, c.suggested.length - 1)]) : '');

export function PublicTipPage({ login }: { login: string; signedIn?: boolean }) {
  const [page, setPage] = useState<PublicTipPage | null | 'missing' | 'failed'>(null);
  const [currency, setCurrency] = useState('USD');
  const [amountText, setAmountText] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [video, setVideo] = useState('');
  const [clip, setClip] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'pending' | 'paid' | 'failed' | null>(null);
  const [ready, setReady] = useState(false);
  const stripe = useRef<StripeJs>(null);
  const elements = useRef<StripeJs>(null);
  const mount = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.publicTip(login)
      .then((raw) => {
        const p = tidy(raw);
        setPage(p);
        setCurrency(p.currency);
        setAmountText(pickFor(p.currencies.find((x) => x.code === p.currency)));
        document.title = `Tip ${p.name} · Moomu`;
      })
      .catch((x) => { setPage(x?.status === 404 ? 'missing' : 'failed'); document.title = 'Tip · Moomu'; });
  }, [login]);

  const cur = typeof page === 'object' && page ? page.currencies.find((c) => c.code === currency) : undefined;
  const amount = Number(amountText);
  const scale = cur ? 10 ** cur.decimals : 100;
  const minor = Number.isFinite(amount) && amount > 0 ? Math.round(amount * scale) : 0;

  // Back from a bank or wallet page: follow the tip it paid.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('tip');
    if (id && id.startsWith('tip_')) follow(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stripe's payment form, built once the page knows the streamer's account.
  useEffect(() => {
    if (typeof page !== 'object' || !page || !page.open || !page.publishableKey || !page.account || !cur) return;
    if (elements.current) return;
    let gone = false;
    loadStripe().then(() => {
      if (gone || !mount.current) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      stripe.current = (window as any).Stripe(page.publishableKey, { stripeAccount: page.account });
      elements.current = stripe.current.elements({
        mode: 'payment',
        amount: Math.max(minor, 1),
        currency: currency.toLowerCase(),
        // Must match the charge: automatic methods minus the excluded ones.
        // (An allow list here makes Stripe refuse the charge.)
        excludedPaymentMethodTypes: page.excluded,
        appearance: stripeAppearance(),
        fonts: stripeFonts(),
      });
      const pe = elements.current.create('payment', {
        layout: { type: 'tabs' },
        paymentMethodOrder: page.order,
        // Stripe asks for an email only when a method needs one (OXXO, Boleto).
        wallets: { applePay: 'auto', googlePay: 'auto' },
      });
      pe.on('ready', () => setReady(true));
      pe.mount(mount.current);
    }).catch(() => setError('The payment form could not load. Turn off any blocker for js.stripe.com and refresh.'));
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, !!cur]);

  // The form follows the theme if it changes while the page is open (a device
  // switching to dark at sunset, or a choice made in another tab).
  useEffect(() => {
    const watch = new MutationObserver(() => elements.current?.update({ appearance: stripeAppearance() }));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => watch.disconnect();
  }, []);

  // The form shows the methods that fit this amount and currency.
  useEffect(() => {
    if (elements.current && minor > 0) elements.current.update({ amount: minor, currency: currency.toLowerCase() });
  }, [minor, currency]);

  const follow = (id: string) => {
    setDone('pending');
    let tries = 0;
    const tick = () => {
      api.tipStatus(login, id).then((s) => {
        if (s.status === 'paid') setDone('paid');
        else if (s.status === 'failed' || s.status === 'closed') { setDone(null); setError(s.note || 'The payment did not go through. Nothing was charged.'); }
        else if (++tries < 40) setTimeout(tick, 2500);
      }).catch(() => { if (++tries < 40) setTimeout(tick, 4000); });
    };
    tick();
  };

  const pay = async () => {
    if (typeof page !== 'object' || !page || !cur || !stripe.current || !elements.current) return;
    setError(null);
    if (!(minor > 0) || amount < cur.min || amount > cur.max) { setError(`Tips here are ${money(cur.min, currency)} to ${money(cur.max, currency)}.`); return; }
    if (video.trim() && cur.video && amount < cur.video) { setError(`A video needs a tip of ${money(cur.video, currency)} or more.`); return; }
    const clipAt = page.clips?.indexOf(clip) ?? -1;
    const clipMin = clipAt >= 0 ? cur.clips?.[clipAt] ?? 0 : 0;
    if (clip && amount < clipMin) { setError(`That clip needs a tip of ${money(clipMin, currency)} or more.`); return; }
    if (!name.trim()) { setError('Add a name to show with your tip.'); return; }
    if (!agreed) { setError('Tick the box to confirm the tip is a gift.'); return; }
    setBusy(true);
    try {
      const submitted = await elements.current.submit();
      if (submitted.error) { setError(submitted.error.message); return; }
      const back = `${location.origin}/tip/${login}`;
      const { error: e, confirmationToken } = await stripe.current.createConfirmationToken({
        elements: elements.current,
        params: { return_url: back },
      });
      if (e) { setError(e.message); return; }
      const media = video.trim() || clip ? { video: video.trim(), clip } : undefined;
      const res = await api.sendTip(login, { amount, currency, name, message, agreed, confirmationToken: confirmationToken.id, media });
      // Bank pages come back to this page with the tip's id.
      history.replaceState(null, '', `${location.pathname}?tip=${res.id}`);
      if (res.status === 'requires_action' && res.clientSecret) {
        const next = await stripe.current.handleNextAction({ clientSecret: res.clientSecret });
        if (next.error) { setError(next.error.message); return; }
      }
      follow(res.id);
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  };

  // Typed amounts: digits and one decimal point (a comma counts as one), no
  // more decimals than the currency has.
  const typeAmount = (raw: string) => {
    let t = raw.replace(/,/g, '.').replace(/[^\d.]/g, '');
    const dot = t.indexOf('.');
    if (dot >= 0) {
      t = t.slice(0, dot + 1) + t.slice(dot + 1).replace(/\./g, '');
      const d = cur?.decimals ?? 2;
      t = d === 0 ? t.slice(0, dot) : t.slice(0, dot + 1 + d);
    }
    setCustom(true);
    setAmountText(t.slice(0, 10));
  };

  const left = useMemo(() => (typeof page === 'object' && page ? page.messageMax - [...message].length : 0), [page, message]);

  if (page === null || page === 'missing' || page === 'failed' || !page.open) {
    const who = typeof page === 'object' && page ? page.name : login;
    return (
      <div className="tip-site tip-solo">
        <main id="content" className="tip-pay">
          {page === null ? (
            <div className="tip-pay-inner" role="status" aria-label="Loading"><SkelRows n={4} tile={false} /></div>
          ) : (
            <div className="tip-pay-inner tip-done">
              <span className="tip-done-icon quiet"><Icon id={page === 'failed' ? 'warning' : 'tip'} /></span>
              <h1>{page === 'failed' ? 'Something went wrong' : 'No tips here yet'}</h1>
              <p>{page === 'failed' ? 'Moomu could not be reached. Refresh to try again.' : `${who} is not taking tips right now, or the link is mistyped.`}</p>
              <p className="tip-fine"><Link className="tip-brand" href="/" aria-label="Moomu"><Logo small /></Link></p>
            </div>
          )}
        </main>
      </div>
    );
  }

  const look = page.look;
  const file = (id?: string) => (id && page.key ? mediaUrl(page.key, id) : '');
  const avatar = file(look?.avatar) || page.avatar;
  const banner = look?.banner === 'none' ? '' : file(look?.banner) || page.banner || '';
  const bg = file(look?.background);
  const bgColor = typeof look?.bgColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(look.bgColor) ? look.bgColor : '';
  const backdrop: CSSProperties = {};
  if (bgColor) backdrop.backgroundColor = bgColor;
  if (bg) {
    backdrop.backgroundImage = `url("${bg}")`;
    if (look?.bgTile) {
      const size = finite(look.tileSize, 128);
      backdrop.backgroundRepeat = 'repeat';
      backdrop.backgroundSize = `${size}px ${size}px`;
      backdrop.backgroundPosition = 'center top';
    } else {
      backdrop.backgroundRepeat = 'no-repeat';
      backdrop.backgroundSize = 'cover';
      backdrop.backgroundPosition = 'center';
    }
  }
  // The streamer's own background: the panels on it sit on paper so the text
  // reads whatever the picture is.
  const own = !!(bg || bgColor);

  const chips = cur?.suggested ?? [];
  // Clips a tip in this currency can play, with the least tip for each.
  const offers = typeof page === 'object' && page && cur
    ? (page.clips ?? []).map((name, i) => ({ name, min: cur.clips?.[i] ?? 0 })).filter((o) => o.min > 0)
    : [];
  const picked = chips.includes(amount) && !custom;
  const other = custom || (!picked && amountText !== '');
  const top = page.top ?? [];
  const best = top[0]?.amount || 1;
  const s = sign(currency);
  const outside = minor > 0 && !!cur && (amount < cur.min || amount > cur.max);

  return (
    <div className={own ? 'tip-site own' : 'tip-site'}>
      <div className="tip-backdrop" style={backdrop} aria-hidden="true" />

      <header className="tip-who">
        <div className="tip-panel">
          {banner && <div className="tip-banner" style={{ backgroundImage: `url("${banner}")` }} />}
          <div className="tip-id">
            <Avatar name={page.name} url={avatar} large />
            <div className="tip-id-text">
              <p className="tip-kicker">Send a tip to</p>
              <h1>{page.name}</h1>
              <a href={`https://twitch.tv/${page.login}`} target="_blank" rel="noreferrer"><Icon id="twitch" />twitch.tv/{page.login}</a>
            </div>
          </div>
          {page.note && <p className="tip-note">{page.note}</p>}
        </div>
      </header>

      <main id="content" className="tip-pay" aria-label={`Tip ${page.name}`}>
        <div className="tip-pay-inner">
          {done === 'paid' ? (
            <div className="tip-done" role="status">
              <span className="tip-done-icon"><Icon id="check" /></span>
              <h2>Thank you</h2>
              <p>Your tip to {page.name} went through and will show on stream soon.</p>
            </div>
          ) : done === 'pending' ? (
            <div className="tip-done" role="status">
              <span className="tip-spinner" aria-hidden="true" />
              <h2>Confirming your payment</h2>
              <p>This can take a moment. Keep this page open.</p>
            </div>
          ) : (
            <form className="tip-form" onSubmit={(e) => { e.preventDefault(); void pay(); }}>
              {page.testMode && <p className="tip-test"><Icon id="info" />Test mode. Use a Stripe test card, no real money moves.</p>}

              <fieldset className="tip-amount">
                <div className="tip-amount-head">
                  <legend>Amount</legend>
                  {page.currencies.length > 1 && (
                    <Select className="sm tip-currency" label="Currency" value={currency} onChange={(code) => {
                      setCurrency(code);
                      setCustom(false);
                      setAmountText(pickFor(page.currencies.find((c) => c.code === code)));
                    }} options={page.currencies.map((c) => ({ value: c.code, label: c.code }))} />
                  )}
                </div>
                <label className="tip-figure" aria-invalid={outside || undefined}>
                  {s.before && <span className="tip-figure-sign" aria-hidden="true">{s.text}</span>}
                  <span className="tip-figure-grow" data-value={amountText || '0'}>
                    <input ref={figure} type="text" inputMode="decimal" autoComplete="off" placeholder="0" size={1}
                      aria-label={`Your tip in ${currency}`} aria-describedby="tip-range" aria-invalid={outside || undefined}
                      value={amountText} onChange={(e) => typeAmount(e.target.value)} required />
                  </span>
                  {!s.before && <span className="tip-figure-sign" aria-hidden="true">{s.text}</span>}
                </label>
                {chips.length > 0 && <div className="tip-keys" role="group" aria-label="Pick an amount"
                  style={{ ['--cols' as string]: chips.length + 1 <= 4 ? chips.length + 1 : Math.ceil((chips.length + 1) / 2) }}>
                  {chips.map((v) => (
                    <button key={v} type="button" className="tip-key" aria-pressed={picked && amount === v}
                      onClick={() => { setCustom(false); setAmountText(String(v)); }}>{short(v, currency)}</button>
                  ))}
                  <button type="button" className="tip-key" aria-pressed={other}
                    onClick={() => { setCustom(true); setAmountText(''); figure.current?.focus(); }}>Other</button>
                </div>}
                {cur && <p id="tip-range" className={outside ? 'tip-hint bad' : 'tip-hint'}>From {short(cur.min, currency)} to {short(cur.max, currency)}</p>}
              </fieldset>

              <label className="field">
                <span>Name</span>
                <input className="input" maxLength={page.nameMax} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" placeholder="Shown on stream" required />
              </label>
              <label className="field">
                <span>Message <em>Optional</em></span>
                <span className="tip-message">
                  <textarea className="input" rows={3} maxLength={page.messageMax} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Say something nice" />
                  <span className="tip-count" aria-hidden="true">{left}</span>
                </span>
              </label>

              {cur && (cur.video || offers.length > 0) && (
                <div className="tip-extras">
                  {cur.video && (
                    <label className="field">
                      <span>YouTube video <em>{`Optional, with a tip of ${short(cur.video, currency)} or more`}</em></span>
                      <input className="input" type="url" inputMode="url" maxLength={200} value={video} onChange={(e) => setVideo(e.target.value)} placeholder="Plays on stream" />
                    </label>
                  )}
                  {offers.length > 0 && (
                    <div className="field">
                      <span>Play a clip <em>Optional</em></span>
                      <Select className="tip-clip" label="Play a clip" value={clip} onChange={setClip}
                        options={[{ value: '', label: 'No clip' }, ...offers.map((o) => ({ value: o.name, label: `${o.name}, ${short(o.min, currency)} or more` }))]} />
                    </div>
                  )}
                </div>
              )}

              <div className="tip-method">
                <div className="tip-stripe" ref={mount} />
                {!ready && !error && <SkelRows n={2} tile={false} />}
              </div>

              <label className="tip-agree">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                <span>This tip is a gift and is not refundable.</span>
              </label>
              {error && <p className="tip-error" role="alert"><Icon id="warning" />{error}</p>}
              <button className="tip-submit" type="submit" disabled={busy || !ready}>
                <Icon id="lock" />
                {busy ? 'Working' : minor > 0 ? `Tip ${short(amount, currency)}` : 'Tip'}
              </button>
              <p className="tip-fine"><span>Secure payment by Stripe</span><span aria-hidden="true">·</span><span>Page by <Link className="tip-brand" href="/" aria-label="Moomu"><Logo small /></Link></span></p>
            </form>
          )}
        </div>
      </main>

      <aside className="tip-board" aria-labelledby="tip-board-h">
        <div className="tip-panel">
          <div className="tip-board-head">
            <h2 id="tip-board-h">Top tippers</h2>
            <span>Last 7 days</span>
          </div>
          {top.length === 0 ? (
            <p className="tip-board-empty">No tips this week yet. Yours could be first.</p>
          ) : (
            <ol className="tip-board-list">
              {top.map((t, i) => (
                <li key={i} className={i === 0 ? 'first' : undefined} style={{ ['--share' as string]: `${Math.max(6, Math.round((t.amount / best) * 100))}%` }}>
                  <span className="tip-rank">{i + 1}</span>
                  <span className="tip-board-who">
                    <span className="tip-board-name">{t.name}</span>
                    <span className="tip-board-bar" aria-hidden="true"><i /></span>
                  </span>
                  <span className="tip-board-amt">{short(t.amount, page.baseCurrency)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </aside>
    </div>
  );
}
