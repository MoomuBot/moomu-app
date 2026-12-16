import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { Activity } from './Activity';
import { Confirm } from './Confirm';
import { Look } from './Look';
import { Protection, Voice } from './Rules';
import { ready, Stripe, TipPageStatus } from './Stripe';
import { tipMoney, type TipSettings, type TipsView } from './types';
import './tips.css';

const TABS = [
  { id: 'tips', label: 'Payments' },
  { id: 'page', label: 'Tip page' },
  { id: 'protection', label: 'Review & safety' },
  { id: 'voice', label: 'Text to speech' },
  { id: 'payouts', label: 'Stripe & payouts' },
] as const;

export interface TipsCtx { view: TipsView; s: TipSettings; set: (p: Partial<TipSettings>) => void }

export function Tips() {
  const { channel, can } = useChannel();
  if (!can.own) return <Page title="Tips"><Notice>Only {channel.name} can manage tip payments and settings.</Notice></Page>;
  return <OwnerTips />;
}

function OwnerTips() {
  const path = usePath();
  const query = useQuery();
  const tab = TABS.find(t => t.id === query.get('tab'))?.id ?? (query.has('stripe') ? 'payouts' : 'tips');
  const toast = useToast();
  const v = useView<TipsView>('tips', 15000);
  const held = v.view?.tips.filter(t => t.status === 'held' && !!t.test === !!v.view?.testMode).length || 0;
  // Keep edits across tabs and payment refreshes. Publishing a change to a
  // live page is explicit, and a failed save leaves the draft available.
  const [changes, edit] = useState<Partial<TipSettings>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [version, resetKey] = useState(0);
  const [confirm, ask] = useState<'enable' | 'automation'>();
  const dirty = !!Object.keys(changes).length;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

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

  return (
    <Page title="Tips" actions={v.view?.platformReady && v.view.testMode &&
      <span className="tips-mode">Test mode · No real money moves</span>}>
      <Tabs value={tab} onValueChange={t => go(t === 'tips' ? path : path + '?tab=' + t, { replace: true })} variant="underline" className="page-tabs">
        <TabsList aria-label="Tip management">
          {TABS.map(t => <TabsTrigger key={t.id} value={t.id}>
            {t.label}{t.id === 'tips' && held > 0 && <span className="tips-count" aria-label={held + ' held alerts'}>{held}</span>}
          </TabsTrigger>)}
        </TabsList>
      </Tabs>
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
          const showStatus = tab === 'tips' || tab === 'page' || (account && ready(view));
          return <>
            {v.error && <Notice tone="error">Showing the last known payments. <button type="button" className="underline" onClick={v.reload}>Refresh now</button></Notice>}
            {error && !dirty && <Notice tone="error">{error}</Notice>}
            {showStatus && <TipPageStatus view={view} accountTab={account} locked={saving || ((!!v.error || dirty) && !view.settings.enabled)}
              onToggle={() => view.settings.enabled ? void save({ ...view.settings, enabled: false }, true) : ask('enable')} />}
            {tab === 'tips' ? <div className="tips-activity">
              {(view.account || view.tips.some(t=>!!t.test===!!view.testMode)) ?
                <Activity view={view} update={t => {
                  // Action replies contain only moderation-safe fields. Refresh
                  // the owner's payment references and refund eligibility.
                  v.set(cur => cur && { ...cur, tips: cur.tips.map(item => item.id === t.id ? t : item) });
                  void v.reload();
                }}
                  reload={v.reload} />
                : <Section title="Before your first tip">
                  <div className="tips-start">
                    <button type="button" onClick={() => go(path + '?tab=page')}>
                      <span>Customize the tip page<small>Preview the checkout, set amounts and add a support address.</small></span><ChevronRight aria-hidden />
                    </button>
                    <button type="button" onClick={() => go(path + '?tab=protection')}>
                      <span>Choose which alerts need approval<small>Review first-time tippers, large payments and unverified cards.</small></span><ChevronRight aria-hidden />
                    </button>
                    <button type="button" onClick={() => go(path + '?tab=voice')}>
                      <span>Set up spoken alerts<small>Control which messages are read aloud on stream.</small></span><ChevronRight aria-hidden />
                    </button>
                  </div>
                </Section>}
            </div> : account ? <Stripe view={view} reload={v.reload} locked={dirty || saving} /> :
              <fieldset className="tips-fields" disabled={saving} key={tab + version}>
                {tab === 'page' ? <Look c={c} /> : tab === 'protection' ? <Protection c={c} /> : <Voice c={c} />}
              </fieldset>}
            {dirty && <div className="tips-save">
              {error ? <p role="alert">{error}</p> : <p>Unsaved tip settings</p>}
              <div className="tips-actions">
                <Button variant="ghost" className="min-h-11" disabled={saving} onClick={() => { setError(''); edit({}); resetKey(n => n + 1); }}>Discard</Button>
                <Button className="min-h-11" disabled={saving || !!v.error}
                  onClick={() => s.refundOnWarning && !view.settings.refundOnWarning ? ask('automation') : void save(s)}>
                  {saving ? 'Saving…' : 'Save changes'}
                </Button>
              </div>
            </div>}
            {confirm === 'enable' && <Confirm title={view.testMode ? 'Open your test page?' : 'Start accepting tips?'}
              action={view.testMode ? 'Enable test tips' : 'Enable tips'} busy={saving} close={() => ask(undefined)}
              error={ready(view) && view.pageUrl && !v.error ? undefined : 'Refresh the Stripe connection before enabling tips.'}
              submit={() => void save({ ...view.settings, enabled: true }, true)}>
              <p>{view.testMode ? 'Only test payments can be made.' : 'Viewers will be able to send real payments to your Stripe account.'}</p>
              <p>{tipMoney(s.min, s.currency)} – {tipMoney(s.max, s.currency, true)} · <code>{view.account?.id}</code></p>
              {s.refundOnWarning && <p>Automatic refunds for early fraud warnings are on.</p>}
              {s.supportEmail && <p>Viewers will see {s.supportEmail} for payment help.</p>}
            </Confirm>}
            {confirm === 'automation' && <Confirm title="Enable automatic refunds?" action="Enable and save" busy={saving}
              close={() => ask(undefined)} submit={() => void save(s)}>
              <p>On an actionable early fraud warning, Moomu will request a full refund from Stripe without asking you first. Processing fees may still apply.</p>
            </Confirm>}
          </>;
        }}
      </Loading>
    </Page>
  );
}
