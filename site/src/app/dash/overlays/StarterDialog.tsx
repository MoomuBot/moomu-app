import { useEffect, useRef, useState } from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Stage, type StageHandle } from './Stage';
import { alertStarters, overlayStarters, type Starter } from './starters';

export function StarterDialog({ alerts, onClose, onPick }: {
  alerts: boolean; onClose: () => void; onPick: (starter: Starter) => void;
}) {
  const options = alerts ? alertStarters : overlayStarters;
  const [selected, select] = useState(options[0]);
  const { code, sample, builtin } = selected;
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<StageHandle>(null);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const replay = () => {
    stage.current?.stop();
    if (builtin === 'chat') stage.current?.press('testChat');
    else stage.current?.play(sample, { durationMs: 600_000 });
  };

  return (
    <dialog ref={dialog} aria-labelledby="starter-title" className="starter" onCancel={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div>
        <header>
          <h2 id="starter-title">{alerts ? 'New alert' : 'New overlay'}</h2>
          <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X /></Button>
        </header>
        <div className="starter-body">
          <div>
            <Stage key={code.name} ref={stage} title={`Preview of ${code.name}`} code={code}
              values={code.values} backdrop="studio" onLoaded={replay} />
            <div className="starter-caption">
              <span>Local preview</span>
              <Button variant="ghost" size="sm" onClick={replay}><RotateCcw /> Replay</Button>
            </div>
          </div>
          <div className="starter-list" role="group" aria-label="Designs">
            {options.map(item => (
              <Button variant="plain" key={item.code.name} type="button" aria-pressed={selected === item} onClick={() => select(item)}>
                <strong>{item.code.name}</strong>
                {selected === item && <Check aria-hidden />}
                <span>{item.description}</span>
              </Button>
            ))}
          </div>
        </div>
        <footer>
          <p>{alerts ? 'Your active alert stays on stream until you switch.' : 'Each overlay gets a separate browser source.'}</p>
          <Button variant="primary" onClick={() => onPick(selected)}>Create {alerts ? 'alert' : 'overlay'}</Button>
        </footer>
      </div>
    </dialog>
  );
}
