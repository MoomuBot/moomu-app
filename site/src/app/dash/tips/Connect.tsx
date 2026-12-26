import { Loader } from '@/components/motion/loader';
import { useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { ArrowUpRight, CircleAlert } from 'lucide-react';
import { loadConnectAndInitialize, type AppearanceOptions, type StripeConnectInstance } from '@stripe/connect-js/pure';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Card } from '@/components/motion/card';
import { Problem, registerConnectLogout } from '@/app/api';
import { stripeFonts } from '@/app/typography';
import { useChannel } from '../channel';
import type { StripeAccount } from './types';

type Surface = 'payouts' | 'payments' | 'payment-details' | 'account-management';
interface Session { publishableKey: string; clientSecret: string }

const unavailable: Record<Surface, string> = {
  payouts: 'Balance unavailable in Moomu',
  'account-management': 'Account details unavailable in Moomu',
  payments: 'Payment history unavailable in Moomu',
  'payment-details': 'Payment details unavailable in Moomu',
};

function appearance(host: HTMLElement): AppearanceOptions {
  const css = getComputedStyle(host);
  // Connect accepts RGB, hex and HSL. Resolve the site's OKLCH colors in
  // sRGB and composite translucent borders over the actual panel color.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const surface = css.getPropertyValue('--card').trim();
  const token = (name: string) => {
    const value = css.getPropertyValue('--' + name).trim();
    if (!value || !ctx || !CSS.supports('color', value)) return undefined;
    ctx.fillStyle = surface;
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    try {
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    } catch {
      // Some browser privacy settings disable canvas reads.
      return value.startsWith('#') ? value : undefined;
    }
  };
  const border = token('border-strong');
  const primary = token('primary');
  const foreground = token('foreground');
  return {
    overlays: 'drawer',
    variables: {
      fontFamily: css.fontFamily, fontSizeBase: '14px', borderRadius: '8px',
      colorBackground: token('card'), colorText: foreground,
      colorPrimary: token('brand-ink'), colorSecondaryText: token('muted-foreground'),
      colorDanger: token('danger'), colorBorder: border,
      buttonLabelFontSize: '14px', buttonPaddingX: '14px', buttonPaddingY: '10px',
      buttonPrimaryColorBackground: primary, buttonPrimaryColorBorder: token('brand-ink'), buttonPrimaryColorText: token('primary-foreground'),
      buttonSecondaryColorBackground: token('background'), buttonSecondaryColorBorder: border, buttonSecondaryColorText: foreground,
      overlayBorderRadius: '12px', overlayZIndex: 1000, overlayBackdropColor: 'rgba(0,0,0,0.55)',
    },
  };
}

/** Connect.js handles authentication, bank details and all money movement.
 * Keep the component mounted across payment polling and theme changes. */
export function Connect({ account, surface, payment, fallback, close }: {
  account: StripeAccount; surface: Surface; payment?: string; fallback: string; close?: () => void;
}) {
  const { api } = useChannel();
  const { resolvedTheme } = useTheme();
  const host = useRef<HTMLDivElement>(null);
  const active = useRef<StripeConnectInstance | null>(null);
  const onClose = useRef(close);
  onClose.current = close;
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const node = host.current!;
    let disposed = false;
    setLoading(true);
    setError('');
    function fail(message: string) {
      if (disposed) return;
      setLoading(false);
      setError(message);
    }
    const timer = setTimeout(() => fail('Stripe is taking longer than expected. Check whether your browser blocked the connection.'), 22000);
    const session = async () => {
      if (disposed) throw new Error('Closed');
      const response = await api.post<Session>('tips/stripe-session', {
        surface, reviewedAccount: account.id, testMode: account.testMode,
      });
      if (disposed) throw new Error('Closed');
      return response;
    };
    async function mount() {
      const first = await session();
      if (disposed) return;
      const key = first.publishableKey;
      const instance = loadConnectAndInitialize({
        publishableKey: key,
        fonts: stripeFonts(),
        appearance: appearance(node),
        fetchClientSecret: async () => {
          if (disposed) throw new Error('Closed');
          // A Stripe client secret is single-use, including after a refresh.
          if (first.clientSecret) {
            const secret = first.clientSecret;
            first.clientSecret = '';
            return secret;
          }
          const fresh = await session();
          if (fresh.publishableKey !== key) throw new Error('Account changed');
          return fresh.clientSecret;
        },
      });
      active.current = instance;
      registerConnectLogout(() => instance.logout());
      const detail = surface === 'payment-details' ? instance.create('payment-details') : null;
      if (detail) {
        detail.setPayment(payment);
        detail.setOnClose(() => { if (!disposed) onClose.current?.(); });
      }
      const element = detail ?? instance.create(surface);
      element.setOnLoaderStart(() => {
        clearTimeout(timer);
        if (!disposed) { setLoading(false); setError(''); }
      });
      element.setOnLoadError(({ error }) => {
        clearTimeout(timer);
        if (error.type === 'authentication_error') fail('Allow Stripe sign-in popups, then try again.');
        else if (error.type === 'rate_limit_error') fail('Stripe is busy. Try again in a minute.');
        else if (error.type === 'api_connection_error') fail('Check your connection and try again.');
        else fail('Try again or open this section directly in Stripe.');
      });
      node.replaceChildren(element);
    }
    void mount().catch(e => {
      clearTimeout(timer);
      if (e instanceof Problem && e.status === 403 && e.message.includes('Stripe')) {
        fail('Stripe denied access to this view. You can open it directly in Stripe.');
      } else fail(e instanceof Problem ? e.message : 'Couldn’t load Stripe. Check your connection and try again.');
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      node.replaceChildren();
      active.current = null;
    };
  }, [api, account.id, account.testMode, attempt, payment, surface]);
  useEffect(() => {
    if (host.current) active.current?.update({ appearance: appearance(host.current) });
  }, [resolvedTheme]);

  const detail = surface === 'payment-details';
  const Panel = detail ? 'div' : Card;
  return <Panel className="tips-connect-panel" data-detail={detail}>
    {loading && <div className="tips-connect-status tips-connect-loading">
      <Loader variant="ascii" size={22} label="Connecting to Stripe" />
      {close && <Button variant="ghost" onClick={close}>Close</Button>}
    </div>}
    {error && <div className="tips-connect-status">
      <div className="tips-connect-error" role="alert">
        <CircleAlert className="size-4 text-warning" aria-hidden />
        <div><strong>{unavailable[surface]}</strong><p>{error}</p></div>
      </div>
      <div className="tips-actions">
        {close && <Button variant="ghost" onClick={close}>Close</Button>}
        <Button variant="secondary" onClick={() => retry(n => n + 1)}>Try again</Button>
        <ButtonLink href={fallback} target="_blank" rel="noreferrer">
          Open in Stripe <ArrowUpRight className="size-4" aria-hidden />
        </ButtonLink>
      </div>
    </div>}
    <div ref={host} />
  </Panel>;
}
