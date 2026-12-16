import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { A, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { Setting, Settings } from '../kit';
import { Section } from '../page';
import { Confirm } from './Confirm';
import { RegionPicker } from './RegionPicker';
import { countryName, type TipsView } from './types';

export function ready(v: TipsView) {
  return !!(v.platformReady && v.account?.chargesEnabled && v.account.payoutsEnabled
    && v.account.testMode != null && v.account.testMode === v.testMode);
}

export function Stripe({ view, reload, locked }: { view: TipsView; reload: () => void; locked: boolean }) {
  const { api } = useChannel();
  const toast = useToast();
  const [country, choose] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const { account, platformReady, testMode } = view;
  const wrongMode = account?.testMode != null && account.testMode !== testMode;
  const verified = account && account.testMode != null && !wrongMode;
  const expired = useQuery().get('stripe') === 'again';
  const unknown = account && account.testMode == null;
  const needs = verified ? account.needs?.length ? account.needs : account.reasons : null;

  async function connect() {
    if (busy || locked) return;
    setBusy(true);
    setError('');
    try {
      const reply = await api.post<{ url: string }>('tips/connect', { country: verified ? account.country : country });
      location.assign(reply.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function disconnect() {
    if (busy || locked) return;
    setBusy(true);
    try {
      await api.post('tips/disconnect');
      setConfirm(false);
      choose('');
      reload();
      toast({ title: 'Stripe disconnected' });
    } catch (e) {
      setError((e as Error).message);
      reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tips-settings">
      {!platformReady ? <Notice>Stripe setup is unavailable on Moomu. You can still customize the tip page.</Notice>
        : unknown ? <Notice>Moomu couldn’t verify this account’s Stripe mode. Refresh its status before continuing.</Notice>
        : (expired || !ready(view) || !!account?.due) &&
          <Section title={verified ? 'Finish Stripe setup' : testMode ? 'Connect a test account' : 'Connect Stripe'}>
            {expired && <Notice>The Stripe setup link expired. Continue here to get a fresh link.</Notice>}
            {wrongMode && <Notice>The previous account belongs to {account.testMode ? 'test' : 'live'} mode. Set up a separate {testMode ? 'test' : 'live'} account to continue.</Notice>}
            {verified ? <>
              <p>Stripe needs to approve both payments and payouts. You can check requirements and finish verification in Stripe.</p>
              {!!needs?.length && <ul className="tips-needs">{needs.map((need, i) => <li key={i}>{need.replaceAll('_', ' ')}</li>)}</ul>}
            </> : <>
              <p>Choose the country where you run your business. If you stream as an individual, use your country of residence. Stripe uses this to verify your account.</p>
              <div className="tips-country">
                Account country
                <RegionPicker kind="country" codes={view.countries} value={country} disabled={busy || locked} onChange={choose} />
              </div>
              <p>Only supported creator countries appear here. Viewers in other countries can still tip with eligible payment methods.</p>
            </>}
            <div className="tips-actions">
              <Button className="min-h-11" disabled={locked || busy || (!country && !verified)} onClick={connect}>
                {busy ? 'Opening Stripe…' : 'Continue to Stripe'} <ArrowUpRight className="size-4" aria-hidden />
              </Button>
            </div>
            {error && !confirm && <Notice tone="error">{error}</Notice>}
          </Section>}
      {verified && platformReady && <Section title="Viewer payment methods"
        lead="Available cards, wallets and bank payments depend on your account, the viewer’s location, the tip amount and its currency."
        actions={<a className="tips-external" target="_blank" rel="noreferrer"
          href={'https://dashboard.stripe.com/' + (testMode ? 'test/' : '') + 'settings/payment_methods'}>
          Payment methods in Stripe <ArrowUpRight aria-hidden />
        </a>}>
        <p>Select your connected account in Stripe to review available methods and turn them on where allowed. Some require approval.</p>
        <p>Some banks take longer to confirm a payment. Alerts wait for confirmation before review or playback.</p>
      </Section>}
      {account && <Section title="Stripe account" actions={<Button className="min-h-11" variant="ghost" onClick={reload} disabled={busy}>Refresh status</Button>}>
        <Settings>
          <Setting title={countryName(account.country) + (account.testMode == null ? '' : account.testMode ? ' · Test account' : ' · Live account')}>
            <code>{account.id}</code><CopyButton value={account.id} labels={{ copy: 'Copy account ID', copied: 'Copied' }} />
          </Setting>
          {verified && platformReady && <>
            <Setting title="Card payments" desc="Stripe checks other payment methods separately.">{account.chargesEnabled ? 'Enabled' : 'Pending setup'}</Setting>
            <Setting title="Bank payouts">{account.payoutsEnabled ? 'Enabled' : 'Pending setup'}</Setting>
          </>}
          <Setting title="Account dashboard" desc="Select the matching account to manage payouts, partial refunds and disputes.">
            <a className="tips-external" target="_blank" rel="noreferrer" href={'https://dashboard.stripe.com/' + (account.testMode ? 'test/' : '')}>
              Open Stripe <ArrowUpRight aria-hidden />
            </a>
          </Setting>
          <Setting title="Disconnect account" desc="To temporarily stop new payments, pause tips instead.">
            <Button variant="ghost" className="min-h-11" disabled={busy || locked} onClick={() => { setError(''); setConfirm(true); }}>Disconnect</Button>
          </Setting>
        </Settings>
      </Section>}
      {locked && <Notice>Save or discard your settings before changing the Stripe connection.</Notice>}
      {confirm && account && <Confirm title="Disconnect Stripe?" action="Disconnect" close={() => { setError(''); setConfirm(false); }}
        busy={busy} submit={disconnect} error={error} danger>
        <p>Your tip page will stop accepting payments. Your funds and payment history stay with Stripe.</p>
        <p>Manage any remaining refunds and disputes for <code>{account.id}</code> in Stripe.</p>
      </Confirm>}
    </div>
  );
}

export function TipPageStatus({ view, locked, onToggle, accountTab }: {
  view: TipsView; locked: boolean; onToggle: () => void; accountTab: boolean;
}) {
  const { pageUrl, testMode, account } = view;
  const connected = ready(view);
  const enabled = view.settings.enabled && connected && !!pageUrl;
  const title = !view.platformReady ? 'Payments unavailable' : !account ? 'Set up tips'
    : !connected ? 'Stripe setup incomplete' : !pageUrl ? 'Choose a public handle'
    : !enabled ? 'Tips paused' : testMode ? 'Accepting test tips' : 'Accepting tips';
  const lead = !view.platformReady ? 'You can prepare your tip page while Stripe setup is unavailable.'
    : !account ? 'Connect Stripe to receive payments directly from your viewers.'
    : !connected ? 'Check your account before accepting tips.'
    : !pageUrl ? 'Your tip link uses your Moomu profile address.' : '';
  return (
    <section className="tips-page-status">
      <div>
        <h2>{title}</h2>
        {lead ? <p>{lead}</p> : pageUrl && <div className="tips-url">
          <a href={pageUrl} target="_blank" rel="noreferrer" className="tips-external">
            <span>{pageUrl.replace(/^https?:\/\//, '')}</span> <ArrowUpRight aria-hidden />
          </a>
          <CopyButton value={pageUrl} labels={{ copy: 'Copy tip link', copied: 'Copied' }} />
        </div>}
      </div>
      <div className="tips-actions">
        {view.settings.enabled && !enabled && <Button variant="secondary" className="min-h-11" disabled={locked} onClick={onToggle}>Pause tips</Button>}
        {connected && pageUrl ? <Button variant={enabled ? 'secondary' : 'primary'} disabled={locked} className="min-h-11" onClick={onToggle}>
          {enabled ? 'Pause tips' : testMode ? 'Enable test tips' : 'Enable tips'}
        </Button> : connected ? <A className="tips-external" href="/app/settings?section=profile">Edit profile</A>
          : !accountTab && view.platformReady && <A className="tips-connect" href="?tab=payouts">{account ? 'Check Stripe' : 'Connect Stripe'}</A>}
      </div>
    </section>
  );
}
