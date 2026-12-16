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
  if (sources.length === 1) return <Named brand={selected} className="text-sm text-muted-foreground" />;
  return <span className="inline-flex items-center gap-1" role="group" aria-label="Preview platform">
    {sources.map(source => {
      const label = source === 'stripe' ? 'Moomu tips' : BRANDS[source].name;
      return <Tooltip key={source} content={label}><Button variant="plain" type="button" aria-label={`Preview ${label}`}
        className="inline-grid min-h-9 min-w-9 cursor-pointer place-items-center rounded-md hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-muted aria-pressed:shadow-[inset_0_-2px_var(--brand-ink)] [@media(pointer:coarse)]:size-11"
        aria-pressed={source === selected} onClick={() => choose(source)}>
        {source === 'stripe' ? <Coins aria-hidden className="size-4" /> : <Mark brand={source} />}
      </Button></Tooltip>;
    })}
  </span>;
}
