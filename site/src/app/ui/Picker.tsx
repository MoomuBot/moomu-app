import { MorphSelect, MorphSelectContent, MorphSelectItem, MorphSelectTrigger, MorphSelectValue } from '@/components/motion/select-morph';
import { cn } from '@/lib/utils';

interface Option {
  value: string | number;
  label: string;
  disabled?: boolean;
}

export function Picker({ id, label, value, options, onChange, disabled, className }: {
  id?: string; label: string; value: string | number; options: Option[];
  onChange: (value: string) => void; disabled?: boolean; className?: string;
}) {
  return <MorphSelect className={cn('pick-field min-w-0', className)} value={String(value)}
    disabled={disabled} onValueChange={onChange}>
    <MorphSelectTrigger id={id} aria-label={label}><MorphSelectValue className="block truncate"/></MorphSelectTrigger>
    <MorphSelectContent>
      {options.map(o=><MorphSelectItem key={o.value} value={String(o.value)} disabled={o.disabled}>{o.label}</MorphSelectItem>)}
    </MorphSelectContent>
  </MorphSelect>;
}
