import { useState } from 'react';
import { Notice } from '@/app/ui/notice';
import { Choice, NumberBox, Setting, Settings, Slide, ToggleSetting } from '../kit';
import { Section } from '../page';
import { ready } from './Stripe';
import { MessageBox } from '../commands/parts';
import { ChipList } from '../pages/Moderation';
import type { TipsCtx } from './Tips';
import type { TipSettings } from './types';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { useChannel } from '../channel';

export function Protection({ c }: { c: TipsCtx }) {
  const { s, set, view } = c;
  const rules = view.currencyRules?.[s.currency];
  const review = s.hold !== 'off';
  return (
    <div className="tips-settings">
      <Section title="Alert review" lead="Review happens after payment. Show an alert, hide it and keep the payment, or refund it. Elevated and highest-risk tips always need approval.">
        <Settings>
          <Setting title="When a tip matches a rule">
            <Choice<TipSettings['hold']> label="Review policy" value={s.hold} onChange={hold => set({
              hold, ...(hold === 'off' && s.mismatch === 'hold' ? { mismatch: 'allow' } : {}),
            })} options={[
              { value: 'approve', label: 'Wait for approval' }, { value: 'delay', label: 'Delay the alert' }, { value: 'off', label: 'Skip optional review' },
            ]} />
          </Setting>
          {s.hold === 'delay' && <Setting title="Delay" desc="The alert plays automatically when the timer ends.">
            <NumberBox label="Delay" value={s.delaySeconds} min={1} max={3600} suffix="seconds" onCommit={delaySeconds => set({ delaySeconds })} />
          </Setting>}
          {review && <>
            <Setting title="Review tips of at least" desc="Use 0 to ignore the amount. Set this to your minimum tip to review every alert.">
              <NumberBox label="Review threshold" value={s.holdOver} decimals={rules?.decimals ?? 2} max={rules?.max} suffix={s.currency} onCommit={holdOver => set({ holdOver })} />
            </Setting>
            <ToggleSetting title="First tip from a viewer" desc="Moomu recognizes returning viewers by a previously approved card. Payments without a recognizable card count as first tips." on={s.holdFirst} onChange={holdFirst => set({ holdFirst })} />
            <ToggleSetting title="Card payment without 3D Secure verification" desc="This rule skips Apple Pay, Google Pay and payments that don’t use a card." on={s.holdUnverified} onChange={holdUnverified => set({ holdUnverified })} />
          </>}
          <Setting title="Card and viewer countries differ" desc="Applies only when both the card’s issuing country and the viewer’s location are known. Travel and VPNs can cause a mismatch.">
            <Choice<TipSettings['mismatch']> label="Country mismatch" value={s.mismatch} className="w-48"
              onChange={mismatch => set({ mismatch })}
              options={review ? [{ value: 'block', label: 'Decline payment' }, { value: 'hold', label: 'Review alert' }, { value: 'allow', label: 'Allow' }]
                : [{ value: 'block', label: 'Decline payment' }, { value: 'allow', label: 'Allow' }]} />
          </Setting>
        </Settings>
      </Section>
      <Section title="Fraud and disputes">
        <Settings>
          {!ready(view) && <p className="tips-foot">Finish Stripe setup to configure automation for this account.</p>}
          <ToggleSetting disabled={!ready(view) && !s.refundOnWarning} title="Automatically refund fraud warnings" desc="Request a full refund when Stripe reports an actionable early fraud warning. Processing fees may still apply."
            on={s.refundOnWarning} onChange={refundOnWarning => set({ refundOnWarning })} />
          <ToggleSetting disabled={!ready(view) && !s.autoEvidence} title="Prepare dispute evidence" desc="Save tip details as a draft in Stripe. You still need to review and submit your response before the deadline."
            on={s.autoEvidence} onChange={autoEvidence => set({ autoEvidence })} />
        </Settings>
      </Section>
    </div>
  );
}

const full = '{name} tipped {amount}. {message}';
const message = '{message}';
const cleanWord = (raw: string) => {
  const w = raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (Array.from(w).length > 40) return { error: 'Use up to 40 characters per word.' };
  return w ? { value: w } : { error: 'Letters and numbers only.' };
};

export function Voice({ c }: { c: TipsCtx }) {
  const { view, s, set } = c;
  const [custom, setCustom] = useState(s.ttsTemplate !== full && s.ttsTemplate !== message);
  return (
    <div className="tips-settings">
      <Section title="Spoken alerts" lead={view.brianReady ? 'Brian reads the message after your alert sound. Only released tips can play.' : 'Speech plays after your alert sound. Only released tips can play.'}>
        <Settings>
          <ToggleSetting title="Read tips aloud" on={s.tts} onChange={tts => set({ tts })} />
          {s.tts && <>
            <Setting title="Minimum tip for speech" desc="Use 0 to include every amount.">
              <NumberBox label="Minimum tip for speech" value={s.ttsMin} max={view.currencyRules?.[s.currency].max} decimals={view.currencyRules?.[s.currency].decimals ?? 2} suffix={s.currency} onCommit={ttsMin => set({ ttsMin })} />
            </Setting>
            <Setting title="Read aloud">
              <Choice<'full' | 'message' | 'custom'> label="Spoken content" className="w-64" value={custom ? 'custom' : s.ttsTemplate === message ? 'message' : 'full'}
                onChange={mode => { setCustom(mode === 'custom'); set({ ttsTemplate: mode === 'full' ? full : mode === 'message' ? message : '{name} says {message}' }); }}
                options={[{ value: 'full', label: 'Name, amount and message' }, { value: 'message', label: 'Message only' }, { value: 'custom', label: 'Custom script' }]} />
            </Setting>
            {custom && <MessageBox label="Script" value={s.ttsTemplate} max={200} rows={2} onChange={ttsTemplate => set({ ttsTemplate })}
              vars={[{v:'{name}',what:'Tipper name'}, {v:'{amount}',what:'Payment amount'}, {v:'{message}',what:'Tip message'}]} />}
            <Setting title="Maximum message length in characters">
              <Slide label="Message length" value={s.ttsMaxChars} min={20} max={500} step={10} onCommit={ttsMaxChars => set({ ttsMaxChars })} />
            </Setting>
            <Setting title="Voice volume">
              <Slide label="Voice volume" value={s.ttsVolume} min={0} max={100} step={5} unit="%" onCommit={ttsVolume => set({ ttsVolume })} />
            </Setting>
            <Setting title="Delay after the alert sound">
              <Slide label="Voice delay" value={s.ttsDelayMs / 1000} min={0} max={10} step={0.5} unit=" s" onCommit={n => set({ ttsDelayMs: Math.round(n * 1000) })} />
            </Setting>
          </>}
        </Settings>
        {s.tts && view.brianReady === false && <Notice>Brian is temporarily unavailable. Tip alerts still appear without speech.</Notice>}
      </Section>
      <Section title="Tip protection" lead="Applies to new alerts. Your payment and private tip history stay intact.">
        <Settings>
          <ToggleSetting title="Block disguised abuse" desc="Check names and messages for sound-alike slurs, coded threats and harassment. Hide flagged names as Someone and omit flagged messages from the overlay and speech." on={s.ttsGuard ?? true} onChange={ttsGuard => set({ ttsGuard })} />
        </Settings>
        <p className="tips-foot">The standard blocklist always applies. Extra checks can flag legitimate names and miss context. Use alert review for manual approval.</p>
        <SpeechCheck settings={s} />
      </Section>
      {s.tts && <Section title="Your filtered words" lead="These rules only affect speech. Partial matches count. Brian replaces filtered names with Someone.">
        <ChipList label="Filtered words" hint={s.ttsWords.length + ' of 200'} items={s.ttsWords} max={200} placeholder="Add a word, then Enter" disabled={false}
          clean={cleanWord} onChange={ttsWords => set({ ttsWords })} />
        <Setting title="When a message matches">
          <Choice<'remove' | 'skip'> label="Filtered messages" value={s.ttsWordMode} onChange={ttsWordMode => set({ ttsWordMode })}
            options={[{ value: 'remove', label: 'Omit matched words' }, { value: 'skip', label: 'Skip message' }]} />
        </Setting>
      </Section>}
    </div>
  );
}

type CheckResult = {script: string | null; nameHidden: boolean; messageHidden: boolean};

function SpeechCheck({settings}: {settings: TipSettings}) {
  const {api} = useChannel();
  const [name, setName] = useState('Sam');
  const [message, setMessage] = useState('Thanks for the stream');
  const [result, setResult] = useState<{key:string; data?:CheckResult; error?:string}>();
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify({name, message, settings});
  const current = result?.key === key ? result : undefined;
  const data = current?.data;
  async function check() {
    if (busy) return;
    setBusy(true);
    setResult(undefined);
    try {
      const data = await api.post<CheckResult>('tips/speech-check', {name, message, settings});
      setResult({key,data});
    } catch(e) { setResult({key,error:(e as Error).message}); }
    finally { setBusy(false); }
  }
  return <details className="tips-check">
    <summary>Check a sample privately</summary>
    <p className="tips-foot">See what Brian would read at the minimum amount. This sample isn’t saved or played on stream.</p>
    <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <Input label="Tipper name" value={name} onChange={setName} maxLength={25} />
      <Input label="Tip message" value={message} onChange={setMessage} maxLength={255} />
    </div>
    <Button variant="secondary" className="mt-4 min-h-11" disabled={busy || !name.trim()} onClick={check}>{busy ? 'Checking…' : 'Check message'}</Button>
    <div role="status">
      {current?.error && <p className="tips-foot">{current.error}</p>}
      {data && <div className="tips-script">
        <span>{[data.nameHidden && 'Name hidden', data.messageHidden && 'Message omitted'].filter(Boolean).join(' · ') || (!data.script ? 'Speech skipped' : 'Alert name and message unchanged')}</span>
        <p>{!settings.tts || !settings.ttsVolume ? 'Speech is off.' : settings.ttsMin > settings.max ? 'The speech minimum exceeds the maximum tip.' : data.script ? 'Brian would read “' + data.script + '”' : 'No speech for this sample.'}</p>
      </div>}
    </div>
  </details>;
}
