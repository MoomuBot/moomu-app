// A design's settings, drawn from its fields JSON (the StreamElements format),
// grouped the way the design groups them.
import { useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { BouncyAccordion } from '@/components/motion/bouncy-accordion';
import { ColorPicker, ColorPickerArea, ColorPickerContent, ColorPickerHexInput, ColorPickerHue, ColorPickerTrigger } from '@/components/motion/color-picker';
import { Input } from '@/components/motion/input';
import { RangeSlider } from '@/components/motion/range-slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/motion/select';
import { Switch } from '@/components/motion/switch';
import { MediaPick, type Media } from './Media';
import { type Field, readFields } from './model';

/** "Title (what it does)" reads as a title with a note under it. */
function split(label: string | undefined, key: string) {
  const text = (label ?? key).trim();
  const m = text.match(/^(.*?)\s*\((.+)\)$/);
  return m ? { title: m[1], note: m[2] } : { title: text, note: '' };
}

// Keep the widget's actual keys, defaults and grouping intact. A mixed
// "Follow" group can contain both a picture and a sound.
export function splitFields(text: string) {
  const { fields, error } = readFields(text);
  const design: Record<string, Field> = {};
  const audio: Record<string, Field> = {};
  for (const [key, f] of Object.entries(fields)) {
    if (!f || typeof f !== 'object' || f.type === 'hidden') continue;
    const name = (key.replace(/([a-z])([A-Z])/g, '$1 $2') + ' ' + (f.label ?? '')).replace(/_/g, ' ');
    const sound = f.type === 'sound-input' || (/^(audio|sounds?|sound effects|sfx)$/i.test(f.group?.trim() ?? '')
      || /\b(audio|sounds?|sfx|volume|mute)\b/i.test(name)) && !['image-input', 'video-input', 'colorpicker', 'googleFont'].includes(f.type ?? '');
    (sound ? audio : design)[key] = f;
  }
  return { design, audio, error };
}

export function Fields({ fields, error, values, onChange, onPress, media }: {
  fields: Record<string, Field>;
  error?: string | null;
  values: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  onPress: (field: string) => void;
  media: Media;
}) {
  const out = new Map<string, [string, Field][]>();
  for (const [key, f] of Object.entries(fields)) {
    const g = f.group?.trim() || 'Settings';
    out.set(g, [...(out.get(g) ?? []), [key, f]]);
  }
  const groups = [...out];
  const [open, setOpen] = useState<string | null>(null);

  if (error) return <p className="text-sm leading-6 text-muted-foreground">{error} Fix it on the Code tab and the settings come back.</p>;
  if (!groups.length) return <p className="text-sm leading-6 text-muted-foreground">This widget has no visual settings. Manage sounds in Events.</p>;

  const value = (key: string, f: Field) => (key in values ? values[key] : f.value);
  const body = (list: [string, Field][]) => (
    <div className="flex flex-col gap-4 pb-2">
      {list.map(([key, f]) => (
        <One key={key} id={key} f={f} value={value(key, f)} set={(v) => onChange({ [key]: v })} press={() => onPress(key)} media={media} />
      ))}
    </div>
  );

  if (groups.length === 1) return body(groups[0][1]);
  return (
    <BouncyAccordion
      items={groups.map(([g, list]) => ({ id: g, title: g, description: body(list) }))}
      value={open ?? groups[0][0]}
      onValueChange={(v) => setOpen(v ?? '')}
      collapsible
    />
  );
}

function One({ id, f, value, set, press, media }: {
  id: string; f: Field; value: unknown; set: (v: unknown) => void; press: () => void; media: Media;
}) {
  const { title, note } = split(f.label, id);
  const hint = note && <span className="text-sm leading-5 text-muted-foreground">{note}</span>;

  switch (f.type) {
    case 'checkbox':
      return (
        <div className="flex flex-col gap-1">
          <Switch checked={value === true || value === 'true'} onCheckedChange={set} label={title} />
          {hint}
        </div>
      );
    case 'button':
      return (
        <Button variant="secondary" className="min-h-11 self-start" onClick={press}>{title}</Button>
      );
    case 'dropdown': {
      const options = Object.entries(f.options ?? {});
      return (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold">{title}</span>
          <Select value={String(value ?? '')} onValueChange={set}>
            <SelectTrigger className="min-h-11" aria-label={title}><SelectValue placeholder="Pick one" /></SelectTrigger>
            <SelectContent>
              {options.map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          {hint}
        </div>
      );
    }
    case 'slider': {
      const n = Number(value ?? f.min ?? 0);
      const min = f.min ?? 0;
      const max = f.max ?? 100;
      const step = f.step ?? 1;
      return (
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-sm font-semibold">{title}</span>
            <span className="text-sm tabular-nums text-muted-foreground">{n}{note && /^(%|px|ms|s\b)/.test(note) ? note : ''}</span>
          </div>
          <RangeSlider value={n} min={min} max={max} step={step} showTicks={(max - min) / step <= 20} onValueChange={set} aria-label={title} />
          {note && !/^(%|px|ms|s\b)/.test(note) && hint}
        </div>
      );
    }
    case 'number':
      return (
        <Input
          label={title}
          type="number"
          inputMode="decimal"
          value={String(value ?? '')}
          min={f.min}
          max={f.max}
          step={f.step ?? 'any'}
          onChange={(v) => set(v === '' ? '' : Number(v))}
          classNames={{ input: 'min-h-11' }}
        />
      );
    case 'colorpicker':
      return (
        <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 [&>span:last-child]:col-span-full">
          <span className="text-sm font-semibold">{title}</span>
          <ColorPicker value={String(value || '#000000')} onValueChange={set} alpha>
            <ColorPickerTrigger className="min-h-11 self-start" aria-label={title} />
            <ColorPickerContent>
              <ColorPickerArea label={`${title}: shade`} />
              <ColorPickerHue label={`${title}: hue`} />
              <ColorPickerHexInput aria-label={`${title}: hex`} />
            </ColorPickerContent>
          </ColorPicker>
          {hint}
        </div>
      );
    case 'sound-input':
    case 'image-input':
    case 'video-input':
      return (
        <div className="flex flex-col gap-1">
          <MediaPick
            media={media}
            kind={f.type === 'sound-input' ? 'sound' : 'image'}
            label={title}
            value={mediaId(value)}
            external={f.type === 'sound-input' && !!value && !mediaId(value)}
            onChange={(v) => set(v ? location.origin + media.url(v) : '')}
          />
          {hint}
        </div>
      );
    default:
      return (
        <div className="flex flex-col gap-1">
          <Input label={title} value={String(value ?? '')} onChange={set} classNames={{ input: 'min-h-11' }} placeholder={f.type === 'googleFont' ? 'A Google Fonts name' : undefined} />
          {hint}
        </div>
      );
  }
}

/** Media fields hold a link to the file; the picker wants its id. */
function mediaId(v: unknown) {
  const m = String(v ?? '').match(/\/media\/[^/]+\/([^/?#]+)/);
  if (!m) return undefined;
  try { return decodeURIComponent(m[1]); }
  catch { return undefined; }
}
