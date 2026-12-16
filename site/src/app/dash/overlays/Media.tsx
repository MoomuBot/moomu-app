import {Crop, frames, type Frame} from './Crop';
// Sounds and pictures the streamer uploaded, for alerts and overlay settings.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AttachmentUploadItem } from '@/components/motion/attachment-upload';
import { FileDrop } from '@/app/ui/FileDrop';
import { MorphSelect as Select, MorphSelectContent as SelectContent, MorphSelectItem as SelectItem, MorphSelectTrigger as SelectTrigger, MorphSelectValue as SelectValue } from '@/components/motion/select-morph';
import { useToast } from '@/app/toasts';
import { useChannel } from '../channel';
import { useLoad } from '../load';
import type { MediaFile } from './model';

export type MediaKind = 'cover' | 'sound' | 'image' | 'any';

const SOUND = /\.(mp3|ogg|wav|m4a|aac|webm)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
const VIDEO = /\.(mp4|webm|mov)$/i;
export const isSound = (name: string) => SOUND.test(name) && !/\.webm$/i.test(name);
export const isPicture = (name: string) => IMAGE.test(name) || VIDEO.test(name);
const fits = (kind: MediaKind, name: string) => (kind === 'sound' ? isSound(name) : kind === 'image' ? isPicture(name)
  : kind === 'cover' ? /\.(png|jpe?g|gif|webp)$/i.test(name) : true);
const PICTURES = '.png,.jpg,.jpeg,.gif,.webp,image/png,image/jpeg,image/gif,image/webp';
const SOUNDS = '.mp3,.ogg,.wav,audio/mpeg,audio/ogg,audio/wav';
const VIDEOS = '.mp4,.webm,video/mp4,video/webm';
const ACCEPT: Record<MediaKind, string> = {
  cover: PICTURES, sound: SOUNDS, image: [PICTURES, VIDEOS].join(','), any: [PICTURES, SOUNDS, VIDEOS].join(','),
};
const HELP: Record<MediaKind, string> = {
  cover: 'PNG, JPG, GIF or WebP · 20 MB max before cropping',
  sound: 'MP3, OGG or WAV · 3 MB max',
  image: 'PNG, JPG, GIF or WebP up to 3 MB · MP4 or WebM up to 8 MB',
  any: 'Images or audio up to 3 MB · MP4 or WebM up to 8 MB',
};

const MAX_BYTES = 8 * 1024 * 1024;

export function useMedia() {
  const { api, channel } = useChannel();
  const showToast = useToast();
  const { data, set } = useLoad(() => api.get<MediaFile[]>('media'), [api]);
  const url = useCallback((id?: string) => (id ? `/media/${channel.key}/${encodeURIComponent(id)}` : undefined), [channel.key]);

  const upload = useCallback(async (file: File, progress: (sent: number) => void): Promise<MediaFile> => {
    const f = await api.upload<MediaFile>(`media?name=${encodeURIComponent(file.name.slice(0, 60))}`, file, progress);
    set((list) => [f, ...(list ?? []).filter(old => old.id !== f.id)]);
    return f;
  }, [api, set]);

  const remove = useCallback(async (id: string) => {
    try {
      set(await api.post<MediaFile[]>(`media/${encodeURIComponent(id)}/delete`));
    } catch (x) {
      showToast({ title: 'Couldn’t delete that file', description: (x as Error).message, status: 'error' });
    }
  }, [api, set, showToast]);

  return { files: data, upload, remove, url };
}

export type Media = ReturnType<typeof useMedia>;

/** Pick an uploaded file of one kind, or upload a new one right here. */
export function MediaPick({ frame, media, kind, value, onChange, label, empty = 'None', external, disabled }: {
  frame?:Frame; media: Media; kind: MediaKind; value?: string; onChange: (id: string | undefined) => void; label: string;
  empty?: string; external?: boolean; disabled?: boolean;
}) {
  const [crop, choose]=useState<File>();
  const [transfer, show] = useState<AttachmentUploadItem>();
  const busy = transfer?.status === 'uploading';
  const list = (media.files ?? []).filter((f) => fits(kind, f.id));
  const missing = value && media.files && !media.files.some((f) => f.id === value);
  const selected = list.find(f => f.id === value);
  const item = (file: MediaFile): AttachmentUploadItem => ({
    id: file.id, name: file.name, size: file.size,
    kind: IMAGE.test(file.id) ? 'image' : 'file', previewUrl: media.url(file.id),
  });
  const current = useRef({ value, onChange });
  current.current = { value, onChange };
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (transfer?.status !== 'complete') return;
    const timer = setTimeout(() => show(undefined), 1000);
    return () => clearTimeout(timer);
  }, [transfer?.id, transfer?.status]);

  async function add(file: File) {
    if (disabled || busy) return;
    const pending: AttachmentUploadItem = { id: 'pending', name: file.name, kind: 'file', size: file.size };
    if (!file.size || (kind === 'sound' && !/\.(mp3|ogg|wav)$/i.test(file.name))
      || (kind === 'cover' && !PICTURES.split(',').includes(file.type))
      || (!VIDEO.test(file.name) && file.size > 3_000_000)) {
      show({ ...pending, status: 'failed', error: !file.size ? 'This file is empty.' : HELP[kind] });
      return;
    }
    show({ ...pending, status: 'uploading', progress: 0 });
    try {
      const f = await media.upload(file, progress => show({ ...pending, status: 'uploading', progress }));
      if (!live.current || current.current.value !== value) { show(undefined); return; }
      if (!fits(kind, f.id)) {
        show({ ...pending, status: 'failed', error: 'Wrong format for this setting.' });
        return;
      }
      current.current.onChange(f.id);
      show({ ...item(f), status: 'complete' });
    } catch (e) {
      show({ ...pending, status: 'failed', file, error: (e as Error).message });
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="text-sm font-semibold">{label}</span>
      {frame && <p className="text-sm text-muted-foreground">Recommended {frames[frame][0]} × {frames[frame][1]} px · {frames[frame][2]}</p>}
      {crop && frame && <Crop frame={frame} file={crop} close={()=>choose(undefined)} commit={file=>{choose(undefined);void add(file)}}/>}
      <fieldset disabled={disabled} className="min-w-0">
        <FileDrop label={`Upload · ${label}`} accept={ACCEPT[kind]} compact
          title={busy ? 'Uploading…' : kind === 'cover' ? 'Drop an image or browse' : undefined}
          description={HELP[kind]} disabled={disabled || busy} maxBytes={frame ? 20_000_000 : kind === 'cover' || kind === 'sound' ? 3_000_000 : MAX_BYTES}
          row={transfer ?? (selected && kind === 'cover' ? item(selected) : undefined)}
          onFiles={([file]) => file && (frame ? choose(file) : void add(file))}
          onRetry={transfer?.file ? entry => { if (entry.file) void add(entry.file); } : undefined}
          onRemove={entry => { if (current.current.value === entry.id) current.current.onChange(undefined); }}
        />
      </fieldset>
      {(list.length > 0 || missing || external) &&
        <Select disabled={disabled || busy} value={external ? 'external' : missing ? 'missing' : value || 'none'} onValueChange={(v) => {
          show(undefined);
          onChange(v === 'none' ? undefined : v);
        }} className="min-w-0">
          <SelectTrigger aria-label={label}>
            <SelectValue placeholder={empty} />
          </SelectTrigger>
          <SelectContent>
            {external && <SelectItem value="external" disabled>Widget file</SelectItem>}
            {missing && <SelectItem value="missing" disabled>Missing file</SelectItem>}
            <SelectItem value="none">{empty}</SelectItem>
            {list.map((f) => (
              <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>}
      {missing && <span className="text-sm text-muted-foreground">The file picked before was deleted.</span>}
    </div>
  );
}
