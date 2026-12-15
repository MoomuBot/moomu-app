// The live preview: the real overlay runtime (/overlay-frame), laid out at
// 1920 by 1080 and scaled to fit, fed made-up events. Nothing here reaches
// OBS or the channel's queue.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { type Code, type PreviewSource, sample, SAMPLE_DATA, sampleView } from './model';

export type Backdrop = 'studio' | 'dark' | 'light' | 'checks' | 'clear';

export interface StageHandle {
  /** Play one made-up event. Alert designs get it as an alert, others as a live event. */
  play(kind: string, view?: Partial<AlertView> & Record<string, unknown>, source?: PreviewSource): number | undefined;
  /** Send the design a message of its own, such as a redemption starting to be read. */
  post(m: Record<string, unknown>): void;
  /** Clear whatever alert is on screen. */
  stop(): void;
  /** Press one of the design's buttons (a field of type button). */
  press(field: string): void;
}

export interface AlertView {
  label: string;
  name: string;
  detail: string;
  message?: string;
  durationMs: number;
  imageUrl?: string;
  soundUrl?: string;
  volume?: number;
}

interface Props {
  code: Code;
  values: Record<string, unknown>;
  backdrop?: Backdrop;
  /** Play sounds the alert brings. Off unless the person turned it on. */
  sound?: boolean;
  /** Called when the design has finished with an alert, to play the next. */
  onDone?: () => void;
  /** The frame has the code and is ready for events. */
  onLoaded?: () => void;
  /** A short script error from this marketplace preview. */
  onProblem?: (msg: string) => void;
  className?: string;
  title: string;
}

const W = 1920;
const H = 1080;

/** What makes the frame start over: anything but the values. */
const shape = (c: Code) => [c.html, c.css, c.js, c.fields, c.alerts].join('\u0000');

export const Stage = forwardRef<StageHandle, Props>(function Stage({ code, values, backdrop = 'dark', sound = false, onDone, onLoaded, onProblem, className, title }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const market = code.marketSource === true;
  const port = useRef<MessagePort | null>(null);
  const [scale, setScale] = useState(0);
  const [generation, setGeneration] = useState(0);
  const loaded = useRef(false);
  const current = useRef<{ id: number; view?: AlertView } | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const latest = useRef({ code, values, sound, onDone, onLoaded, onProblem });
  latest.current = { code, values, sound, onDone, onLoaded, onProblem };

  const send = useCallback((m: Record<string, unknown>) => {
    const msg = { moomu: true, ...m };
    if (latest.current.code.marketSource) port.current?.postMessage(msg);
    else frame.current?.contentWindow?.postMessage(msg, '*');
  }, []);
  const playAudio = useCallback((view?: Partial<AlertView>) => {
    audio.current?.pause();
    if (!latest.current.sound || !view?.soundUrl) return;
    const a = new Audio(view.soundUrl);
    a.volume = Math.min(1, Math.max(0, (view.volume ?? 100) / 100));
    audio.current = a;
    void a.play().catch(() => {});
  }, []);

  // Fit 1920 by 1080 into whatever width the stage has.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(el.clientWidth / W);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // New code means a fresh frame: the old code's timers and listeners go with it.
  const codeShape = shape(code);
  useEffect(() => {
    loaded.current = false;
    current.current = null;
    setGeneration((g) => g + 1);
  }, [codeShape]);

  useLayoutEffect(() => {
    const onMessage = (m: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || (port.current ? m.target !== port.current : m.source !== target)) return;
      const f = m.data as { moomuFrame?: boolean; type?: string; id?: number; ok?: boolean; message?: unknown };
      if (!f || f.moomuFrame !== true) return;
      if (market && !port.current) {
        if (m.origin !== 'null' || f.type !== 'ready' || m.ports.length !== 1) return;
        port.current = m.ports[0];
        port.current.onmessage = onMessage;
      } else if (market && f.type === 'ready') return;
      const { code: c, values: v } = latest.current;
      if (f.type === 'ready') {
        send({ type: 'load', html: c.html, css: c.css, js: c.js, fields: c.fields, values: v, alerts: c.alerts, data: SAMPLE_DATA, channel: '', site: market ? '' : location.origin, preview: true, muted: !latest.current.sound });
      } else if (market && f.type === 'problem') {
        if (typeof f.message === 'string' && f.message.length <= 500 && f.message.trim()) {
          latest.current.onProblem?.(f.message.trim());
        }
      } else if (f.type === 'loaded') {
        loaded.current = true;
        latest.current.onLoaded?.();
      } else if (f.type === 'fields' && f.ok === false) {
        // The design can't take new settings in place: start it again.
        loaded.current = false;
        setGeneration((g) => g + 1);
      } else if (f.type === 'shown' && current.current?.id === f.id) {
        if (current.current?.view) {
          playAudio(current.current.view);
          current.current.view = undefined;
        }
      } else if (f.type === 'done' && current.current?.id === f.id) {
        current.current = null;
        latest.current.onDone?.();
      }
    };
    addEventListener('message', onMessage);
    return () => {
      removeEventListener('message', onMessage);
      port.current?.close();
      port.current = null;
      loaded.current = false;
      current.current = null;
    };
  }, [send, playAudio, generation, market]);

  // Settings change in place when the design allows it.
  useEffect(() => {
    if (loaded.current) send({ type: 'fields', values });
  }, [values, send]);

  useEffect(() => {
    if (!sound) audio.current?.pause();
    send({ type: 'mute', muted: !sound });
  }, [sound, send]);
  useEffect(() => () => audio.current?.pause(), []);

  useImperativeHandle(ref, () => ({
    play(kind, view, source) {
      if (!loaded.current) return undefined;
      const event = sample(kind, source);
      const id = event.seq as number;
      if (latest.current.code.alerts) {
        const base = sampleView(kind, source) ?? { label: kind, name: 'Pebble', detail: '' };
        const full: AlertView = { ...base, message: (event.message as string | undefined) ?? undefined, durationMs: 5000, ...view };
        current.current = { id, view: full };
        const { label, name, detail, message, durationMs, volume } = full;
        const display = { label, name, detail, message, durationMs, volume };
        send({ type: 'alert', id, event, view: latest.current.code.marketSource ? display : full, eventSound: !!full.soundUrl });
      } else {
        playAudio(view);
        send({ type: 'event', event, eventSound: !!view?.soundUrl });
      }
      return id;
    },
    post(m) {
      send(m);
    },
    stop() {
      if (current.current) send({ type: 'stop', id: current.current.id });
      current.current = null;
      audio.current?.pause();
    },
    press(field) {
      send({ type: 'button', field, value: '' });
    },
  }), [send, playAudio]);

  return (
    <div
      ref={box}
      className={cn(
        'relative aspect-video w-full overflow-hidden rounded-2xl',
        backdrop === 'studio' && 'stage-studio',
        backdrop === 'dark' && 'bg-[#0b0c10]',
        backdrop === 'light' && 'bg-[#eef2ee]',
        backdrop === 'checks' && 'stage-checks',
        className,
      )}
    >
      {scale > 0 && (
        <iframe
          key={market ? `market-${generation}` : generation}
          ref={frame}
          title={title}
          src={market ? '/overlay-frame?market=1' : '/overlay-frame'}
          sandbox="allow-scripts"
          referrerPolicy={market ? 'no-referrer' : undefined}
          tabIndex={-1}
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
          // A frame whose color scheme differs from the page's gets painted white.
          style={{ width: W, height: H, transform: `scale(${scale})`, colorScheme: 'light' }}
        />
      )}
    </div>
  );
});
