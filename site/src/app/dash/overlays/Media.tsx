// Sounds and pictures the streamer uploaded, for alerts and overlay settings.
import { useCallback, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/motion/select';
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
const fits = (kind: MediaKind, name: string) => (kind === 'sound' ? isSound(name) : kind === 'image' ? isPicture(name) : true);
const ACCEPT: Record<MediaKind, string> = {
  cover: 'image/png,image/jpeg,image/gif,image/webp',
  sound: '.mp3,.ogg,.wav,audio/mpeg,audio/ogg,audio/wav',
  image: 'image/*,video/mp4,video/webm',
  any: 'audio/*,image/*,video/mp4,video/webm',
};

const MAX_BYTES = 8 * 1024 * 1024;

export function useMedia() {
  const { api, channel } = useChannel();
  const showToast = useToast();
  const { data, set } = useLoad(() => api.get<MediaFile[]>('media'), [api]);
  const url = useCallback((id?: string) => (id ? `/media/${channel.key}/${encodeURIComponent(id)}` : undefined), [channel.key]);

  const upload = useCallback(async (file: File): Promise<MediaFile | null> => {
    if (file.size > MAX_BYTES) {
      showToast({ title: `${file.name} is too big`, description: 'Files can be up to 8 MB.', status: 'error' });
      return null;
    }
    try {
      const f = await api.upload<MediaFile>(`media?name=${encodeURIComponent(file.name.slice(0, 60))}`, file);
      set((list) => [f, ...(list ?? [])]);
      return f;
    } catch (x) {
      showToast({ title: `Couldn't upload ${file.name}`, description: (x as Error).message, status: 'error' });
      return null;
    }
  }, [api, set, showToast]);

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
export function MediaPick({ media, kind, value, onChange, label, empty = 'None', external, disabled }: {
  media: Media; kind: MediaKind; value?: string; onChange: (id: string | undefined) => void; label: string;
  empty?: string; external?: boolean; disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const list = (media.files ?? []).filter((f) => kind === 'cover' ? /\.(png|jpg|gif|webp)$/i.test(f.id) : fits(kind, f.id));
  const missing = value && media.files && !media.files.some((f) => f.id === value);

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-semibold">{label}</span>
      <div className="flex gap-2">
        <Select disabled={disabled || busy} value={external ? 'external' : missing ? 'missing' : value || 'none'} onValueChange={(v) => onChange(v === 'none' ? undefined : v)} className="min-w-0 flex-1">
          <SelectTrigger className="min-h-11" aria-label={label}>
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
        </Select>
        <Button
          variant="secondary"
          size="icon"
          className="size-11 shrink-0"
          aria-label={`Upload a ${kind === 'sound' ? 'sound' : kind === 'image' || kind === 'cover' ? 'picture' : 'file'}`}
          disabled={disabled || busy}
          onClick={() => input.current?.click()}
        >
          <Upload className="size-4" aria-hidden />
        </Button>
        <input
          ref={input}
          type="file"
          accept={ACCEPT[kind]}
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (kind === 'sound' && (!/\.(mp3|ogg|wav)$/i.test(file.name) || file.size > 3_000_000)) {
              toast({ title: 'Choose an MP3, OGG or WAV file up to 3 MB.', status: 'error' });
              return;
            }
            if (kind === 'cover' && (!ACCEPT.cover.split(',').includes(file.type) || file.size > 3_000_000)) {
              toast({ title: 'Choose a PNG, JPG, GIF or WebP image up to 3 MB.', status: 'error' });
              return;
            }
            setBusy(true);
            const f = await media.upload(file);
            setBusy(false);
            if (f && fits(kind, f.id)) onChange(f.id);
            else if (f) toast({ title: 'That file is the wrong format for this setting.', status: 'error' });
          }}
        />
      </div>
      {missing && <span className="text-sm text-muted-foreground">The file picked before was deleted.</span>}
    </div>
  );
}
