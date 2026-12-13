// The public tip page at /tip/{login}. The money goes straight to the
// streamer's Stripe account: the server makes the charge, this page collects
// the amount, the name and message, and Stripe's own payment form.
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { call } from '@/app/api';
import { Wordmark } from '@/app/brand/logo';
import { Choice } from '@/app/dash/kit';
import { A } from '@/app/router';
import { Amounts, short, TipCard } from '@/app/tip/TipCard';
import { Notice } from '@/app/ui/notice';
import { Button } from '@/components/motion/button/base';
import { Checkbox } from '@/components/motion/checkbox';
import { Input } from '@/components/motion/input';
import { Loader } from '@/components/motion/loader';
import { cn } from '@/lib/utils';

interface Currency { code: string; decimals: number; min: number; max: number; suggested: number[]; video?: number | null; clips?: number[] }
interface Look { avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number }
interface Page {
  open: boolean; account: string | null; currency: string; baseCurrency: string; currencies: Currency[];
  excluded: string[]; order: string[]; messageMax: number; nameMax: number; note: string;
  login: string; name: string; avatar: string; publishableKey?: string; testMode?: boolean;
  top?: { name: string; amount: number }[]; key?: string; banner?: string; look?: Look; clips?: string[];
}

const enc = encodeURIComponent;
const finite = (n: unknown, fallback: number) => (typeof n === 'number' && Number.isFinite(n) ? n : fallback);
const strings = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []);

/** The page as sent, made safe to draw even when a field is missing. */
function tidy(p: Page): Page {
  const currencies = (Array.isArray(p.currencies) ? p.currencies : []).filter((c) => c && typeof c.code === 'string' && c.code).map((c) => {
    const min = finite(c.min, 1);
    return {
      code: c.code, decimals: finite(c.decimals, 2), min, max: Math.max(min, finite(c.max, 1000)),
      suggested: (Array.isArray(c.suggested) ? c.suggested : []).filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0),
      video: typeof c.video === 'number' && c.video > 0 ? c.video : null,
      clips: (Array.isArray(c.clips) ? c.clips : []).map((n) => finite(n, 0)),
    };
  });
  const currency = currencies.some((c) => c.code === p.currency) ? p.currency : currencies[0]?.code ?? 'USD';
  return {
    ...p, open: !!p.open && currencies.length > 0, name: p.name || p.login, currency, currencies,
    baseCurrency: typeof p.baseCurrency === 'string' && p.baseCurrency ? p.baseCurrency : currency,
    excluded: strings(p.excluded), order: strings(p.order), messageMax: finite(p.messageMax, 300), nameMax: finite(p.nameMax, 40),
    note: typeof p.note === 'string' ? p.note : '', clips: strings(p.clips),
    top: (Array.isArray(p.top) ? p.top : []).filter((t) => t && typeof t.name === 'string' && Number.isFinite(t.amount)),
    look: p.look && typeof p.look === 'object' ? p.look : undefined,
  };
}

const pickFor = (c?: Currency) => (c?.suggested.length ? String(c.suggested[Math.min(1, c.suggested.length - 1)]) : '');

// Stripe.js, loaded once and only on this page.
type StripeJs = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let stripeScript: Promise<void> | null = null;
function loadStripe(): Promise<void> {
  if ((window as any).Stripe) return Promise.resolve(); // eslint-disable-line @typescript-eslint/no-explicit-any
  stripeScript ??= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'https://js.stripe.com/v3/';
    s.onload = () => ok();
    s.onerror = () => { stripeScript = null; fail(new Error('Stripe could not load')); };
    document.head.appendChild(s);
  });
  return stripeScript;
}

/** Stripe's form in moomu's colours and typeface, for the theme on screen. */
function appearance(dark: boolean) {
  const ink = dark ? '#ffffff' : '#000000';
  const paper = dark ? '#101211' : '#ffffff';
  return {
    theme: dark ? 'night' : 'stripe',
    variables: {
      colorPrimary: '#1129d3', colorBackground: paper, colorText: ink, colorTextSecondary: dark ? '#a9b0ab' : '#4f5752',
      colorDanger: dark ? '#ff6b5e' : '#c4261d', borderRadius: '16px', spacingUnit: '4px', fontSizeBase: '16px',
      fontFamily: '"Plus Jakarta Sans", ui-sans-serif, sans-serif',
    },
    rules: {
      '.Tab': { boxShadow: 'none' },
      '.Tab--selected': { backgroundColor: ink, color: paper, borderColor: ink, boxShadow: 'none' },
      '.TabIcon--selected': { fill: paper },
      '.TabLabel--selected': { color: paper },
      '.Label': { fontWeight: '600' },
    },
  };
}
const fonts = () => [{ family: 'Plus Jakarta Sans', weight: '200 800', src: `url(${location.origin}/fonts/plus-jakarta-sans-latin-wght.woff2)` }];

/** Where the currency's sign goes: before the number (US$) or after it (12 €). */
function sign(currency: string) {
  try {
    const parts = new Intl.NumberFormat(undefined, { style: 'currency', currency }).formatToParts(1);
    const at = parts.findIndex((p) => p.type === 'currency');
    return { text: at >= 0 ? parts[at].value : currency, before: at < parts.findIndex((p) => p.type === 'integer') };
  } catch {
    return { text: currency, before: false };
  }
}

export function Tip({ login }: { login: string }) {
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const [page, setPage] = useState<Page | null | 'missing' | 'failed'>(null);
  const [currency, setCurrency] = useState('USD');
  const [amountText, setAmountText] = useState('');
  const [custom, setCustom] = useState(false);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [video, setVideo] = useState('');
  const [clip, setClip] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'pending' | 'paid' | null>(null);
  const [formReady, setFormReady] = useState(false);
  const stripe = useRef<StripeJs>(null);
  const elements = useRef<StripeJs>(null);
  const mount = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLInputElement>(null);

  useEffect(() => {
    call<Page>('GET', `/v1/public/${enc(login)}/tip`).then((raw) => {
      const p = tidy(raw);
      setPage(p);
      setCurrency(p.currency);
      setAmountText(pickFor(p.currencies.find((c) => c.code === p.currency)));
      document.title = `Tip ${p.name} · moomu`;
    }, (x) => { setPage(x?.status === 404 ? 'missing' : 'failed'); document.title = 'Tip · moomu'; });
  }, [login]);

  const p = typeof page === 'object' && page ? page : null;
  const cur = p?.currencies.find((c) => c.code === currency);
  const amount = Number(amountText);
  const minor = Number.isFinite(amount) && amount > 0 ? Math.round(amount * 10 ** (cur?.decimals ?? 2)) : 0;

  const follow = (id: string) => {
    setDone('pending');
    let tries = 0;
    const tick = () => {
      call<{ status: string; note?: string }>('GET', `/v1/public/${enc(login)}/tip/${enc(id)}`).then((s) => {
        if (s.status === 'paid') setDone('paid');
        else if (s.status === 'failed' || s.status === 'closed') { setDone(null); setError(s.note || 'The payment didn’t go through, and nothing was charged.'); }
        else if (++tries < 40) setTimeout(tick, 2500);
      }, () => { if (++tries < 40) setTimeout(tick, 4000); });
    };
    tick();
  };

  // Back from a bank or wallet page: follow the tip it paid.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('tip');
    if (id && id.startsWith('tip_')) follow(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!p?.open || !p.publishableKey || !p.account || !cur || elements.current) return;
    let gone = false;
    loadStripe().then(() => {
      if (gone || !mount.current) return;
      stripe.current = (window as any).Stripe(p.publishableKey, { stripeAccount: p.account }); // eslint-disable-line @typescript-eslint/no-explicit-any
      elements.current = stripe.current.elements({
        mode: 'payment', amount: Math.max(minor, 1), currency: currency.toLowerCase(),
        // Must match the charge: automatic methods minus the excluded ones.
        excludedPaymentMethodTypes: p.excluded, appearance: appearance(dark), fonts: fonts(),
      });
      const form = elements.current.create('payment', { layout: { type: 'tabs' }, paymentMethodOrder: p.order, wallets: { applePay: 'auto', googlePay: 'auto' } });
      form.on('ready', () => setFormReady(true));
      form.mount(mount.current);
    }, () => setError('The payment form didn’t load. Turn off any blocker for js.stripe.com and refresh.'));
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p, !!cur]);

  useEffect(() => { elements.current?.update({ appearance: appearance(dark) }); }, [dark]);
  useEffect(() => {
    if (elements.current && minor > 0) elements.current.update({ amount: minor, currency: currency.toLowerCase() });
  }, [minor, currency]);

  const left = useMemo(() => (p ? p.messageMax - [...message].length : 0), [p, message]);

  if (!p || !p.open) {
    return (
      <Shell>
        <div className="flex w-full max-w-md flex-col gap-2 rounded-3xl bg-card p-8">
          {page === null ? <div className="grid min-h-32 place-items-center"><Loader variant="dots" label="Loading the tip page" /></div> : <>
            <h1 className="text-3xl font-extrabold tracking-[-0.03em]">{page === 'failed' ? 'This page didn’t load' : 'No tips here'}</h1>
            <p className="text-base leading-7 text-muted-foreground">
              {page === 'failed' ? 'We couldn’t reach moomu. Refresh to try again.' : `${p?.name ?? login} isn’t taking tips right now, or the link has a typo.`}
            </p>
          </>}
        </div>
      </Shell>
    );
  }

  const file = (id?: string) => (id && p.key ? `/media/${p.key}/${enc(id)}` : '');
  const look = p.look;
  const avatar = file(look?.avatar) || p.avatar;
  const banner = look?.banner === 'none' ? '' : file(look?.banner) || p.banner || '';
  const bg = file(look?.background);
  const bgColor = look && /^#[0-9a-f]{3,8}$/i.test(look.bgColor ?? '') ? look.bgColor : '';
  const back: CSSProperties = { backgroundColor: bgColor || undefined };
  if (bg) {
    back.backgroundImage = `url("${bg}")`;
    back.backgroundRepeat = look?.bgTile ? 'repeat' : 'no-repeat';
    back.backgroundSize = look?.bgTile ? `${finite(look.tileSize, 128)}px` : 'cover';
    back.backgroundPosition = look?.bgTile ? 'center top' : 'center';
  }

  const chips = cur?.suggested ?? [];
  const picked = !custom && chips.includes(amount) ? amount : amountText === '' && !custom ? null : 'other';
  const offers = cur ? (p.clips ?? []).map((n, i) => ({ name: n, min: cur.clips?.[i] ?? 0 })).filter((o) => o.min > 0) : [];
  const outside = minor > 0 && !!cur && (amount < cur.min || amount > cur.max);
  const s = sign(currency);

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

  const pay = async () => {
    if (!cur || !stripe.current || !elements.current) return;
    setError(null);
    if (!(minor > 0) || amount < cur.min || amount > cur.max) return setError(`Tips here are ${short(cur.min, currency)} to ${short(cur.max, currency)}.`);
    if (video.trim() && cur.video && amount < cur.video) return setError(`A video needs a tip of ${short(cur.video, currency)} or more.`);
    const clipMin = offers.find((o) => o.name === clip)?.min ?? 0;
    if (clip && amount < clipMin) return setError(`That clip needs a tip of ${short(clipMin, currency)} or more.`);
    if (!name.trim()) return setError('Add a name to show with your tip.');
    if (!agreed) return setError('Tick the box to confirm the tip is a gift.');
    setBusy(true);
    try {
      const submitted = await elements.current.submit();
      if (submitted.error) return setError(submitted.error.message);
      const { error: e, confirmationToken } = await stripe.current.createConfirmationToken({
        elements: elements.current, params: { return_url: `${location.origin}/tip/${login}` },
      });
      if (e) return setError(e.message);
      const media = video.trim() || clip ? { video: video.trim(), clip } : undefined;
      const res = await call<{ id: string; status: string; clientSecret?: string }>('POST', `/v1/public/${enc(login)}/tip`,
        { amount, currency, name, message, agreed, confirmationToken: confirmationToken.id, media });
      history.replaceState(null, '', `${location.pathname}?tip=${res.id}`);
      if (res.status === 'requires_action' && res.clientSecret) {
        const next = await stripe.current.handleNextAction({ clientSecret: res.clientSecret });
        if (next.error) return setError(next.error.message);
      }
      follow(res.id);
    } catch (x) {
      setError(x instanceof Error ? x.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const top = p.top ?? [];

  return (
    <Shell style={back}>
      <div className="flex w-full max-w-[28rem] flex-col gap-4 lg:max-w-4xl lg:flex-row lg:items-start lg:justify-center">
        <TipCard name={p.name} avatar={avatar} banner={banner || undefined} note={p.note} className="lg:max-w-[28rem] lg:flex-none">
          {done === 'paid' ? (
            <div role="status" className="flex flex-col gap-2 rounded-2xl bg-mist p-6 dark:bg-muted">
              <h2 className="text-2xl font-bold">Thank you</h2>
              <p className="leading-6">Your tip to {p.name} went through and shows on stream soon.</p>
            </div>
          ) : done === 'pending' ? (
            <div role="status" className="flex items-center gap-4 rounded-2xl bg-mist p-6 dark:bg-muted">
              <Loader variant="spinner" size={24} label="Confirming" />
              <p className="leading-6">Confirming your payment. Keep this page open.</p>
            </div>
          ) : (
            <form className="flex flex-col gap-6" onSubmit={(e) => { e.preventDefault(); void pay(); }}>
              {p.testMode && <Notice>Test mode: use a Stripe test card. No real money moves.</Notice>}
              <fieldset className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-4">
                  <legend className="text-sm font-semibold">Amount</legend>
                  {p.currencies.length > 1 && (
                    <Choice label="Currency" value={currency} className="w-28"
                      options={p.currencies.map((c) => ({ value: c.code, label: c.code }))}
                      onChange={(code) => { setCurrency(code); setCustom(false); setAmountText(pickFor(p.currencies.find((c) => c.code === code))); }} />
                  )}
                </div>
                <label className={cn('flex items-baseline justify-center gap-1 rounded-3xl bg-blue px-4 py-6 text-white', outside && 'ring-2 ring-danger')}>
                  {s.before && <span aria-hidden="true" className="text-3xl font-bold text-white/80">{s.text}</span>}
                  <input ref={figure} type="text" inputMode="decimal" autoComplete="off" placeholder="0" required
                    aria-label={`Your tip in ${currency}`} aria-describedby="tip-range" aria-invalid={outside || undefined}
                    value={amountText} onChange={(e) => typeAmount(e.target.value)}
                    style={{ width: `${Math.max(1, amountText.length || 1) + 0.5}ch` }}
                    className="min-w-0 bg-transparent text-center text-6xl font-extrabold tabular-nums tracking-[-0.04em] text-white outline-none placeholder:text-white/50" />
                  {!s.before && <span aria-hidden="true" className="text-3xl font-bold text-white/80">{s.text}</span>}
                </label>
                {chips.length > 0 && (
                  <Amounts amounts={chips} currency={currency} value={picked}
                    onPick={(v) => { if (v === 'other') { setCustom(true); setAmountText(''); figure.current?.focus(); } else { setCustom(false); setAmountText(String(v)); } }} />
                )}
                {cur && <p id="tip-range" className={cn('text-sm', outside ? 'font-semibold text-danger' : 'text-muted-foreground')}>From {short(cur.min, currency)} to {short(cur.max, currency)}</p>}
              </fieldset>

              <Input label="Name" value={name} onChange={setName} maxLength={p.nameMax} autoComplete="nickname" placeholder="Shown on stream" required />
              <label className="flex flex-col gap-2">
                <span className="flex justify-between text-sm font-semibold">Message <span className="font-normal text-muted-foreground" aria-hidden="true">{left}</span></span>
                <textarea rows={3} maxLength={p.messageMax} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Optional"
                  className="w-full resize-y rounded-2xl border border-border bg-transparent px-4 py-3 text-base leading-6 outline-none focus:border-foreground/40 focus:ring-2 focus:ring-ring/40" />
              </label>
              {cur?.video && (
                <Input label={`YouTube video, with ${short(cur.video, currency)} or more`} type="url" inputMode="url" maxLength={200}
                  value={video} onChange={setVideo} placeholder="Optional. Plays on stream" />
              )}
              {offers.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-sm font-semibold">Play a clip</span>
                  <Choice label="Play a clip" value={clip} className="w-full" onChange={setClip}
                    options={[{ value: '', label: 'No clip' }, ...offers.map((o) => ({ value: o.name, label: `${o.name}, ${short(o.min, currency)} or more` }))]} />
                </div>
              )}

              <div ref={mount} className={cn(!formReady && 'min-h-24')} />
              {!formReady && !error && <Loader variant="dots" label="Loading the payment form" />}

              <Checkbox checked={agreed} onCheckedChange={setAgreed} label="This tip is a gift and can’t be refunded." />
              {error && <Notice tone="error">{error}</Notice>}
              <Button type="submit" size="lg" className="min-h-12 w-full" disabled={busy || !formReady}>
                {busy ? 'Working' : minor > 0 ? `Tip ${short(amount, currency)}` : 'Tip'}
              </Button>
              <p className="text-center text-xs text-muted-foreground">Payments by Stripe. The money goes to {p.name}.</p>
            </form>
          )}
        </TipCard>

        <aside aria-labelledby="tip-top" className="flex w-full flex-col gap-4 rounded-3xl bg-card p-6 lg:max-w-sm">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="tip-top" className="text-lg font-bold">Top tippers</h2>
            <span className="text-sm text-muted-foreground">Last 7 days</span>
          </div>
          {top.length ? (
            <ol className="flex flex-col">
              {top.map((t, i) => (
                <li key={`${t.name}-${i}`} className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-2 py-2">
                  <span className={cn('text-right font-extrabold tabular-nums text-blue dark:text-brand-ink', i < 3 ? 'text-2xl' : 'text-lg opacity-70')}>{i + 1}</span>
                  <span className="truncate font-semibold">{t.name}</span>
                  <span className="font-mono text-sm tabular-nums">{short(t.amount, p.baseCurrency)}</span>
                </li>
              ))}
            </ol>
          ) : <p className="text-sm leading-6 text-muted-foreground">No tips this week yet.</p>}
        </aside>
      </div>
    </Shell>
  );
}

/** The tip page's own frame: the streamer's background, the card, and a small moomu mark. */
function Shell({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div className="flex min-h-dvh flex-col items-center gap-8 bg-background bg-cover px-4 py-8 text-foreground sm:py-16" style={style}>
      <main id="content" className="flex w-full flex-1 justify-center">{children}</main>
      <A href="/" aria-label="Made with moomu" className="inline-flex min-h-11 items-center gap-2 rounded-full bg-card px-4 text-xs font-semibold text-muted-foreground">
        Made with <Wordmark className="h-4 w-auto text-blue dark:text-white" title="moomu" />
      </A>
    </div>
  );
}
