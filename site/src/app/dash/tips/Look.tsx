// The Tip page tab: the page as viewers see it, beside what changes it.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { ColorPicker, ColorPickerArea, ColorPickerContent, ColorPickerHexInput, ColorPickerHue, ColorPickerTrigger } from '@/components/motion/color-picker';
import { Input } from '@/components/motion/input';
import { Amounts, backdrop, short, TipCard } from '@/app/tip/TipCard';
import { channelAddress } from '@/app/api';
import { useChannel } from '../channel';
import { Choice, NumberBox, Setting, Settings, Slide, ToggleSetting } from '../kit';
import { Section } from '../page';
import { MessageBox } from '../commands/parts';
import { MediaPick, useMedia } from '../overlays/Media';
import type { TipsCtx } from './Tips';

export function Look({ c }: { c: TipsCtx }) {
  const { s, set, view } = c;
  const { channel } = useChannel();
  const address = channelAddress(channel);
  const media = useMedia();
  const [offline, setOffline] = useState('');
  useEffect(() => {
    if (!address) return;
    fetch(`/v1/public/${encodeURIComponent(address)}/tip`).then((r) => (r.ok ? r.json() : null))
      .then((p: { banner?: string } | null) => setOffline(p?.banner || '')).catch(() => undefined);
  }, [address]);
  const avatar = media.url(s.avatar || undefined) || channel.avatar;
  const banner = s.banner === 'none' ? '' : media.url(s.banner || undefined) || offline;
  const amounts = s.suggested.length ? s.suggested : [5];

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <figure className="flex flex-col gap-2 lg:sticky lg:top-4">
        <div className="grid place-items-center rounded-3xl bg-muted px-4 py-8 sm:px-8" style={backdrop(s, media.url(s.background || undefined))}>
          <TipCard name={channel.name} avatar={avatar} banner={banner || undefined} note={s.note || 'Your note shows here.'}>
            <Amounts amounts={amounts} currency={s.currency} value={amounts[1] ?? amounts[0]} />
            <div aria-hidden className="flex min-h-11 items-center rounded-2xl bg-muted px-4 text-muted-foreground">Your name</div>
            <div aria-hidden className="flex min-h-11 items-center justify-center rounded-full bg-lime font-semibold text-black">
              Tip {short(amounts[1] ?? amounts[0], s.currency)}
            </div>
          </TipCard>
        </div>
        <figcaption className="px-2 text-sm text-muted-foreground">
          {view.pageUrl ? `Viewers see this at ${view.pageUrl.replace(/^https?:\/\//, '')}.` : 'Viewers see this once Stripe is connected.'}
        </figcaption>
      </figure>

      <div className="flex flex-col gap-8">
        <Section title="On the page">
          <MessageBox label="Note" value={s.note} max={300} rows={3} placeholder="Thanks for supporting the stream!" onChange={(note) => set({ note })} />
          <MediaPick media={media} kind="image" label="Picture (your channel picture if empty)" value={s.avatar || undefined} onChange={(v) => set({ avatar: v ?? '' })} />
          <Settings>
            <ToggleSetting title="Show a banner" desc="Your offline image unless you pick one." on={s.banner !== 'none'} onChange={(on) => set({ banner: on ? '' : 'none' })} />
          </Settings>
          {s.banner !== 'none' && <MediaPick media={media} kind="image" label="Banner" value={s.banner || undefined} onChange={(v) => set({ banner: v ?? '' })} />}
        </Section>

        <Section title="Behind the card">
          <Settings>
            <Setting title="Colour">
              <div className="flex items-center gap-2">
                <ColorPicker value={s.bgColor || '#eef2ee'} onValueChange={(v) => set({ bgColor: v.toLowerCase() })}>
                  <ColorPickerTrigger className="min-h-11" aria-label="Background colour" />
                  <ColorPickerContent>
                    <ColorPickerArea label="Background colour: shade" />
                    <ColorPickerHue label="Background colour: hue" />
                    <ColorPickerHexInput aria-label="Background colour: hex" />
                  </ColorPickerContent>
                </ColorPicker>
                {s.bgColor && <Button variant="ghost" className="min-h-11" onClick={() => set({ bgColor: '' })}>Reset</Button>}
              </div>
            </Setting>
          </Settings>
          <MediaPick media={media} kind="image" label="Picture" value={s.background || undefined} onChange={(v) => set({ background: v ?? '' })} />
          {s.background && (
            <Settings>
              <Setting title="How it’s laid out">
                <Choice<'fill' | 'tile'> label="How the picture is laid out" value={s.bgTile ? 'tile' : 'fill'} className="w-36" onChange={(v) => set({ bgTile: v === 'tile' })}
                  options={[{ value: 'fill', label: 'Fill' }, { value: 'tile', label: 'Tile' }]} />
              </Setting>
              {s.bgTile && (
                <Setting title="Tile size">
                  <Slide label="Tile size" value={Math.min(s.tileSize, 512)} min={16} max={512} step={4} unit=" px" onCommit={(tileSize) => set({ tileSize })} />
                </Setting>
              )}
            </Settings>
          )}
        </Section>

        <Section title="Amounts" lead="Viewers paying in another currency see these converted and rounded.">
          <Settings>
            <ToggleSetting title="Take tips" desc="Off keeps the page up without taking tips." on={s.enabled} onChange={(enabled) => set({ enabled })} />
            <Setting title="Your currency">
              <Choice<string> label="Your currency" value={s.currency} className="w-32" onChange={(currency) => set({ currency })}
                options={(view.currencies.includes(s.currency) ? view.currencies : [s.currency, ...view.currencies]).map((x) => ({ value: x, label: x }))} />
            </Setting>
            <Setting title="Smallest tip"><NumberBox label="Smallest tip" value={s.min} decimals={2} suffix={s.currency} onCommit={(min) => set({ min })} /></Setting>
            <Setting title="Largest tip"><NumberBox label="Largest tip" value={s.max} decimals={2} suffix={s.currency} onCommit={(max) => set({ max })} /></Setting>
          </Settings>
          <AmountChips values={s.suggested} currency={s.currency} onChange={(suggested) => set({ suggested })} />
        </Section>
      </div>
    </div>
  );
}

/** The amount buttons: up to 6, kept in order. */
function AmountChips({ values, currency, onChange }: { values: number[]; currency: string; onChange: (v: number[]) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    if (!text.trim()) return;
    const n = Math.round(Number(text.replace(',', '.')) * 100) / 100;
    if (!Number.isFinite(n) || n <= 0) { setError('A number above zero.'); return; }
    if (values.includes(n)) { setError(`${short(n, currency)} is already there.`); return; }
    onChange([...values, n].sort((a, b) => a - b));
    setText('');
    setError('');
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4 px-1">
        <span id="tip-amounts" className="text-sm font-medium">Buttons</span>
        <span className="text-sm text-muted-foreground">{values.length} of 6</span>
      </div>
      <ul aria-labelledby="tip-amounts" className="flex flex-wrap gap-2">
        {values.map((v) => (
          <li key={v} className="inline-flex items-center gap-1 rounded-full bg-muted py-1 pl-4 pr-1 font-semibold tabular-nums">
            {short(v, currency)}
            <button type="button" aria-label={`Remove ${short(v, currency)}`} onClick={() => onChange(values.filter((x) => x !== v))}
              className="grid size-9 place-items-center rounded-full hover:bg-foreground/10 focus-visible:outline-2 focus-visible:outline-ring">
              <X className="size-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {values.length < 6 && (
        <Input aria-label="Add an amount" inputMode="decimal" placeholder="Add an amount, then Enter" value={text} error={error || undefined}
          onChange={(x) => { setText(x.replace(/[^\d.,]/g, '')); setError(''); }} onBlur={add}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} classNames={{ input: 'min-h-11 tabular-nums' }} className="sm:w-72" />
      )}
    </div>
  );
}
