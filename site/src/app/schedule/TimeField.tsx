// Pick a time from a list or type it. The list opens in a portal above the
// page, so nothing around the field can cover it.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger,
} from '@/components/motion/combobox';
import { useTouchCapable } from '@/lib/hooks/use-touch-capable';
import { cn } from '@/lib/utils';

const DAY = 1440;
const STEP = 15;
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
export const timeName = (minutes: number) => clock.format(minutes * 60_000);
const lengthName = (minutes: number) =>
  [Math.floor(minutes / 60) && Math.floor(minutes / 60) + 'h', minutes % 60 && minutes % 60 + 'm'].filter(Boolean).join(' ');

interface Option {
  /** Minutes after midnight, or "open" for a stream without an end. */
  value: string;
  name: string;
  note?: string;
  /** Quarter hours stay out of the list until someone types one. */
  quarter?: boolean;
}

/** Understands 5, 5p, 5:15 pm, 515, 17:30, noon and midnight. */
function typedTime(text: string): (at: number) => boolean {
  const query = text.toLowerCase().replace(/[\s.]/g, '');
  if (query.length > 1 && 'noon'.startsWith(query)) return at => at === DAY / 2;
  if (query.length > 1 && 'midnight'.startsWith(query)) return at => at === 0;
  // Three digits are an hour and minutes. Otherwise take the longest hour that fits.
  const parts = /^(?:(\d)([0-5]\d)|(1\d|2[0-3]|0?\d):?([0-5]?\d?))([ap]?)m?$/.exec(query);
  if (!parts) return () => false;
  const hour = Number(parts[1] ?? parts[3]), minute = parts[2] ?? parts[4], half = parts[5];
  const exact = ['00', '15', '30', '45'].some(m => m.startsWith(minute));
  return at => {
    const h = Math.floor(at / 60), m = at % 60;
    const sameHour = half ? h === hour % 12 + (half === 'p' ? 12 : 0)
      : h === hour || (hour > 0 && hour <= 12 && h % 12 === hour % 12);
    // 5:20 isn't a time we can save, so offer the quarter hours around it.
    return sameHour && (exact ? String(m).padStart(2, '0').startsWith(minute)
      : Math.abs(m - Number(minute.padEnd(2, '0'))) < STEP);
  };
}

function matches({ value, name }: Option, query: string) {
  const text = query.trim().toLowerCase();
  return !text || (value === 'open' ? name.toLowerCase().startsWith(text) : typedTime(text)(Number(value)));
}

function TimeField({ label, value, options, typed = options, onChange, listClassName }: {
  label: string; value: string; options: Option[];
  /** The order to offer matches in while typing. */
  typed?: Option[];
  onChange: (value: string) => void; listClassName: string;
}) {
  const touch = useTouchCapable();
  const input = useRef<HTMLInputElement>(null);
  const query = useRef('');
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const [typing, setTyping] = useState(false);
  const current = options.find(o => o.value === value)!;
  // A closed field only needs its own label. Load the list just before it opens.
  const shown = typing ? typed : options.filter(o => o === current || (visited && (touch || !o.quarter)));
  const pick = (next: string) => {
    query.current = '';
    onChange(next);
  };
  // Open on the current time with earlier and later ones either side of it.
  useLayoutEffect(() => {
    const list = open && document.getElementById(input.current?.getAttribute('aria-controls') ?? '');
    const row = list && list.querySelector<HTMLElement>('[aria-selected=true]');
    if (row) list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
  }, [open]);
  return (
    <div onPointerEnter={() => setVisited(true)}>
      <Combobox value={value} onValueChange={pick}
        filter={(option, text, [name]) => matches({ value: option, name }, text)}
        onQueryChange={text => {
          // Closing clears the text too. Keep the matches while the list folds away.
          if (text) setTyping(true);
          query.current = text;
        }}
        onOpenChange={next => {
          setOpen(next);
          if (next) { setVisited(true); setTyping(false); }
          // Clicking elsewhere keeps a typed time, as any other text field would.
          const left = !next && query.current && typed.find(o => matches(o, query.current));
          if (left) pick(left.value);
        }}>
        <ComboboxTrigger className="gap-2 pl-3 pr-2.5">
          {/* On touch the list has every quarter hour, so it never needs the keyboard. */}
          <ComboboxInput ref={input} aria-label={label} inputMode={touch ? 'none' : undefined} spellCheck={false}
            placeholder={touch ? current.name : 'Type a time'} wrapperClassName="[&>svg]:hidden"
            className={cn('w-full tabular-nums', value === 'open' && !typing && 'text-muted-foreground')}
            onKeyDown={e => {
              if (e.key === 'Escape') query.current = '';
              if (e.key !== 'Tab' || !query.current) return;
              const active = document.getElementById(e.currentTarget.getAttribute('aria-activedescendant') ?? '');
              const time = active?.querySelector<HTMLElement>('[data-time]')?.dataset.time;
              if (time) pick(time);
            }}/>
        </ComboboxTrigger>
        <ComboboxContent className={listClassName}>
          {/* Arrow keys follow the order rows mount in, so a new order needs a new list. */}
          <ComboboxList key={`${visited} ${typing}`} ariaLabel={label}>
            {shown.map(o => (
              <ComboboxItem key={o.value} value={o.value} textValue={o.name}>
                <span data-time={o.value} className="flex items-baseline justify-between gap-4 whitespace-nowrap tabular-nums">
                  {o.name}
                  {o.note && <span className="text-xs text-muted-foreground">{o.note}</span>}
                </span>
              </ComboboxItem>
            ))}
            <ComboboxEmpty>Try a time like {timeName(17 * 60 + 30)}</ComboboxEmpty>
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}

const times = Array.from({ length: DAY / STEP }, (_, i) => i * STEP);
const starts: Option[] = times.map(at => ({ value: String(at), name: timeName(at), quarter: at % 30 > 0 }));
// Typing 8 next to an evening time means 8 PM.
const evenings = [...starts.slice(starts.length / 2), ...starts.slice(0, starts.length / 2)];

export function StartTime({ value, onChange }: { value: number; onChange: (start: number) => void }) {
  return <TimeField label="Start time" value={String(value)} options={starts} typed={value < DAY / 2 ? starts : evenings}
    listClassName="w-44" onChange={v => onChange(Number(v))}/>;
}

export function EndTime({ start, value, onChange }: { start: number; value: number | null; onChange: (end: number | null) => void }) {
  const options = useMemo<Option[]>(() => [
    { value: 'open', name: 'No end time' },
    ...times.slice(1).map(length => {
      const at = (start + length) % DAY;
      return { value: String(at), name: timeName(at), note: lengthName(length), quarter: length % 30 > 0 };
    }),
  ], [start]);
  return <TimeField label="End time" value={value === null ? 'open' : String(value)} options={options}
    listClassName="w-60" onChange={v => onChange(v === 'open' ? null : Number(v))}/>;
}
