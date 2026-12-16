import { Loader } from '@/components/motion/loader';
import { useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { ArrowUpRight } from 'lucide-react';
import { loadConnectAndInitialize, type AppearanceOptions, type StripeConnectInstance } from '@stripe/connect-js/pure';
import { Button } from '@/components/motion/button/base';
import { Problem, registerConnectLogout } from '@/app/api';
import { useChannel } from '../channel';
import type { StripeAccount } from './types';

type Surface = 'payouts' | 'payments' | 'payment-details' | 'account-management';
interface Session { publishableKey: string; clientSecret: string }

function appearance(host: HTMLElement): AppearanceOptions {
  const css = getComputedStyle(host);
  const token = (name: string) => css.getPropertyValue('--' + name).trim();
  const dark = document.documentElement.classList.contains('dark');
  return {
    overlays: 'drawer',
    variables: {
      fontFamily: 'Inter, system-ui, sans-serif', fontSizeBase: '15px', borderRadius: '9px',
      colorBackground: token('background'), colorText: token('foreground'),
      colorPrimary: token('brand-ink'), colorSecondaryText: token('muted-foreground'),
      colorDanger: token('danger'), colorBorder: dark ? '#343434' : '#dedede',
      buttonPrimaryColorBackground: token('primary'), buttonPrimaryColorText: token('primary-foreground'),
      buttonSecondaryColorBackground: token('card'), buttonSecondaryColorText: token('foreground'),
      overlayBorderRadius: '14px', overlayZIndex: 1000, overlayBackdropColor: 'rgba(5,7,18,0.55)',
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
      element.setOnLoadError(() => {
        clearTimeout(timer);
        fail('Stripe couldn’t open this section. Allow Stripe sign-in popups and try again.');
      });
      node.replaceChildren(element);
    }
    void mount().catch(e => {
      clearTimeout(timer);
      fail(e instanceof Problem ? e.message : 'Couldn’t load Stripe. Check your connection and try again.');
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

  return <div className="tips-connect-panel" data-detail={surface === 'payment-details'}>
    {(loading || error) && <div className="tips-connect-status" role={error ? 'alert' : 'status'}>
      {loading && <Loader variant="ascii" size={22} label="Connecting to Stripe" />}
      <span>{error || 'Connecting to Stripe…'}</span>
      {error && <>
        <Button variant="secondary" onClick={() => retry(n => n + 1)}>Try again</Button>
        <a className="tips-external" href={fallback} target="_blank" rel="noreferrer">Open in Stripe <ArrowUpRight aria-hidden /></a>
      </>}
      {close && <Button variant="ghost" onClick={close}>Close</Button>}
    </div>}
    <div ref={host} />
  </div>;
}
