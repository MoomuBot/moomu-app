import { useUnsavedChanges } from '../unsaved';
import { StatefulButton } from '@/components/motion/button/stateful';
import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { Activity, needsReview, stripePaymentHref } from './Activity';
import { Connect } from './Connect';
import { Confirm } from './Confirm';
import { Look } from './Look';
import { Protection, Voice } from './Rules';
import { ready, Stripe, TipPageStatus } from './Stripe';
import { tipMoney, type Tip, type TipSettings, type TipsView } from './types';
import './tips.css';

const TABS = [
  { id: 'tips', label: 'Payments' },
  { id: 'payouts', label: 'Balance & payouts' },
  { id: 'page', label: 'Tip page' },
  { id: 'protection', label: 'Settings' },
] as const;

export interface TipsCtx { view: TipsView; s: TipSettings; set: (p: Partial<TipSettings>) => void }

export function Tips() {
  const { channel, can } = useChannel();
  if (!can.own) return <Page title="Tips"><Notice>Only {channel.name} can manage tip payments and settings.</Notice></Page>;
  return <OwnerTips />;
}

export function OwnerTips({speech=false}:{speech?:boolean}) {
  const path = usePath();
  const query = useQuery();
  useEffect(()=>{if (!speech && query.get("tab")==="voice") go("/app/tts?tab=tips",{replace:true});},[speech,query]);
  const tab = speech ? "voice" : TABS.find(t => t.id === query.get('tab'))?.id ?? (query.has('stripe') ? 'payouts' : 'tips');
  const toast = useToast();
  const v = useView<TipsView>('tips', 15000);
  const review = v.view?.tips.filter(t => needsReview(t) && !!t.test === !!v.view?.testMode).length || 0;
  const [panel, open] = useState<{ account: string; tip?: Tip }>();
  const close = () => { open(undefined); void v.reload(); };
  useEffect(() => { open(undefined); }, [tab, v.view?.account?.id, v.view?.testMode]);
  // Keep edits across tabs and payment refreshes. Publishing a change to a
  // live page is explicit, and a failed save leaves the draft available.
  const [changes, edit] = useState<Partial<TipSettings>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [version, resetKey] = useState(0);
  const [confirm, ask] = useState<'enable'>();
  const dirty = !!Object.keys(changes).length;
  useUnsavedChanges(dirty);

  async function save(s: TipSettings, toggle = false) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      // The channel-wide guard is managed separately under Text to speech.
      const { ttsGuard: _guard, ...tipSettings } = s;
      const settings = await v.api.post<TipSettings>('tips/settings', { ...tipSettings, reviewedAccount: v.view?.account?.id });
      v.set(cur => cur && { ...cur, settings });
      if (!toggle) edit({});
      toast({ title: toggle ? settings.enabled ? 'Tips enabled' : 'Tips paused' : 'Tip settings saved', status: 'success' });
    } catch (e) {
      setError((e as Error).message);
      void v.reload();
    } finally {
      setSaving(false);
      ask(undefined);
    }
  }

  const body = <>
    {!speech && <Tabs value={tab} onValueChange={t => go(t === 'tips' ? path : path + '?tab=' + t, { replace: true })} variant="underline" className="page-tabs">
        <TabsList aria-label="Tip management">
          {TABS.map(t => <TabsTrigger key={t.id} value={t.id}>
            {t.label}{t.id === 'tips' && review > 0 && <span className="tips-count" aria-label={review + ' payments to review'}>{review}</span>}
          </TabsTrigger>)}
        </TabsList>
      </Tabs>}
      <Loading data={v.view} error={v.error} retry={v.reload}>
        {view => {
          const s = { ...view.settings, ...changes };
          const c: TipsCtx = { view, s, set: patch => {
            setError('');
            edit(prev => {
              const next = { ...prev, ...patch };
              for (const k of Object.keys(next) as (keyof TipSettings)[]) {
                if (JSON.stringify(view.settings[k]) === JSON.stringify(next[k])) delete next[k];
              }
              return next;
            });
          } };
          const account = tab === 'payouts';
          const embedded = tab === 'tips' && panel && view.platformReady && view.account
            && view.account.id === panel.account && view.account.testMode === view.testMode
            && view.account.stripeStatus !== 'disconnected' ? view.account : null;
          const history = embedded && !panel?.tip;
          const showStatus = tab === 'page' || (tab === 'tips' && !history && (!ready(view) || !view.pageUrl));
          return <>
            {v.error && <Notice tone="error">Showing the last known payments. <Button variant="plain" type="button" className="underline" onClick={v.reload}>Refresh now</Button></Notice>}
            {error && !dirty && <Notice tone="error">{error}</Notice>}
            {showStatus && <TipPageStatus view={view} />}
            {tab === 'tips' ? <div className="tips-activity">
              {embedded && panel?.tip && <Connect account={embedded} surface="payment-details" payment={panel.tip.paymentIntent ?? undefined}
                fallback={stripePaymentHref(panel.tip)} close={close} />}
              {history ? <Section title="Stripe payment history" lead="All payments visible to this connected account, including payments outside Moomu."
                actions={<Button variant="secondary" onClick={close}><ArrowLeft className="size-4" />Back to tips</Button>}>
                <Connect account={embedded} surface="payments" fallback={'https://dashboard.stripe.com/' + (view.testMode ? 'test/' : '') + 'payments'} />
              </Section> : (view.account || view.tips.some(t=>!!t.test===!!view.testMode)) ?
                <Activity view={view} stale={!!v.error}
                  openHistory={() => view.account && open({ account: view.account.id })}
                  openPayment={tip => view.account && tip.connectedPayment && open({ account: view.account.id, tip })}
                  update={t => {
                  // Action replies contain only moderation-safe fields. Refresh
                  // the owner's private payment references and review details.
                  v.set(cur => cur && { ...cur, tips: cur.tips.map(item => item.id === t.id ? t : item) });
                  void v.reload();
                }}
                  reload={v.reload} />
                : <Section title="Before your first tip">
                  <div className="tips-start">
                    <Button variant="plain" type="button" onClick={() => go(path + '?tab=page')}>
                      <span>Customize the tip page<small>Preview the checkout, set amounts and add a support address.</small></span><ChevronRight aria-hidden />
                    </Button>
                    <Button variant="plain" type="button" onClick={() => go(path + '?tab=protection')}>
                      <span>Choose which alerts need approval<small>Review first-time tippers, large payments and unverified cards.</small></span><ChevronRight aria-hidden />
                    </Button>
                    <Button variant="plain" type="button" onClick={() => go('/app/tts?tab=tips')}>
                      <span>Set up spoken alerts<small>Control which messages are read aloud on stream.</small></span><ChevronRight aria-hidden />
                    </Button>
                  </div>
                </Section>}
            </div> : account ? <Stripe key={view.account?.id} view={view} reload={v.reload} locked={dirty || saving || !!v.error} /> :
              <fieldset className="tips-fields" disabled={saving} key={tab + version}>
                {tab === 'page' ? <Look c={c} /> : tab === 'protection' ? <Protection c={c} locked={saving || !!v.error || (dirty && !view.settings.enabled)} onToggle={() => view.settings.enabled ? void save({ ...view.settings, enabled: false }, true) : ask("enable")} /> : <Voice c={c} />}
              </fieldset>}
            {dirty && <div className="tips-save">
              {error ? <p role="alert">{error}</p> : account
                ? <p>Save or discard changes before connecting or disconnecting Stripe.</p>
                : <p className="hidden sm:block">Unsaved tip settings</p>}
              <div className="tips-actions">
                <Button variant="ghost" disabled={saving} onClick={() => { setError(''); edit({}); resetKey(n => n + 1); }}>Discard</Button>
                <StatefulButton state={saving ? 'loading' : 'idle'} loadingText="Saving" className="w-36" disabled={saving || !!v.error} onClick={() => void save(s)}>
                  {'Save changes'}
                </StatefulButton>
              </div>
            </div>}
            {confirm === 'enable' && <Confirm title={view.testMode ? 'Open your test page?' : 'Start accepting tips?'}
              action={view.testMode ? 'Enable test tips' : 'Enable tips'} busy={saving} close={() => ask(undefined)}
              error={ready(view) && view.pageUrl && !v.error ? undefined : 'Refresh the Stripe connection before enabling tips.'}
              submit={() => void save({ ...view.settings, enabled: true }, true)}>
              <p>{view.testMode ? 'Only test payments can be made.' : 'Viewers will be able to send real payments to your Stripe account.'}</p>
              <p>{tipMoney(s.min, s.currency)} – {tipMoney(s.max, s.currency, true)} · <code>{view.account?.id}</code></p>
              {s.supportEmail && <p>Viewers will see {s.supportEmail} for payment help.</p>}
            </Confirm>}
          </>;
        }}
      </Loading>
    </>;
  return speech ? body : <Page title="Tips" actions={v.view?.testMode && <span className="tips-mode">Test mode · No real money moves</span>}>{body}</Page>;
}
