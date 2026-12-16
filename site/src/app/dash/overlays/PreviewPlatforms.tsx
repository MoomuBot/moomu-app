import { Tooltip } from '@/components/motion/tooltip';
import { Button } from '@/components/motion/button/base';
import { Coins } from 'lucide-react';
import { BRANDS, Mark, Named } from '@/app/brand/platforms';
import { previewSource, previewSources, type PreviewSource } from './model';

/** This choice replays a local sample, never a live alert or a scope change. */
export function PreviewPlatforms({ kind, preferred, choose }: {
  kind: string; preferred?: string; choose: (source: PreviewSource) => void;
}) {
  const sources = previewSources(kind);
  const selected = previewSource(kind, preferred);
  if (sources.length === 1) return <Named brand={selected} className="gap-2 text-sm text-muted-foreground" markClass="size-4" />;
  return <span className="inline-flex items-center gap-1" role="group" aria-label="Preview platform">
    {sources.map(source => {
      const label = source === 'stripe' ? 'Moomu tips' : BRANDS[source].name;
      return <Tooltip key={source} content={label}><Button variant="ghost" size="icon" type="button" aria-label={`Preview ${label}`}
        className="aria-pressed:bg-primary/10 aria-pressed:text-brand-ink aria-pressed:inset-ring aria-pressed:inset-ring-primary/35"
        aria-pressed={source === selected} onClick={() => choose(source)}>
        {source === 'stripe' ? <Coins aria-hidden className="size-4" /> : <Mark brand={source} />}
      </Button></Tooltip>;
    })}
  </span>;
}
