import { Tooltip } from '@/components/motion/tooltip';
import { MuteToggle } from '@/components/motion/mute-toggle';
import { useState } from 'react';
import { Pause, Play, SkipForward } from 'lucide-react';
import { useToast } from '@/app/toasts';
import { StatefulButton } from '@/components/motion/button/stateful';
import { useChannel } from './channel';
import { type AlertQueue, type StreamEvent, useLive } from './live';

export function useReplay() {
  const { api } = useChannel();
  const live = useLive();
  const showToast = useToast();
  return async (e: StreamEvent) => {
    try {
      const queue = await api.post<AlertQueue>(`alerts/replay/${e.seq}`);
      live.setQueue(queue);
      const connected = e.kind === 'redemption' ? queue.redeemOverlaysConnected : queue.overlaysConnected;
      const description = queue.paused ? 'The queue is paused. Resume it in Alerts.' :
        connected === 0 ? 'Waiting for the overlay to connect.' : 'Check your active scene for playback.';
      showToast({ title: 'Replay requested', description, status: 'success' });
    } catch (x) {
      showToast({ title: "That alert can't play right now", description: (x as Error).message, status: 'error' });
    }
  };
}

// Compact controls are only useful when a source is present or the queue has work.
export function Playback({ compact = false }: { compact?: boolean }) {
  const { queue, connected, setQueue } = useLive();
  const { api, can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (!connected || !queue) return null;
  if (compact && !queue.overlaysConnected && !queue.queued && !queue.paused && !queue.muted) return null;

  const act = async (what: 'pause' | 'resume' | 'mute' | 'unmute' | 'skip', done: string) => {
    setBusy(what);
    try {
      const guard = what === 'skip' ? { expectedSeq: queue.playing } : undefined;
      setQueue(await api.post<AlertQueue>(`alerts/${what}`, guard));
      showToast({ title: done });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const waiting = queue.queued;
  const where = queue.overlaysConnected;
  const line = queue.paused
    ? 'Alerts paused'
    : !where ? 'Open your alert source in OBS or Meld Studio to start playback'
    : queue.playing !== null ? 'Playing an alert' : 'Alert playback';

  return (
    <div className="playback" data-compact={compact}>
      <p className="text-sm leading-6" role="status">
        {line}{waiting > 0 && ` · ${waiting} waiting`}
        {queue.muted && ' · Muted'}
      </p>
      {can.moderate && (
        <div className="playback-actions">
          <StatefulButton state={busy === "pause" || busy === "resume" ? "loading" : "idle"} loadingText={queue.paused ? "Resume" : "Pause"} variant="secondary" disabled={!!busy}
            onClick={() => act(queue.paused ? 'resume' : 'pause', queue.paused ? 'Alert queue resumed' : 'Alerts paused. New ones wait.')}>
            {queue.paused ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
            {queue.paused ? 'Resume' : 'Pause'}
          </StatefulButton>
          <Tooltip content={queue.muted ? "Unmute alerts" : "Mute alerts"}>
            <MuteToggle labels={{ mute: "Mute alerts" }} muted={queue.muted} disabled={!!busy}
              onMutedChange={muted => act(muted ? "mute" : "unmute", muted ? "Alert sounds are off" : "Alert sounds are back on")}/>
          </Tooltip>
          <StatefulButton state={busy === "skip" ? "loading" : "idle"} loadingText="Skip" variant="secondary" disabled={!!busy || queue.playing === null}
            onClick={() => act('skip', 'Skipped current alert')}>
            <SkipForward className="size-4" aria-hidden /> Skip alert
          </StatefulButton>
        </div>
      )}
    </div>
  );
}
