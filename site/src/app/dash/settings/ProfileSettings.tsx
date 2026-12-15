import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { call, type PublicProfile } from '@/app/api';
import { A } from '@/app/router';
import { Avatar } from '@/app/ui/avatar';
import { Input } from '@/components/motion/input';
import { Button } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { useChannel } from '../channel';

export function ProfileSettings() {
  const { channel, updateProfile } = useChannel();
  const saved = channel.profile;
  const [name, setName] = useState(saved?.name ?? '');
  const [handle, setHandle] = useState(saved?.handle ?? '');
  const [about, setAbout] = useState(saved?.about ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  if (!saved) return <div role="alert" className="text-sm">
    We couldn’t load your public address. <button className="underline" onClick={() => location.reload()}>Reload profile</button>
  </div>;
  const rename = handle !== saved.handle;
  const locked = saved.renameAt > Date.now();
  const changed = rename || name.trim() !== saved.name || about.trim() !== saved.about;
  const path = '/@' + saved.handle;
  const reset = (data: PublicProfile) => {
    setName(data.name);
    setHandle(data.handle);
    setAbout(data.about);
    setError('');
  };
  return <div className="max-w-xl">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border pb-6">
      <Avatar name={saved.name} src={channel.avatar} size={48}/>
      <div className="min-w-0 flex-1 basis-44">
        <strong className="block truncate text-lg tracking-tight">{saved.name}</strong>
        <A className="inline-flex max-w-full items-center gap-1 text-sm text-brand-ink" href={path} target="_blank" rel="noreferrer">
          <span className="truncate">{location.host}{path}</span><ArrowUpRight size={15} className="shrink-0"/>
        </A>
      </div>
      <CopyButton value={location.origin + path} showLabel labels={{ copy:'Copy link', copied:'Copied' }} className="min-h-11"/>
    </div>
    <form className="mt-6 grid min-w-0 gap-6" onChange={() => { setError(''); setDone(false); }} onSubmit={async e => {
      e.preventDefault();
      if (pending || !changed) return;
      setPending(true);
      setError('');
      try {
        const profile = await call<PublicProfile>('POST', '/v1/account/profile', {
          channel: channel.key, handle, name, about, revision: saved.revision,
        });
        updateProfile(channel.key, profile);
        reset(profile);
        setDone(true);
      } catch (e) { setError((e as Error).message); }
      finally { setPending(false); }
    }}>
      <div>
        <Input label="Username" value={handle} onChange={s => setHandle(s.replace(/^@/, '').toLowerCase())}
          leftIcon={<span className="text-muted-foreground">@</span>}
          readOnly={locked} disabled={pending} maxLength={30} minLength={3} spellCheck={false} autoCapitalize="none"
          aria-describedby="username-hint" autoComplete="off" required/>
        <p id="username-hint" className="mt-2 text-sm leading-5 text-muted-foreground">
          {locked ? 'You can change this again on ' + new Date(saved.renameAt).toLocaleString() + '.'
            : rename ? 'Your previous channel and tip links will still work. You can change this once every 24 hours.'
            : 'Use 3–30 letters or numbers. You can put dots, dashes and underscores in between.'}
        </p>
      </div>
      <Input label="Display name" value={name} disabled={pending} onChange={setName} maxLength={64} required/>
      <Input label="Short bio" value={about} disabled={pending} onChange={setAbout} maxLength={300}
        placeholder="What do you stream and when?"/>
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!changed || !name.trim() || pending}>{pending ? 'Saving…' : rename ? 'Save new address' : 'Save profile'}</Button>
        {changed && <Button type="button" variant="ghost" disabled={pending} onClick={() => reset(saved)}>Cancel</Button>}
        <span role="status" className="text-sm text-muted-foreground">{done && 'Profile saved'}</span>
      </div>
    </form>
  </div>;
}
