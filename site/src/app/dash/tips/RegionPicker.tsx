import { useMemo } from 'react';
import {
  Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger,
} from '@/components/motion/combobox';

function names(type: 'currency' | 'region', locale?: string) {
  try { return new Intl.DisplayNames(locale, { type }); } catch { return null; }
}

const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** The API decides eligibility. Search only among those codes and their localized and English names. */
export function RegionPicker({ kind, codes, value, onChange, disabled }: {
  kind: 'country' | 'currency'; codes: string[]; value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const country = kind === 'country';
  const label = country ? 'Account country' : 'Base currency';
  const options = useMemo(() => {
    const type = country ? 'region' : 'currency';
    const local = names(type);
    const english = names(type, 'en');
    return codes.map(code => {
      const name = local?.of(code) || code;
      const keywords = [name, english?.of(code) || '', code === 'GB' ? 'UK' : ''].map(normalize);
      return { code, name, keywords };
    }).sort((a, b) => country ? a.name.localeCompare(b.name) : a.code.localeCompare(b.code));
  }, [codes, country]);

  return (
    <Combobox value={value} disabled={disabled} onValueChange={onChange}
      filter={(code, query, [, ...keywords]) => {
        const q = normalize(query.trim());
        // An exact code should select that country even when other names contain it.
        if (q.length === (country ? 2 : 3) && codes.includes(q.toUpperCase())) return code.toLowerCase() === q;
        return code.toLowerCase().startsWith(q) || keywords.some(k => k.includes(q));
      }}>
      <ComboboxTrigger className="h-(--control-height) min-w-0 rounded-lg border-border-strong bg-background px-3">
        <ComboboxInput aria-label={label} placeholder={country ? 'Find your country' : 'Find a currency'} spellCheck={false} />
      </ComboboxTrigger>
      <ComboboxContent className="rounded-xl bg-card shadow-lg">
        <ComboboxList ariaLabel={label}>
          {options.map(({ code, name, keywords }) => (
            <ComboboxItem key={code} value={code} keywords={keywords} className="min-h-(--control-compact)"
              textValue={country || code === name ? name : code + ' · ' + name}>
              <span className="flex items-center gap-3">
                <span className="w-8 shrink-0 font-mono text-xs font-medium">{code}</span>
                {name !== code && <span>{name}</span>}
              </span>
            </ComboboxItem>
          ))}
          <ComboboxEmpty>{country ? 'No supported country matches. Try a name or country code.' : 'No matching currency. Try a name or currency code.'}</ComboboxEmpty>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
