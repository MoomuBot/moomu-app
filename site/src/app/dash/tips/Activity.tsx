import { useState } from 'react';
import { ArrowUpRight, ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { Input } from '@/components/motion/input';
import { useToast } from '@/app/toasts';
import { useChannel } from '../channel';
import { Choice } from '../kit';
import { Section } from '../page';
import { Confirm } from './Confirm';
import { countryName, methodName, tipMoney, type Tip, type TipStatus, type TipsView } from './types';

type Action = 'approve' | 'hide' | 'refund' | 'block' | 'unblock';

const STATUS: Record<TipStatus, string> = {
  pending: 'Confirming', held: 'Paid', shown: 'Paid', hidden: 'Paid', failed: 'Payment failed',
  rejected: 'Refunded', refunded: 'Refunded', disputed: 'Disputed',
  refund_failed: 'Refund failed', refund_pending: 'Refund pending', partially_refunded: 'Partial refund',
};

const filters: { value: string; label: string; statuses?: TipStatus[] }[] = [
  { value: 'all', label: 'All payments' },
  { value: 'paid', label: 'Paid', statuses: ['shown', 'hidden'] },
  { value: 'pending', label: 'Pending', statuses: ['pending'] },
  { value: 'hidden', label: 'Hidden alerts', statuses: ['hidden'] },
  { value: 'refund', label: 'Refunds', statuses: ['refunded', 'rejected', 'refund_pending', 'refund_failed', 'partially_refunded'] },
  { value: 'dispute', label: 'Disputes', statuses: ['disputed'] },
  { value: 'failed', label: 'Failed payments', statuses: ['failed'] },
];

function status(t: Tip) {
  if (t.status === 'pending' && t.paymentState === 'requires_action') return 'Needs approval';
  if (t.status === 'pending' && t.paymentState === 'processing') return 'Processing';
  if (t.status === 'disputed' && t.disputeStatus) return 'Dispute · ' + t.disputeStatus.replaceAll('_', ' ');
  if (t.status === 'refund_failed' && t.refundStatus === 'canceled') return 'Refund canceled';
  if (t.status === 'refund_pending' && t.refundStatus === 'requires_action') return 'Refund needs action';
  return STATUS[t.status];
}

const when = (t: Tip) => new Date(t.paidAt ?? t.createdAt);
const clock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const date = (d: Date) => d.toDateString() === new Date().toDateString() ? clock(d)
  : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

function StripeLink({ t }: { t: Tip }) {
  const dispute = t.status === 'disputed';
  const href = 'https://dashboard.stripe.com/' + (t.test ? 'test/' : '') + (dispute ? 'disputes' : 'payments' + (t.paymentIntent ? '/' + encodeURIComponent(t.paymentIntent) : ''));
  return <a href={href} target="_blank" rel="noreferrer" className="tips-external">
    {dispute ? 'Stripe disputes' : 'Stripe payments'} <ArrowUpRight aria-hidden />
  </a>;
}

function PaymentDetails({ t, busy, act }: { t: Tip; busy: boolean; act: (a: Action) => void }) {
  const facts = [
    t.method === 'card' && t.paidAt ? (t.verified ? '3D Secure verified' : 'No 3D Secure verification') : '',
    t.country ? countryName(t.country) : '',
    t.cardCountry && t.cardCountry !== t.country ? 'Card from ' + countryName(t.cardCountry) : '',
    t.risk && 'Risk · ' + t.risk.replaceAll('_', ' '),
    t.email,
  ].filter(Boolean);
  const reference = t.paymentIntent || t.id;
  const respond = ['needs_response', 'warning_needs_response'].includes(t.disputeStatus || 'needs_response');
  return (
    <div className="tips-details">
      <p>{status(t)} · {when(t).toLocaleString()} · {t.currency}{t.test && ' · Sandbox'}</p>
      {t.status==='pending' && <p>{t.paymentState==='requires_action' ? 'The viewer must complete verification with their payment provider.' : 'Waiting for Stripe to confirm this payment.'} This updates automatically. The alert waits for payment.</p>}
      {facts.length > 0 && <p>{facts.join(' · ')}</p>}
      <div className="tips-reference">
        {t.paymentIntent ? 'Payment' : 'Tip ID'} <code>{reference}</code>
        <CopyButton value={reference} labels={{ copy: 'Copy reference', copied: 'Copied' }} />
      </div>
      {t.paymentIntent && <div className="tips-reference">Tip ID <code>{t.id}</code>
        <CopyButton value={t.id} labels={{ copy: 'Copy tip ID', copied: 'Copied' }} />
      </div>}
      {t.shownAt && <p>Alert played {new Date(t.shownAt).toLocaleString()}.</p>}
      {t.status === 'shown' && !t.shownAt && <p>Alert released. Playback hasn’t been confirmed.</p>}
      {t.status === 'hidden' && <p>The payment was kept and the alert was hidden.</p>}
      {t.note && <p>{t.note}</p>}
      {t.status === 'disputed' && respond && <p>
        {t.evidenceSent && 'Evidence was saved in Stripe. '}Review the deadline and submit your response in Stripe.
      </p>}
      {t.status === 'partially_refunded' && <p>
        {t.refundedAmount ? tipMoney(t.refundedAmount, t.currency, true) + ' refunded. ' : ''}Manage the remaining balance in Stripe.
      </p>}
      {t.status === 'refund_pending' && <p>Check Stripe for any required steps. Wait for the result before issuing another refund.</p>}
      {t.status === 'refund_failed' && <p>Check the refund in Stripe before taking further action.</p>}
      <div className="tips-actions">
        <StripeLink t={t} />
        {t.clip && <a className="tips-external" href={t.clip} target="_blank" rel="noreferrer">View clip <ArrowUpRight aria-hidden /></a>}
        {t.status !== 'failed' && t.status !== 'pending' && <Button className="min-h-11" variant="ghost" disabled={busy} onClick={() => act(t.blocked ? 'unblock' : 'block')}>
          {t.blocked ? 'Remove block' : 'Block tipper'}
        </Button>}
        {t.canRefund && <Button className="min-h-11" variant="secondary" disabled={busy} onClick={() => act('refund')}>Refund tip</Button>}
      </div>
    </div>
  );
}

function Payment({ t, busy, act }: { t: Tip; busy: boolean; act: (action: Action) => void }) {
  const [open, expand] = useState(false);
  const held = t.status === 'held';
  const amount = tipMoney(t.amount, t.currency);
  const d = when(t);
  const id = 'tips-' + t.id;
  const scheduled = held && t.releaseAt && !t.needsApproval ? new Date(t.releaseAt) : null;
  return (
    <li data-state={t.status}>
      <div className="tips-payment">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => expand(!open)}>
          <span className="tips-amount">
            {amount} {!amount.includes(t.currency) && <small>{t.currency}</small>}
            {t.method && <span>{methodName(t.method)}</span>}
            {held && <span className="tips-paid">Paid</span>}
          </span>
          <span className="tips-message">
            <span>
              <bdi dir="auto">{t.name}</bdi>
              {t.blocked && <strong>Blocked</strong>}
            </span>
            {t.message && <bdi dir="auto">{t.message}</bdi>}
            {held && <small>
              {t.holdReason && t.holdReason + ' · '}
              {scheduled ? scheduled.getTime() > Date.now() ? 'Auto-release at ' + clock(scheduled) : 'Checking release…' : 'Approval required'}
            </small>}
          </span>
          {!held && <span className="tips-state">{status(t)}{t.status==='hidden' && <small>Alert hidden</small>}</span>}
          <time dateTime={d.toISOString()} title={d.toLocaleString()}>{date(d)}</time>
          <ChevronDown aria-hidden />
        </button>
        {held && <div className="tips-actions">
          <Button variant="primary" className="min-h-11" disabled={busy} onClick={() => act('approve')}>Show alert</Button>
          <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => act('hide')}>Hide alert</Button>
        </div>}
      </div>
      <div id={id} hidden={!open}>
        {open && <PaymentDetails t={t} act={act} busy={busy} />}
      </div>
    </li>
  );
}

export function Activity({ view, update, reload }: {
  view: TipsView; update: (t: Tip) => void; reload: () => void;
}) {
  const { api } = useChannel();
  const showToast = useToast();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [selection, choose] = useState<{ tip: Tip; action: 'refund' | 'block' }>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const payments = view.tips.filter(t => !!t.test === !!view.testMode);
  const held = payments.filter((t) => t.status === 'held');
  const recent = payments.filter((t) => t.status !== 'held');
  const q = search.trim().toLocaleLowerCase();
  const statuses = filters.find((f) => f.value === filter)?.statuses;
  const shown = recent.filter(t => (!statuses || statuses.includes(t.status))
    && [t.name, t.message, t.id, t.paymentIntent, t.currency, t.method, methodName(t.method)]
      .some(x => x?.toLocaleLowerCase().includes(q)));

  async function send(t: Tip, action: Action) {
    if (busy) return;
    setBusy(t.id);
    try {
      const next = await api.post<Tip>('tips/' + encodeURIComponent(t.id) + '/' + action);
      update(next);
      choose(undefined);
      const title = { approve: 'Alert released', hide: 'Alert hidden. Payment kept.', refund: status(next),
        block: 'Tipper blocked', unblock: 'Block removed' }[action];
      showToast({ title, status: next.status === 'refund_failed' ? 'error' : 'success' });
    } catch (e) {
      const message = (e as Error).message;
      if (selection) setError(message);
      else showToast({ title: 'Couldn’t confirm the change', description: message, status: 'error' });
      reload();
    } finally {
      setBusy('');
    }
  }

  const row = (t: Tip) => <Payment key={t.id} t={t} busy={!!busy} act={(action) => {
    if (action === 'refund' || action === 'block') { setError(''); choose({ tip: t, action }); }
    else void send(t, action);
  }} />;
  const selected = selection?.tip;
  const current = selected && payments.find(t => t.id === selected.id);
  const refund = selection?.action === 'refund';
  const changed = !current || current.status !== selected?.status || current.blocked !== selected?.blocked || (refund && !current.canRefund);
  return (
    <>
      {held.length > 0 && <Section title={'Held alerts · ' + held.length} lead="These tips are paid. Hiding an alert keeps the payment. Open a tip to review it or issue a refund.">
        <ul className="tips-payments tips-held">{held.map(row)}</ul>
      </Section>}
      <Section title="Recent payments" lead={recent.some(t=>t.status==='pending') ? 'Pending payments update automatically.' : undefined}>
        {recent.length > 0 ? <>
          <div className="tips-find">
            <Input aria-label="Find a tip" placeholder="Name, message, method, currency or ID" value={search} onChange={setSearch}
              leftIcon={<Search className="size-4" aria-hidden />} className="min-w-0 flex-1" classNames={{ input: 'min-h-11' }} />
            <Choice label="Payment status" value={filter} onChange={setFilter} options={filters} className="w-full sm:w-48" />
          </div>
          {shown.length > 0
            ? <ul className="tips-payments">{shown.map(row)}</ul>
            : <div className="tips-empty">No matching payments. <Button variant="ghost" className="min-h-11" onClick={() => { setSearch(''); setFilter('all'); }}>Clear filters</Button></div>}
          <p className="tips-foot">Open a payment for details and full refunds. For older payments and partial refunds, use <a href={'https://dashboard.stripe.com/' + (view.testMode ? 'test/' : '') + 'payments'} target="_blank" rel="noreferrer">Stripe payments</a>.</p>
        </> : <p className="tips-empty">
          {held.length ? 'All recent payments are listed above for alert review.' : 'New payments will appear here automatically.'}
        </p>}
      </Section>
      {selection && selected && <Confirm title={refund ? selected.test ? 'Refund this test tip?' : 'Refund this tip?' : 'Block this tipper?'}
        action={refund ? 'Refund ' + tipMoney(selected.amount, selected.currency, true) : 'Block tipper'}
        busy={!!busy} danger close={() => choose(undefined)} submit={() => void send(selected, selection.action)}
        error={error || (changed ? 'This payment has changed. Close this window and review its current status.' : '')}>
        <div className="tips-summary">
          <bdi dir="auto">{selected.name}</bdi><span>{tipMoney(selected.amount, selected.currency, true)}</span>
          <small>{when(selected).toLocaleString()} · {methodName(selected.method) || 'Stripe'}</small>
          <code>{selected.paymentIntent || selected.id}</code>
        </div>
        {refund ? <>
          {selected.test ? <p>No real money will move.</p> : <p>Request a full refund to the original payment method from your Stripe balance. Processing fees may still apply.</p>}
          {selected.status === 'held' && <p>To keep the payment without displaying this message, choose Hide alert instead.</p>}
          {error && <p>Check the payment in Stripe before trying again.</p>}
        </> : <p>Block future tips that match this payment on your channel. This leaves the current payment and alert unchanged.</p>}
      </Confirm>}
    </>
  );
}
