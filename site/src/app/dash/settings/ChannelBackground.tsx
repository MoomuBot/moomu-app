import { useState } from 'react';
import { A } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Button } from '@/components/motion/button/base';
import { channelAddress } from '@/app/api';
import { useChannel } from '../channel';
import { useView } from '../kit';
import { MediaPick, useMedia } from '../overlays/Media';
import { Loading } from '../page';

const options = [
  { id: 'auto', name: 'Automatic', hint: 'Use your offline banner when available. Show Dusk while live.' },
  { id: 'dusk', name: 'Dusk', hint: 'Always show the mountain landscape.' },
  { id: 'plain', name: 'No image', hint: 'Keep the background dark.' },
  { id: 'image', name: 'My image', hint: 'Choose or upload a wide PNG, JPG, GIF or WebP up to 3 MB. Viewers can see it while you’re live and offline.' },
];

interface Cover { cover: string }

export function ChannelBackground() {
  const v = useView<Cover>('channel-cover');
  return <Loading data={v.view} error={v.error} retry={v.reload}>
    {current => <Picker saved={current.cover} onSave={value => v.set(value)} />}
  </Loading>;
}

function Picker({ saved, onSave }: { saved: string; onSave: (v: Cover) => void }) {
  const { api, channel } = useChannel();
  const media = useMedia();
  const toast = useToast();
  const [choice, setChoice] = useState(options.find(o => o.id === saved)?.id ?? 'image');
  const [file, setFile] = useState(saved.includes('.') ? saved : undefined);
  const [busy, setBusy] = useState(false);
  const value = choice === 'image' ? file : choice;
  const preview = choice === 'image' ? media.url(file) : choice === 'plain' ? undefined : '/assets/dusk.webp';

  async function save() {
    if (!value || busy) return;
    setBusy(true);
    try {
      onSave(await api.post<Cover>('channel-cover', { cover: value }));
      toast({ title: 'Channel cover saved', description: 'The public page may take up to 30 seconds to update.' });
    } catch (error) {
      toast({ title: 'Couldn’t save this cover', description: (error as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return <div className="flex max-w-3xl flex-col gap-5">
    <div aria-label="Live cover preview" role="img" className="relative isolate flex aspect-[2.7] items-end overflow-hidden rounded-xl bg-[#130f14] p-[6%] text-white">
      {preview && <img className="absolute inset-0 -z-20 size-full object-cover object-[66%_50%]" alt="" src={preview}/>}
      <div className="absolute inset-0 -z-10 bg-linear-to-r from-black/65 to-transparent"/>
      <span className="truncate text-4xl font-semibold tracking-tighter sm:text-6xl">{channel.name || channel.login}</span>
    </div>
    <fieldset disabled={busy} className="flex flex-wrap gap-2">
      <legend className="sr-only">Cover style</legend>
      {options.map(o => <label key={o.id} className="cursor-pointer">
        <input type="radio" className="peer sr-only" name="cover" checked={choice === o.id} onChange={() => setChoice(o.id)}/>
        <span className="block rounded-md bg-muted px-4 py-3 text-sm font-medium peer-checked:bg-foreground peer-checked:text-background peer-focus-visible:outline-2">{o.name}</span>
      </label>)}
    </fieldset>
    <p className="text-sm text-muted-foreground">{options.find(o => o.id === choice)?.hint}</p>
    {choice === 'image' && <MediaPick media={media} kind="cover" label="Cover image" value={file} onChange={setFile}/>}
    <div className="flex flex-wrap items-center gap-5">
      <Button disabled={!value || value === saved || busy} onClick={save}>{busy ? 'Saving…' : 'Save cover'}</Button>
      {channel.profile && <A className="text-sm text-brand-ink" href={'/' + channelAddress(channel)} target="_blank" rel="noreferrer">View channel ↗</A>}
    </div>
  </div>;
}
