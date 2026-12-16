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
  /** Keep the current iframe while typing in the code editor. */
  deferCode?: boolean;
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

const sameSource = (a: Code, b: Code) =>
  a.html === b.html && a.css === b.css && a.js === b.js && a.fields === b.fields && a.alerts === b.alerts;

// A successful save echoes the same fields in a new object. Resending those
// fields restarts widgets that don't support in-place updates.
function sameValues(a: Props['values'], b: Props['values']) {
  if (a === b) return true;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k =>
    Object.hasOwn(b, k) && (Object.is(a[k], b[k]) ||
      (typeof a[k] === 'object' && typeof b[k] === 'object' && JSON.stringify(a[k]) === JSON.stringify(b[k]))));
}

export const Stage = forwardRef<StageHandle, Props>(function Stage({ code, deferCode, values, backdrop = 'dark', sound = false, onDone, onLoaded, onProblem, className, title }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const market = code.marketSource === true;
  const port = useRef<MessagePort | null>(null);
  const [scale, setScale] = useState(0);
  const [generation, setGeneration] = useState(0);
  const source = useRef(code);
  const sent = useRef<Props['values'] | null>(values);
  const requiresReload = useRef(false);
  const reloadTimer = useRef(0);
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
  useEffect(() => {
    if (sameSource(source.current, code)) return;
    const restart = () => {
      source.current = code;
      requiresReload.current = false;
      loaded.current = false;
      current.current = null;
      setGeneration(g => g + 1);
    };
    if (!deferCode) return restart();
    const timer = window.setTimeout(restart, 400);
    return () => window.clearTimeout(timer);
  }, [code, deferCode]);

  const syncFields = useCallback(() => {
    const next = latest.current.values;
    if (!loaded.current || (sent.current && sameValues(sent.current, next))) return;
    if (requiresReload.current) {
      window.clearTimeout(reloadTimer.current);
      reloadTimer.current = window.setTimeout(() => {
        loaded.current = false;
        setGeneration(g => g + 1);
      }, 220);
    } else {
      sent.current = next;
      send({ type: 'fields', values: next });
    }
  }, [send]);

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
        source.current = c;
        sent.current = v;
        send({ type: 'load', html: c.html, css: c.css, js: c.js, fields: c.fields, values: v, alerts: c.alerts, data: SAMPLE_DATA, channel: '', site: market ? '' : location.origin, preview: true, muted: !latest.current.sound });
      } else if (market && f.type === 'problem') {
        if (typeof f.message === 'string' && f.message.length <= 500 && f.message.trim()) {
          latest.current.onProblem?.(f.message.trim());
        }
      } else if (f.type === 'loaded') {
        loaded.current = true;
        syncFields();
        latest.current.onLoaded?.();
      } else if (f.type === 'fields' && f.ok === false) {
        // The design can't take new settings in place: start it again.
        if (!loaded.current) return;
        requiresReload.current = true;
        sent.current = null;
        syncFields();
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
      window.clearTimeout(reloadTimer.current);
      port.current?.close();
      port.current = null;
      loaded.current = false;
      current.current = null;
    };
  }, [send, playAudio, generation, market, syncFields]);

  // One preview update per frame. Legacy widgets need a full reload, so
  // wait for the slider to settle before recreating the sandbox.
  useEffect(() => {
    if (!loaded.current) return;
    const frameId = requestAnimationFrame(syncFields);
    return () => cancelAnimationFrame(frameId);
  }, [values, syncFields]);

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
