// Bring a StreamElements widget in: drop its zip or files, pick which widget
// when there are several, and it opens in the editor. Nothing is saved until
// the editor saves it.
import { useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { FileUpload } from '@/components/motion/file-upload';
import { MorphingModal } from '@/components/motion/morphing-modal';
import { Notice } from '@/app/ui/notice';
import { asCode, type Found, problemWith, readDrop, widgetsIn } from './importWidget';
import type { Code } from './model';

export function ImportDialog({ open, alerts, onClose, onPick }: {
  open: boolean;
  /** Bringing in an alert (it plays from the queue) or an overlay. */
  alerts: boolean;
  onClose: () => void;
  onPick: (code: Code) => void;
}) {
  const [found, setFound] = useState<Found[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const close = () => {
    setFound(null);
    setError(null);
    onClose();
  };

  const read = async (files: File[]) => {
    setReading(true);
    setError(null);
    try {
      const list = widgetsIn(await readDrop(files));
      if (!list.length) {
        setError('No widget in there. A widget is a folder with its JS file, or with its HTML and fields.');
        setFound(null);
      } else if (list.length === 1 && !problemWith(list[0].parts)) {
        onPick(asCode(list[0], alerts));
        close();
      } else {
        setFound(list);
      }
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setReading(false);
    }
  };

  return (
    <MorphingModal viewId={open ? 'import' : null} onClose={close} placement="center" className="w-[min(36rem,calc(100vw-32px))]">
      <div className="flex flex-col gap-4 p-6">
        <div>
          <h2 className="text-xl font-bold tracking-[-0.02em]">Bring in a StreamElements widget</h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Drop the widget’s zip, or its HTML, CSS, JS and fields files. It runs as it is, settings and all.
          </p>
        </div>
        <FileUpload
          variant="centered"
          accept=".zip,.html,.htm,.css,.js,.json,.txt"
          title={reading ? 'Reading…' : 'Drop the zip or files here'}
          description="A bundle with several widgets works too"
          browseLabel="Choose files"
          disabled={reading}
          value={[]}
          onFilesAdded={(_, files) => void read(files)}
        />
        {error && <Notice tone="error">{error}</Notice>}
        {found && (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">{found.length} widgets in there. Which one?</h3>
            <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto">
              {found.map((f) => {
                const problem = problemWith(f.parts);
                return (
                  <li key={f.name} className="flex items-center justify-between gap-4 rounded-xl bg-muted px-4 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{f.name}</p>
                      {problem && <p className="text-sm text-muted-foreground">{problem}</p>}
                    </div>
                    <Button variant="secondary" className="min-h-11 shrink-0" disabled={!!problem} onClick={() => { onPick(asCode(f, alerts)); close(); }}>
                      Open
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </MorphingModal>
  );
}
