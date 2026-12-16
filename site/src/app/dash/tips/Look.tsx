// The Tip page tab: the page as viewers see it, beside what changes it.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { ColorPicker, ColorPickerArea, ColorPickerContent, ColorPickerHexInput, ColorPickerHue, ColorPickerTrigger } from '@/components/motion/color-picker';
import { Input } from '@/components/motion/input';
import { backdrop, short, TipPreview } from '@/app/tip/TipCard';
import { channelAddress } from '@/app/api';
import { useChannel } from '../channel';
import { Choice, NumberBox, Setting, Settings, Slide, ToggleSetting } from '../kit';
import { Section } from '../page';
import { MessageBox } from '../commands/parts';
import { MediaPick, useMedia } from '../overlays/Media';
import { RegionPicker } from './RegionPicker';
import type { TipsCtx } from './Tips';

export function Look({ c }: { c: TipsCtx }) {
  const { s, set, view } = c;
  const { channel } = useChannel();
  const address = channelAddress(channel);
  const media = useMedia();
  const [offline, setOffline] = useState('');
  const [picture, setPicture] = useState('');
  useEffect(() => {
    if (!address) return;
    const request = new AbortController();
    fetch(`/v1/public/${encodeURIComponent(address)}/tip`, { signal: request.signal }).then((r) => (r.ok ? r.json() : null))
      .then((p: { banner?: string; avatar?: string } | null) => {
        setOffline(p?.banner || '');
        setPicture(p?.avatar || '');
      }).catch(() => undefined);
    return () => request.abort();
  }, [address]);
  const avatar = media.url(s.avatar || undefined) || picture || channel.avatar;
  const banner = s.banner === 'none' ? '' : media.url(s.banner || undefined) || offline;
  const limits = view.currencyRules?.[s.currency];
  const decimals = limits?.decimals ?? 2;
  const max = limits?.max ?? 1_000_000;
  const min = limits?.min ?? 0;
  const suggestions = (values: number[], low: number, high: number) =>
    [...new Set(values.filter(n => n >= low && n <= high))];
  const changeCurrency = (currency: string) => {
    const next = view.currencyRules?.[currency];
    if (!next) { set({ currency }); return; }
    const ratio = next.perUsd && limits?.perUsd ? next.perUsd / limits.perUsd : 1;
    const convert = (value: number) => value > 0
      ? Math.min(next.max, Math.max(next.min, Number((value * ratio).toFixed(next.decimals)))) : 0;
    const low = convert(s.min);
    const high = convert(s.max);
    set({ currency, min: low, max: high, suggested: suggestions(s.suggested.map(convert), low, high),
      ttsMin: convert(s.ttsMin), holdOver: convert(s.holdOver) });
  };

  return (
    <div className="tips-design">
      <figure>
        <div className="tips-preview" inert style={backdrop(s, media.url(s.background || undefined))}>
          <TipPreview name={channel.name} avatar={avatar} banner={banner || undefined}
            note={s.note} amounts={s.suggested} currency={s.currency} />
        </div>
        <figcaption>Page preview · Payment methods vary by viewer.</figcaption>
      </figure>

      <div className="tips-settings">
        <Section title="Page details">
          <MessageBox label="Note" value={s.note} max={300} rows={3} placeholder="Thanks for supporting the stream!" onChange={(note) => set({ note })} />
          <div>
            <Input type="email" label="Public support email (optional)" value={s.supportEmail ?? ''} maxLength={254}
              placeholder="tips@example.com" onChange={supportEmail => set({ supportEmail })} />
            <p className="tips-foot">Viewers can use this address to report a payment error or ask to leave the leaderboard. Leave it empty to show Moomu’s payment help address.</p>
          </div>
          <MediaPick media={media} kind="cover" frame="tipAvatar" label="Profile picture" empty="Channel picture" value={s.avatar || undefined} onChange={(v) => set({ avatar: v ?? '' })} />
          <Settings>
            <ToggleSetting title="Show a banner" desc="Use the channel banner or choose an image." on={s.banner !== 'none'} onChange={(on) => set({ banner: on ? '' : 'none' })} />
          </Settings>
          {s.banner !== 'none' && <MediaPick media={media} kind="cover" frame="banner" label="Banner" empty="Channel banner" value={s.banner || undefined} onChange={(v) => set({ banner: v ?? '' })} />}
        </Section>

        <Section title="Background">
          <Settings>
            <Setting title="Color">
              <div className="flex items-center gap-2">
                <ColorPicker value={s.bgColor || '#10131a'} onValueChange={(v) => set({ bgColor: v.toLowerCase() })}>
                  <ColorPickerTrigger className="h-(--control-height) rounded-lg border-border-strong" aria-label="Background color" />
                  <ColorPickerContent>
                    <ColorPickerArea label="Background color: shade" />
                    <ColorPickerHue label="Background color: hue" />
                    <ColorPickerHexInput aria-label="Background color: hex" />
                  </ColorPickerContent>
                </ColorPicker>
                {s.bgColor && <Button variant="ghost" onClick={() => set({ bgColor: '' })}>Reset</Button>}
              </div>
            </Setting>
          </Settings>
          <MediaPick media={media} kind="cover" frame="backdrop" label="Background image" value={s.background || undefined} onChange={(v) => set({ background: v ?? '' })} />
          {s.background && (
            <Settings>
              <Setting title="Image layout">
                <Choice<'fill' | 'tile'> label="How the picture is laid out" value={s.bgTile ? 'tile' : 'fill'} className="w-36" onChange={(v) => set({ bgTile: v === 'tile' })}
                  options={[{ value: 'fill', label: 'Fill' }, { value: 'tile', label: 'Tile' }]} />
              </Setting>
              {s.bgTile && (
                <Setting title="Tile size">
                  <Slide label="Tile size" value={s.tileSize} min={16} max={1024} step={4} unit=" px" onCommit={(tileSize) => set({ tileSize })} />
                </Setting>
              )}
            </Settings>
          )}
        </Section>

        <Section title="Amounts" lead="Set limits and alert thresholds in your base currency. Viewers choose their payment currency at checkout.">
          <Settings>
            <Setting title="Base currency" className="tips-currency">
              <RegionPicker kind="currency" codes={view.currencies} value={s.currency} onChange={changeCurrency} />
            </Setting>
            {s.currency !== view.settings.currency && <p className="tips-foot">Converted amounts are estimates. Check your limits, suggestions, alert review threshold ({short(s.holdOver, s.currency)}) and speech minimum ({short(s.ttsMin, s.currency)}) before saving.</p>}
            <Setting title="Minimum tip">
              <NumberBox label="Minimum tip" value={s.min} min={min} max={s.max} decimals={decimals} suffix={s.currency}
                onCommit={low => set({ min: low, suggested: suggestions(s.suggested, low, s.max) })} />
            </Setting>
            <Setting title="Maximum tip">
              <NumberBox label="Maximum tip" value={s.max} min={s.min} max={max} decimals={decimals} suffix={s.currency}
                onCommit={high => set({ max: high, suggested: suggestions(s.suggested, s.min, high) })} />
            </Setting>
          </Settings>
          <AmountChips key={s.currency} values={s.suggested} currency={s.currency} min={s.min} max={s.max} decimals={decimals} onChange={suggested => set({ suggested })} />
          <p className="tips-foot">Changing the limits removes suggestions outside the new range.</p>
        </Section>
      </div>
    </div>
  );
}

/** The amount buttons: up to 6, kept in order. */
function AmountChips({ values, currency, onChange, min, max, decimals }: {
  values: number[]; currency: string; min: number; max: number; decimals: number; onChange: (v: number[]) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    if (!text.trim()) return;
    const n = Number(text.replace(',', '.'));
    if (!Number.isFinite(n) || n < min || n > max || Number(n.toFixed(decimals)) !== n) {
      setError('Use ' + short(min, currency) + ' to ' + short(max, currency) + (decimals ? ' with up to ' + decimals + ' decimal places.' : ' in whole units.'));
      return;
    }
    if (values.includes(n)) { setError(`${short(n, currency)} is already there.`); return; }
    onChange([...values, n].sort((a, b) => a - b));
    setText('');
    setError('');
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4 px-1">
        <span id="tip-amounts" className="text-sm font-medium">Suggested amounts</span>
        <span className="text-sm text-muted-foreground">{values.length} of 6</span>
      </div>
      <ul aria-labelledby="tip-amounts" className="flex flex-wrap gap-2">
        {values.map((v) => (
          <li key={v} className="inline-flex items-center gap-1 rounded-lg bg-muted pl-3 font-medium tabular-nums">
            {short(v, currency)}
            <Button variant="plain" type="button" aria-label={`Remove ${short(v, currency)}`} onClick={() => onChange(values.filter((x) => x !== v))}
              className="grid size-(--control-compact) place-items-center rounded-lg hover:bg-foreground/10 focus-visible:outline-2 focus-visible:outline-ring">
              <X className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {values.length < 6 && (
        <div className="flex items-start gap-2">
          <Input aria-label="Add an amount" inputMode={decimals ? 'decimal' : 'numeric'} placeholder={'Amount in ' + currency} value={text} error={error || undefined}
            onChange={x => { setText(x.replace(/[^\d.,]/g, '')); setError(''); }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} classNames={{ input: 'tabular-nums' }} className="min-w-0 flex-1" />
          <Button variant="secondary" disabled={!text} onClick={add}>Add</Button>
        </div>
      )}
    </div>
  );
}
