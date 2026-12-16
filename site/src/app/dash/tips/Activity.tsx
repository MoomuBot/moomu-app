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
import './review.css';

type Action = 'approve' | 'hide' | 'refund' | 'block' | 'unblock' | 'review-warning';

const disputeAction = (t: Tip) => t.status === 'disputed' && (!t.disputeStatus
  || ['needs_response', 'warning_needs_response', 'appeal_needs_response'].includes(t.disputeStatus));
const watching = (t: Tip) => t.status === 'disputed'
  && ['under_review', 'warning_under_review', 'appeal_under_review'].includes(t.disputeStatus || '');
const warning = (t: Tip) => t.risk === 'warning' && !t.warningReviewedAt
  && ['held', 'hidden', 'shown', 'pending'].includes(t.status);
const openCase = (t: Tip) => warning(t) || disputeAction(t) || watching(t);
export const needsReview = (t: Tip) => t.status === 'held' || warning(t) || disputeAction(t);

const DISPUTES: Record<string, string> = {
  needs_response: 'Response needed', warning_needs_response: 'Inquiry to answer', appeal_needs_response: 'Appeal to answer',
  under_review: 'Under review', warning_under_review: 'Inquiry under review', appeal_under_review: 'Appeal under review',
  won: 'Dispute won', lost: 'Dispute lost', warning_closed: 'Inquiry closed', prevented: 'Dispute prevented',
};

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
  if (t.status === 'disputed') return DISPUTES[t.disputeStatus || ''] || 'Check dispute';
  if (t.status === 'refund_failed' && t.refundStatus === 'canceled') return 'Refund canceled';
  if (t.status === 'refund_pending' && t.refundStatus === 'requires_action') return 'Refund needs action';
  return STATUS[t.status];
}

const when = (t: Tip) => new Date(t.paidAt ?? t.createdAt);
const clock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const date = (d: Date) => d.toDateString() === new Date().toDateString() ? clock(d)
  : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

const stripeRoot = (test?: boolean) => 'https://dashboard.stripe.com/' + (test ? 'test/' : '');

export function stripePaymentHref(t: Tip) {
  const root = stripeRoot(t.test);
  if (t.disputeId) return root + 'disputes/' + encodeURIComponent(t.disputeId);
  if (t.paymentIntent) return root + 'payments/' + encodeURIComponent(t.paymentIntent);
  return root + (t.status === 'disputed' ? 'disputes' : 'payments');
}

const deadline = (at: number) => new Date(at).toLocaleString([], {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function reason(t: Tip) {
  if (!t.disputeReason) return '';
  return t.disputeReason.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
}

function Deadline({ t }: { t: Tip }) {
  if (!disputeAction(t)) return null;
  if (!t.disputeDueAt) return <>Check deadline in Stripe</>;
  return <span className="tip-deadline" data-past={t.disputeDueAt <= Date.now()}>
    {t.disputeDueAt <= Date.now() ? 'Deadline passed' : 'Respond by'} {deadline(t.disputeDueAt)}
  </span>;
}

// Exclude anything the viewer could insert into a dispute record. The
// streamer can review every copied line before choosing what to submit.
function Timeline({ t }: { t: Tip }) {
  const disputed = t.disputeAmount != null && t.disputeCurrency
    ? tipMoney(t.disputeAmount, t.disputeCurrency, true) : '';
  const entries: [number, string][] = [];
  if (t.agreedAt) entries.push([t.agreedAt, 'Consent to a voluntary tip recorded at checkout. A stream alert or playback is optional.']);
  if (t.paidAt) entries.push([t.paidAt, 'Payment confirmation received.']);
  if (t.shownAt) entries.push([t.shownAt, 'The stream overlay reported that the alert finished.']);
  if (t.warningReceivedAt) entries.push([t.warningReceivedAt, 'A bank fraud warning arrived.']);
  entries.sort(([a], [b]) => a - b);
  const lines = [
    'Voluntary tip on Moomu · ' + tipMoney(t.amount, t.currency, true),
    'Tip reference ' + t.id,
    t.paymentIntent && 'Payment ' + t.paymentIntent,
    t.disputeId && 'Dispute ' + t.disputeId,
    disputed && 'Disputed amount ' + disputed,
    ...entries.map(([at, event]) => new Date(at).toISOString() + ' — ' + event),
  ].filter(Boolean).join('\n');
  return <div className="tip-timeline">
    <div>
      <h3>Payment timeline</h3>
      <CopyButton showLabel value={lines} labels={{ copy: 'Copy timeline', copied: 'Copied' }} />
    </div>
    <ol>{entries.map(([at, event]) => <li key={event}>
      <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString()}</time>
      <span>{event}</span>
    </li>)}</ol>
    <p>Copied times use UTC. Viewer details stay private. Copying sends nothing to Stripe.</p>
  </div>;
}

interface PaymentProps {
  t: Tip;
  busy: boolean;
  act: (a: Action) => void;
  open?: (t: Tip) => void;
}

function PaymentDetails({ t, busy, act, open }: PaymentProps) {
  const facts = [
    t.method === 'card' && t.paidAt ? (t.verified ? '3D Secure verified' : 'No 3D Secure verification') : '',
    t.country ? countryName(t.country) : '',
    t.cardCountry && t.cardCountry !== t.country ? 'Card from ' + countryName(t.cardCountry) : '',
    t.risk && t.risk !== 'warning' && 'Risk · ' + t.risk.replaceAll('_', ' '),
    t.email,
  ].filter(Boolean);
  const reference = t.paymentIntent || t.id;
  const dispute = t.status === 'disputed';
  const caseAction = disputeAction(t);
  const review = warning(t);
  const external = <a href={stripePaymentHref(t)} target="_blank" rel="noreferrer" className="tips-external">
    Open in Stripe <ArrowUpRight aria-hidden />
  </a>;
  return (
    <div className="tips-details">
      {(review || dispute) && <div className="tip-review">
        {review ? <>
          <h3>Early fraud warning</h3>
          <p>The bank flagged this payment for possible fraud. Check the payment before deciding whether to refund.</p>
          <p>Marking this reviewed clears the reminder and leaves the payment and alert unchanged.</p>
        </> : <>
          <h3>{status(t)}{t.disputeAmount != null && t.disputeCurrency && ' · ' + tipMoney(t.disputeAmount, t.disputeCurrency, true)}</h3>
          {reason(t) && <p>{reason(t)}</p>}
          {caseAction && <p><Deadline t={t} />. Review the case before deciding how to respond.</p>}
          {watching(t) && <p>Stripe will update the case when the bank makes a decision.</p>}
          {t.evidenceSent && <p>Moomu previously saved a draft in Stripe. Check Stripe for its submission status.</p>}
        </>}
        <div className="tips-actions">
          {open && <Button className="min-h-11" disabled={busy} onClick={() => open(t)}>
            {dispute ? 'View dispute' : 'Review payment'}
          </Button>}
          {review && <Button className="min-h-11" variant="secondary" disabled={busy} onClick={() => act('review-warning')}>Mark reviewed</Button>}
          {external}
        </div>
      </div>}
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
      {t.disputeId && <div className="tips-reference">Dispute <code>{t.disputeId}</code>
        <CopyButton value={t.disputeId} labels={{ copy: 'Copy dispute ID', copied: 'Copied' }} />
      </div>}
      {t.shownAt && !dispute && t.risk !== 'warning' && <p>Overlay confirmed playback {new Date(t.shownAt).toLocaleString()}.</p>}
      {t.status === 'shown' && !t.shownAt && <p>Alert released. Playback hasn’t been confirmed.</p>}
      {t.status === 'hidden' && <p>The payment was kept and the alert was hidden.</p>}
      {t.warningReviewedAt && <p>Fraud warning reviewed on {new Date(t.warningReviewedAt).toLocaleString()}.</p>}
      {t.note && <p>{t.note}</p>}
      {(dispute || t.risk === 'warning') && <Timeline t={t} />}
      {t.status === 'partially_refunded' && <p>
        {t.refundedAmount ? tipMoney(t.refundedAmount, t.currency, true) + ' refunded. ' : ''}Manage the remaining balance in Stripe.
      </p>}
      {t.status === 'refund_pending' && <p>Check Stripe for any required steps. Wait for the result before issuing another refund.</p>}
      {t.status === 'refund_failed' && <p>Check the refund in Stripe before taking further action.</p>}
      <div className="tips-actions">
        {!review && !dispute && <>
          {open && <Button className="min-h-11" variant="secondary" disabled={busy} onClick={() => open(t)}>View payment</Button>}
          {external}
        </>}
        {t.clip && <a className="tips-external" href={t.clip} target="_blank" rel="noreferrer">View clip <ArrowUpRight aria-hidden /></a>}
        {t.status !== 'failed' && t.status !== 'pending' && <Button className="min-h-11" variant="ghost" disabled={busy} onClick={() => act(t.blocked ? 'unblock' : 'block')}>
          {t.blocked ? 'Remove block' : 'Block tipper'}
        </Button>}
        {t.canRefund && <Button className="min-h-11" variant="secondary" disabled={busy} onClick={() => act('refund')}>Refund tip</Button>}
      </div>
    </div>
  );
}

function Payment({ t, busy, act, open: openStripe }: PaymentProps) {
  const [open, expand] = useState(false);
  const held = t.status === 'held' && !warning(t);
  const amount = tipMoney(t.amount, t.currency);
  const d = when(t);
  const id = 'tips-' + t.id;
  const scheduled = held && t.releaseAt && !t.needsApproval ? new Date(t.releaseAt) : null;
  return (
    <li data-state={t.status} data-review={warning(t) || disputeAction(t) ? 'action' : watching(t) ? 'pending' : undefined}>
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
            {warning(t) && <small>{t.status === 'held' ? 'Paid · Alert held for review' : status(t)}</small>}
            {t.status === 'disputed' && reason(t) && <small>{reason(t)}</small>}
            {held && <small>
              {t.holdReason && t.holdReason + ' · '}
              {scheduled ? scheduled.getTime() > Date.now() ? 'Auto-release at ' + clock(scheduled) : 'Checking release…' : 'Approval required'}
            </small>}
          </span>
          {!held && <span className="tips-state">
            {warning(t) ? 'Fraud warning' : status(t)}
            {disputeAction(t) && <small><Deadline t={t} /></small>}
            {t.status==='hidden' && <small>Alert hidden</small>}
          </span>}
          <time dateTime={d.toISOString()} title={d.toLocaleString()}>{date(d)}</time>
          <ChevronDown aria-hidden />
        </button>
        {held && <AlertActions disabled={busy} act={act} />}
      </div>
      <div id={id} hidden={!open}>
        {open && <PaymentDetails t={t} act={act} busy={busy} open={openStripe} />}
        {open && !held && t.status === 'held' && <div className="tip-review-alert">
          <p>Showing or hiding this alert keeps the payment.</p><AlertActions disabled={busy} act={act} />
        </div>}
      </div>
    </li>
  );
}

function AlertActions({ disabled, act }: { disabled: boolean; act: PaymentProps['act'] }) {
  return <div className="tips-actions">
    <Button variant="primary" className="min-h-11" disabled={disabled} onClick={() => act('approve')}>Show alert</Button>
    <Button variant="secondary" className="min-h-11" disabled={disabled} onClick={() => act('hide')}>Hide alert</Button>
  </div>;
}

export function Activity({ view, update, reload, stale, openPayment, openHistory }: {
  view: TipsView; update: (t: Tip) => void; reload: () => void; stale?: boolean;
  openPayment: (t: Tip) => void; openHistory?: () => void;
}) {
  const { api } = useChannel();
  const showToast = useToast();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [selection, choose] = useState<{ tip: Tip; action: 'refund' | 'block'; account?: string }>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const payments = view.tips.filter(t => !!t.test === !!view.testMode);
  const connected = view.platformReady && !!view.account && view.account.testMode === view.testMode
    && view.account.stripeStatus !== 'disconnected';
  const cases = payments.filter(openCase).sort((a, b) =>
    Number(watching(a)) - Number(watching(b))
      || (a.disputeDueAt || Number.MAX_SAFE_INTEGER) - (b.disputeDueAt || Number.MAX_SAFE_INTEGER)
      || when(b).getTime() - when(a).getTime());
  const held = payments.filter(t => t.status === 'held' && !warning(t));
  const recent = payments.filter(t => t.status !== 'held' && !openCase(t));
  const q = search.trim().toLocaleLowerCase();
  const statuses = filters.find((f) => f.value === filter)?.statuses;
  const shown = recent.filter(t => (!statuses || statuses.includes(t.status))
    && [t.name, t.message, t.id, t.paymentIntent, t.disputeId, t.disputeReason, t.currency, t.method, methodName(t.method)]
      .some(x => x?.toLocaleLowerCase().includes(q)));

  async function send(t: Tip, action: Action) {
    if (busy || stale) return;
    setBusy(t.id);
    try {
      const next = await api.post<Tip>('tips/' + encodeURIComponent(t.id) + '/' + action);
      // Warning acknowledgements return a fresh owner view. Shared actions
      // redact private fields, so refresh cases before allowing more actions.
      if (action === 'review-warning' || (!t.disputeId && t.status !== 'disputed' && t.risk !== 'warning')) update(next);
      else await reload();
      choose(undefined);
      const title = { approve: 'Alert released', hide: 'Alert hidden. Payment kept.', refund: status(next),
        block: 'Tipper blocked', unblock: 'Block removed', 'review-warning': 'Warning reviewed' }[action];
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

  const row = (t: Tip) => <Payment key={t.id} t={t} busy={!!busy || !!stale}
    open={connected && t.paymentIntent && t.connectedPayment === true ? openPayment : undefined} act={(action) => {
    if (action === 'refund' || action === 'block') { setError(''); choose({ tip: t, action, account: view.account?.id }); }
    else void send(t, action);
  }} />;
  const selected = selection?.tip;
  const current = selected && payments.find(t => t.id === selected.id);
  const refund = selection?.action === 'refund';
  const changed = stale || !current || !selected || selection?.account !== view.account?.id
    || current.status !== selected.status || current.blocked !== selected.blocked
    || current.paymentIntent !== selected.paymentIntent || current.amount !== selected.amount || current.currency !== selected.currency
    || current.risk !== selected.risk || current.disputeId !== selected.disputeId || current.warningReviewedAt !== selected.warningReviewedAt
    || (refund && (!connected || !current.canRefund));
  return (
    <>
      {cases.length > 0 && <Section title={'Open cases · ' + cases.length}
        lead={cases.some(needsReview) ? 'Open a payment to review a warning or respond to a dispute. Deadlines use your local time.' : 'These cases are under review. No response is due right now.'}>
        <ul className="tips-payments tip-cases">{cases.map(row)}</ul>
      </Section>}
      {held.length > 0 && <Section title={'Held alerts · ' + held.length} lead="These tips are paid. Hiding an alert keeps the payment.">
        <ul className="tips-payments tips-held">{held.map(row)}</ul>
      </Section>}
      <Section title="Recent payments" lead={recent.some(t=>t.status==='pending') ? 'Pending payments update automatically.' : undefined}
        actions={connected && openHistory && <Button variant="secondary" className="min-h-11" disabled={!!stale || !!busy} onClick={openHistory}>Full payment history</Button>}>
        {recent.length > 0 ? <>
          <div className="tips-find">
            <Input aria-label="Find a tip" placeholder="Name, message, method, currency or ID" value={search} onChange={setSearch}
              leftIcon={<Search className="size-4" aria-hidden />} className="min-w-0 flex-1" classNames={{ input: 'min-h-11' }} />
            <Choice label="Payment status" value={filter} onChange={setFilter} options={filters} className="w-full sm:w-48" />
          </div>
          {shown.length > 0
            ? <ul className="tips-payments">{shown.map(row)}</ul>
            : <div className="tips-empty">No matching payments. <Button variant="ghost" className="min-h-11" onClick={() => { setSearch(''); setFilter('all'); }}>Clear filters</Button></div>}
          <p className="tips-foot">Open a payment for details and full refunds. For partial refunds, use <a href={stripeRoot(view.testMode) + 'payments'} target="_blank" rel="noreferrer">Stripe payments</a>.</p>
        </> : <p className="tips-empty">
          {held.length || cases.length ? 'All recent payments are listed above.' : 'New payments will appear here automatically.'}
        </p>}
      </Section>
      {selection && selected && <Confirm title={refund ? selected.test ? 'Refund this test tip?' : 'Refund this tip?' : 'Block this tipper?'}
        action={refund ? 'Refund ' + tipMoney(selected.amount, selected.currency, true) : 'Block tipper'}
        busy={!!busy} danger close={() => choose(undefined)} submit={() => { if (!changed) void send(selected, selection.action); }}
        error={error || (changed ? 'This payment has changed. Close this window and review its current status.' : '')}>
        <div className="tips-summary">
          <bdi dir="auto">{selected.name}</bdi><span>{tipMoney(selected.amount, selected.currency, true)}</span>
          <small>{when(selected).toLocaleString()} · {methodName(selected.method) || 'Stripe'}</small>
          <code>{selected.paymentIntent || selected.id}</code>
        </div>
        {refund ? <>
          {selected.test ? <p>No real money will move.</p> : <p>Stripe will use your balance to refund the original payment method in full. Processing fees may still apply. Check the amount and reference before confirming.</p>}
          {selected.status === 'held' && <p>To keep the payment without displaying this message, choose Hide alert instead.</p>}
          {warning(selected) && <p>The bank’s warning alone doesn’t establish fraud. A refund leaves the warning on record.</p>}
          {error && <p>Check the payment in Stripe before trying again.</p>}
        </> : <p>Block future tips that match this payment on your channel. This leaves the current payment and alert unchanged.</p>}
      </Confirm>}
    </>
  );
}
