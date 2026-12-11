// Sounds and images a streamer uploads, and the controls that pick them:
// one per alert on Alerts, and the sound rules an overlay can have.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isSound, isVideo, mediaUrl, type MediaFile, type OverlaySound, type SoundOn } from './api';
import { useChannel } from './channel';
import { Select } from './dropdown';
import { ArmedButton, errorText, Icon, useToast } from './ui';

/** The channel's uploads, with upload and delete. `null` while loading. */
export function useMedia() {
  const ch = useChannel();
  const toast = useToast();
  const [media, setMedia] = useState<MediaFile[] | null>(null);
  useEffect(() => {
    setMedia(null);
    api.media(ch.key).then(setMedia).catch(() => setMedia([]));
  }, [ch.key]);
  const upload = useCallback(async (file: File): Promise<MediaFile | null> => {
    try {
      const added = await api.uploadMedia(ch.key, file);
      setMedia((m) => [added, ...(m ?? []).filter((x) => x.id !== added.id)]);
      toast(`${added.name} uploaded`);
      return added;
    } catch (x) { toast(errorText(x), true); return null; }
  }, [ch.key, toast]);
  const remove = useCallback(async (id: string) => {
    try {
      setMedia(await api.deleteMedia(ch.key, id));
      toast('File deleted. Nothing plays it any more.');
      return true;
    } catch (x) { toast(errorText(x), true); return false; }
  }, [ch.key, toast]);
  return { media, upload, remove };
}

export function playSound(key: string, id: string, volume: number) {
  try {
    const a = new Audio(mediaUrl(key, id));
    a.volume = Math.min(1, Math.max(0, volume));
    void a.play().catch(() => {});
  } catch { /* no audio here */ }
}

/** A 0 to 100 slider with its value. */
export function Range({ label, value, disabled, onChange }: { label: string; value: number; disabled?: boolean; onChange(n: number): void }) {
  return (
    <span className="slider">
      <input type="range" min={0} max={100} step={5} aria-label={label} value={value} disabled={disabled}
        style={{ '--p': value + '%' } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="mono faint">{value}%</span>
    </span>
  );
}

const SOUND_TYPES = 'audio/mpeg,audio/ogg,audio/wav,.mp3,.ogg,.wav';
const IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp';
const CLIP_TYPES = SOUND_TYPES + ',video/mp4,video/webm,.mp4,.webm';
type What = 'sound' | 'image' | 'clip';
const kindOf = (id: string): What => (isSound(id) ? 'sound' : isVideo(id) ? 'clip' : 'image');
const fits = (what: What, id: string) => (what === 'clip' ? kindOf(id) !== 'image' : kindOf(id) === what);
const HINT: Record<What, string> = {
  sound: 'MP3, OGG or WAV, up to 3 MB',
  image: 'PNG, JPG, GIF or WebP, up to 3 MB',
  clip: 'A sound (MP3, OGG or WAV, up to 3 MB) or a video (MP4 or WebM, up to 10 MB)',
};
const ACCEPT: Record<What, string> = { sound: SOUND_TYPES, image: IMAGE_TYPES, clip: CLIP_TYPES };

/** Play an uploaded sound or video file once, to hear it. */
export function previewMedia(key: string, id: string, volume: number) {
  if (isSound(id)) { playSound(key, id, volume); return; }
  window.open(mediaUrl(key, id), '_blank', 'noopener');
}

/** Choose an uploaded sound, image or clip, upload a new one, or delete one. */
export function MediaPick({ what, id, value, files, volume, disabled, onPick, onUpload, onDelete }: {
  what: What; id: string; value?: string; files: MediaFile[] | null; volume: number; disabled?: boolean;
  onPick(v: string | undefined): void; onUpload(f: File): Promise<MediaFile | null>; onDelete(id: string): Promise<unknown>;
}) {
  const ch = useChannel();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const list = files?.filter((f) => fits(what, f.id)) ?? null;
  const known = !value || !list || list.some((f) => f.id === value);
  return (
    <span className="media-pick">
      {what !== 'image' && value && (
        <button className="icon-btn" type="button" aria-label={isVideo(value) ? 'Open the video' : 'Play the sound'} title="Play" disabled={disabled} onClick={() => previewMedia(ch.key, value, volume / 100)}><Icon id="play" /></button>
      )}
      {value && known && (
        <ArmedButton className="sm icon bare" armedText="Delete?" disabled={disabled} onConfirm={() => void onDelete(value)}><Icon id="trash" /></ArmedButton>
      )}
      <Select id={id} className="sm" value={value ?? ''} disabled={!list || disabled} onChange={(v) => onPick(v || undefined)}
        options={[{ value: '', label: 'None' }, ...(known ? [] : [{ value: value!, label: 'A deleted file' }]), ...(list ?? []).map((f) => ({ value: f.id, label: f.name }))]} />
      <button className="btn sm" type="button" disabled={busy || disabled} onClick={() => input.current?.click()}
        title={HINT[what]}>
        <Icon id="upload" />{busy ? 'Uploading' : 'Upload'}
      </button>
      <input ref={input} type="file" hidden accept={ACCEPT[what]}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setBusy(true);
          const added = await onUpload(f);
          setBusy(false);
          if (added) onPick(added.id);
        }} />
    </span>
  );
}

export const SOUND_ON: { id: SoundOn; label: string; alerts?: boolean }[] = [
  { id: 'alert', label: 'Every alert', alerts: true },
  { id: 'follow', label: 'A follow' },
  { id: 'subscriber', label: 'A sub' },
  { id: 'communityGift', label: 'Gifted subs' },
  { id: 'cheer', label: 'Bits' },
  { id: 'raid', label: 'A raid' },
  { id: 'redemption', label: 'A reward' },
  { id: 'chat', label: 'A chat message' },
  { id: 'any', label: 'Anything' },
];
const MAX_SOUNDS = 12;

/** Sounds an overlay plays when something happens, each with its own volume. */
export function SoundRules({ sounds, alerts, files, disabled, onChange, onUpload }: {
  sounds: OverlaySound[]; alerts: boolean; files: MediaFile[] | null; disabled?: boolean;
  onChange(s: OverlaySound[]): void; onUpload(f: File): Promise<MediaFile | null>;
}) {
  const ch = useChannel();
  const input = useRef<HTMLInputElement>(null);
  const audio = files?.filter((f) => isSound(f.id)) ?? [];
  const at = (i: number, patch: Partial<OverlaySound>) => onChange(sounds.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const fresh = (media: string): OverlaySound => ({ on: alerts ? 'alert' : 'chat', media, volume: 0.8 });
  return (
    <div className="sound-rules">
      {sounds.length > 0 && (
        <ul className="grp sound-list">
          {sounds.map((s, i) => (
            <li key={i} className="sound-rule">
              <Select<SoundOn> className="sm" label="When" value={s.on} disabled={disabled} onChange={(v) => at(i, { on: v })}
                options={SOUND_ON.filter((x) => !x.alerts || alerts || x.id === s.on).map((x) => ({ value: x.id, label: x.label }))} />
              <Select className="sm" label="Sound" value={s.media} disabled={disabled} onChange={(v) => at(i, { media: v })}
                options={[...(!audio.some((m) => m.id === s.media) ? [{ value: s.media, label: s.media ? 'A deleted file' : 'Pick a sound' }] : []), ...audio.map((m) => ({ value: m.id, label: m.name }))]} />
              <span className="slider">
                <input type="range" min={0} max={1} step={0.05} aria-label="Volume" value={s.volume} disabled={disabled}
                  style={{ '--p': s.volume * 100 + '%' } as React.CSSProperties} onChange={(e) => at(i, { volume: Number(e.target.value) })} />
                <span className="mono faint">{Math.round(s.volume * 100)}%</span>
              </span>
              <span className="sound-rule-end">
                <button className="icon-btn" type="button" aria-label="Play" disabled={!s.media} onClick={() => playSound(ch.key, s.media, s.volume)}><Icon id="play" /></button>
                <button className="icon-btn" type="button" aria-label="Remove this sound" disabled={disabled} onClick={() => onChange(sounds.filter((_, j) => j !== i))}><Icon id="trash" /></button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="sound-add">
        {audio.length > 0 && (
          <button className="btn sm" type="button" disabled={disabled || sounds.length >= MAX_SOUNDS} onClick={() => onChange([...sounds, fresh(audio[0].id)])}>
            <Icon id="plus" />Add a sound
          </button>
        )}
        <button className="btn sm" type="button" disabled={disabled || sounds.length >= MAX_SOUNDS} onClick={() => input.current?.click()}>
          <Icon id="upload" />{audio.length ? 'Upload a sound' : 'Upload your first sound'}
        </button>
        <input ref={input} type="file" hidden accept={SOUND_TYPES} onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const added = await onUpload(f);
          if (added) onChange([...sounds, fresh(added.id)]);
        }} />
      </div>
    </div>
  );
}
