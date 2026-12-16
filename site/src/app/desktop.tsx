import { PageLoader } from '@/app/ui/PageLoader';
import { Tooltip } from '@/components/motion/tooltip';
import { Picker } from '@/app/ui/Picker';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight } from 'lucide-react';
import { call } from './api';
import './desktop.css';

export const apps = [
  { id:'chat', name:'Chat', text:'Read Kick, Twitch and YouTube together. Choose where to reply, find an emote and moderate each chat.' },
  { id:'control', name:'Control', text:'Customize your overview with live activity, stream details and music. Edit titles, run alerts and manage song requests.' },
] as const;
export type DesktopApp = typeof apps[number];
const builds = [
  ['Windows x64','x64-setup.exe'],
  ['Mac · Apple silicon','aarch64.dmg'],
  ['Mac · Intel','x64.dmg'],
  ['Linux · AppImage','amd64.AppImage'],
  ['Linux · Debian','amd64.deb'],
] as const;
const guess = () => {
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad/.test(ua)) return -1;
  if (/Windows/.test(ua)) return 0;
  if (/Linux/.test(ua)) return 3;
  // Safari reports Intel on both architectures. Ask Mac owners instead.
  return -1;
};

const pending = new Map<string, Promise<string>>();
function release(id: string) {
  const previous = pending.get(id);
  if (previous) return previous;
  const result = call<{version:string}>('GET','/v1/desktop/' + id).then(r => {
    if (!/^\d+\.\d+\.\d+$/.test(r.version)) throw new Error('Invalid version');
    return r.version;
  }).finally(() => pending.delete(id));
  pending.set(id, result);
  return result;
}

export function Installer({ app }: { app: DesktopApp }) {
  const ref = useRef<HTMLDivElement>(null);
  const [target,setTarget] = useState(guess);
  const [build,setBuild] = useState<{id:string;version:string}>();
  const releasePage = 'https://github.com/MoomuBot/moomu-' + app.id + '/releases';
  const version = build?.id === app.id && build.version;
  const file = version && target >= 0 ? 'Moomu-' + app.name + '_' + version + '_' + builds[target][1] : '';
  useEffect(() => {
    let current = true;
    const element = ref.current!;
    const load = () => release(app.id).then(
      version => { if (current) setBuild({id:app.id,version}); },
      () => { if (current) setBuild({id:app.id,version:''}); },
    );
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      void load();
    },{rootMargin:'400px'});
    observer.observe(element);
    return () => { current = false; observer.disconnect(); };
  },[app.id]);
  return <div className="get-desktop" ref={ref}>
    {version !== '' && <>
      <Picker disabled={!version} label={'Installer for Moomu ' + app.name} value={target} onChange={v=>setTarget(Number(v))}
      options={[{value:-1,label:'Choose system'},...builds.map(([label],value)=>({label,value}))]}/>
    </>}
    {build?.id !== app.id ? <span className="desktop-pending"><PageLoader size="inline" label="Checking latest release"/></span> : <span><Tooltip content={file || 'All installers on GitHub'}><a href={file ? releasePage + '/download/v' + version + '/' + file : releasePage + '/latest'}>
      {file ? <><ArrowDownToLine size={16}/>Download {app.name}</> : <>Get {app.name} on GitHub <ArrowUpRight size={15}/></>}
    </a></Tooltip>
    {version && <a className="desktop-release" href={releasePage + '/tag/v' + version} aria-label={'Moomu ' + app.name + ' ' + version + ' release notes'}>v{version}</a>}</span>}
  </div>;
}
