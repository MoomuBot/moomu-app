import { Picker } from '@/app/ui/Picker';
import { Button } from '@/components/motion/button/base';
import { useEffect, useState, useRef } from 'react';
import { ArrowRight, ArrowDown, ArrowUpRight, Bell, ChartNoAxesCombined, ChevronDown, House, Menu, MessageSquare, X, ZoomIn } from 'lucide-react';
import { Wordmark } from '../brand/logo';
import { apps, Installer } from '../desktop';
import { Mark } from '../brand/platforms';
import { A } from '../router';
import { createGlass } from './glass';
import './landing.css';

const views = [
  { name: 'Home', id: 'overview', icon: House, href: '/app', copy: 'See recent activity across channels, replay a missed alert or review a reward request.' },
  { name: 'Alerts', id: 'alerts', icon: Bell, href: '/app/alerts', copy: 'Try a follow or raid before it goes live. Change designs without replacing your browser source.' },
  { name: 'Chat bot', id: 'commands', icon: MessageSquare, href: '/app/commands', copy: 'Set up replies to common questions, schedule reminders and choose who can run each command.' },
  { name: 'Analytics', id: 'analytics', icon: ChartNoAxesCombined, href: '/app/analytics', copy: 'Compare chat activity and new followers with the previous week or month. Find the days when chat was busiest.' },
];

function Screenshot({ name, file }: { name: string; file: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const src = `/assets/${file}.webp${file === 'control' ? '?v=0.28.0' : file === 'chat' ? '?v=desktop-2' : ''}`;
  return (
    <>
      <Button variant="plain" className="capture" aria-label={`Enlarge Moomu ${name} screenshot`} onClick={() => dialog.current?.showModal()}>
        <img loading="lazy" src={src} alt={`Moomu ${name} with sample channel data`} />
        <ZoomIn aria-hidden />
      </Button>
      <dialog ref={dialog} aria-label={`Moomu ${name}`} onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
        <Button variant="plain" aria-label="Close screenshot" onClick={() => dialog.current?.close()}><X/></Button>
        <img loading="lazy" src={src} alt={`Moomu ${name} with sample channel data`} />
      </dialog>
    </>
  );
}

function Tour() {
  const [view, choose] = useState(views[0]);
  return (
    <section id="tools" className="tour wrap">
      <div className="tour-head">
        <h2>Inside Moomu</h2>
        <div role="group" aria-label="Choose dashboard screenshot">
          {views.map(v => <Button variant="plain" key={v.id} aria-pressed={v === view} onClick={() => choose(v)}>
            <v.icon aria-hidden/>{v.name}
          </Button>)}
        </div>
      </div>
      <Screenshot name={view.name} file={'tour-' + view.id}/>
      <div className="tour-caption">
        <p aria-live="polite">{view.copy}</p>
        <A className="text-link" href={view.href}>Open {view.name} <ArrowRight/></A>
      </div>
    </section>
  );
}

const imports = [
  ['streamelements', 'StreamElements', 'Choose which commands, timers, counters, points, store items, chat stats and stream history to bring over. Keep your existing overlays in OBS or Meld Studio.'],
  ['streamlabs', 'Streamlabs', 'Import commands, past tips, points and watch time from exported files. You’ll need to recreate Cloudbot timers.'],
  ['nightbot', 'Nightbot', 'Bring over public commands using your channel name. Set up timers and spam filters separately.'],
  ['fossabot', 'Fossabot', 'Import custom commands from your public list. Cooldowns, timers and counters need to be set up again.'],
  ['other', 'CSV file', 'Use exported files for commands, points, watch time or past tips. Moomu identifies the data by column names such as Command and Response.'],
];

function SwitchGuide() {
  const [source, setSource] = useState(imports[0]);
  return (
    <section id="switch" className="wrap editorial">
      <div><div className="folio">Switching to Moomu</div><h2>See what <br/>comes with you.</h2></div>
      <div>
        <div className="source-picker">Moving from
          <Picker label="Moving from" value={source[0]} onChange={v=>setSource(imports.find(i=>i[0]===v)??source)}
            options={imports.map(([value,label])=>({value,label}))}/>
        </div>
        <p aria-live="polite">{source[2]}</p>
        <A className="text-link" href={'/app/settings?section=import&from=' + source[0]}>Review import options <ArrowRight/></A>
      </div>
    </section>
  );
}

function Desktop() {
  const [id,setId] = useState(0);
  const current = apps[id];
  return (
    <section id="desktop" className="desktop-story">
      <div className="wrap">
        <div className="desktop-copy">
          <div className="folio">Desktop apps</div>
          <h2>{id === 0 ? <>Keep chat close <br/>while you stream.</> : <>Run the show <br/>from your desktop.</>}</h2>
          <div className="app-options">
            {apps.map((app,i)=><Button variant="plain" key={app.id} aria-pressed={id===i} aria-label={`Moomu ${app.name}`} onClick={()=>setId(i)}>
              <img loading="lazy" src={`/assets/${app.id}-icon.webp`} width="28" height="28" alt=""/>
              <span><span className="app-brand">Moomu </span>{app.name}</span>
            </Button>)}
          </div>
          <p>{current.text}</p>
          <Installer app={current}/>
          <small>Windows, macOS and Linux · <A href="/device">Enter a sign-in code</A></small>
        </div>
        <div className="app-photo"><Screenshot key={current.id} name={current.name} file={current.id}/></div>
      </div>
    </section>
  );
}

function GlassMark() {
  const picture = useRef<HTMLImageElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const image = picture.current!;
    const canvas = surface.current!;
    const stage = canvas.parentElement!;
    const hero = stage.closest<HTMLElement>('.masthead')!;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let renderer: ReturnType<typeof createGlass>;
    let visible = false, ready = false, stopped = false;
    let frame = 0, last = 0, angle = 0;
    let x = 0, y = 0, targetX = 0, targetY = 0;
    const draw = (now: number) => {
      if (!renderer) return;
      const delta = last ? Math.min(48, now - last) : 0;
      last = now;
      angle = (angle + delta * Math.PI / 2700) % (2 * Math.PI);
      const amount = 1 - Math.exp(-delta / 115);
      x += (targetX - x) * amount;
      y += (targetY - y) * amount;
      renderer.draw(angle, x, y);
      if (!canvas.hasAttribute('data-ready')) canvas.setAttribute('data-ready', '');
      frame = requestAnimationFrame(draw);
    };
    const pause = () => {
      cancelAnimationFrame(frame);
      frame = last = 0;
    };
    const sync = () => {
      if (!visible || document.hidden || motion.matches || !ready) {
        pause();
        if (motion.matches) canvas.removeAttribute('data-ready');
        return;
      }
      if (!renderer) {
        renderer = createGlass(canvas, image);
        if (!renderer) return;
        renderer.resize(stage.clientWidth);
      }
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const loaded = () => {
      if (stopped) return;
      ready = true;
      sync();
    };
    const lost = (e: Event) => {
      e.preventDefault();
      pause();
      renderer = undefined;
      ready = false;
      canvas.removeAttribute('data-ready');
    };
    const move = (e: PointerEvent) => {
      if (!frame || e.pointerType !== 'mouse') return;
      targetX = 2 * e.clientX / window.innerWidth - 1;
      targetY = 2 * e.clientY / window.innerHeight - 1;
    };
    const reset = () => { targetX = targetY = 0; };
    const visibility = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    const size = new ResizeObserver(([entry]) => renderer?.resize(entry.contentRect.width));
    visibility.observe(stage);
    size.observe(stage);
    image.decode().then(loaded, () => {});
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', loaded);
    hero.addEventListener('pointermove', move);
    hero.addEventListener('pointerleave', reset);
    document.addEventListener('visibilitychange', sync);
    motion.addEventListener('change', sync);
    return () => {
      stopped = true;
      pause();
      visibility.disconnect();
      size.disconnect();
      renderer?.dispose();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', loaded);
      hero.removeEventListener('pointermove', move);
      hero.removeEventListener('pointerleave', reset);
      document.removeEventListener('visibilitychange', sync);
      motion.removeEventListener('change', sync);
    };
  }, []);
  return (
    <div className="glass-mark" aria-hidden="true">
      <img ref={picture} src="/assets/moomu-glass.webp" width="1254" height="1254" alt="" fetchPriority="high" />
      <canvas ref={surface} />
    </div>
  );
}

export function Landing({ signedIn, creator }: { signedIn: boolean; creator:boolean }) {
  const [menu, setMenu] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const start = creator ? '/app' : '/viewer/start';
  const account = signedIn ? creator ? '/app' : '/viewer' : '/signin';
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest('.masthead header')) setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);
  useEffect(() => {
    document.title = 'Moomu — Chat, alerts and overlays for your stream';
  }, []);
  return (
    <div className="marketing dark">
      <div className="masthead">
        <header onKeyDown={e => { if (e.key === 'Escape' && menu) { setMenu(false); toggle.current?.focus(); } }}
          onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}>
          <div className="wrap">
            <A href="/" aria-label="Moomu home"><Wordmark /></A>
            <Button variant="plain" ref={toggle} className="mobile-nav" aria-label="Menu" aria-expanded={menu} aria-controls="explore" onClick={() => setMenu(!menu)}>{menu ? <X/> : <Menu/>}</Button>
            <nav aria-label="Explore" id="explore" data-open={menu} onClick={() => setMenu(false)}>
              <a href="#tools">Product</a><A href="/marketplace">Marketplace</A><a href="#desktop">Desktop apps</a><a href="#switch">Import</a><a href="#help">FAQ</a>
            </nav>
            <A className="account" href={account}>{signedIn ? creator ? 'Dashboard' : 'My points' : 'Sign in'} <ArrowUpRight size={15} /></A>
          </div>
        </header>
        <div className="intro wrap">
          <GlassMark/>
          <div className="hero-copy">
            <h1>Your stream, <br/><span>in one place.</span></h1>
            <p>Bring your chats into one window. Manage alerts, overlays and viewer rewards from one dashboard.</p>
            <div className="hero-actions">
              <A className="start" href={start}>{creator ? 'Open dashboard' : signedIn ? 'Set up a channel' : 'Get started free'} <ArrowRight/></A>
              <a className="text-link" href="#tools">Explore Moomu <ArrowDown/></a>
            </div>
            <div className="platform-line" aria-label="Works with">
              <span><Mark brand="kick"/>Kick</span><span><Mark brand="twitch"/>Twitch</span>
              <span><Mark brand="youtube"/>YouTube</span>
              <div className="studio-apps">
                <span><Mark brand="obsstudio"/>OBS Studio</span><span><Mark brand="meld"/>Meld Studio</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <main>
        <Tour/>
        <Desktop/>
        <SwitchGuide/>
        <section id="help" className="wrap editorial">
          <div><div className="folio">FAQ</div><h2>Before you start</h2></div>
          <div>
          {[
            ['How do I use Moomu with OBS or Meld Studio?', 'Copy your private link from Alerts or Overlays. Paste it into a Browser source in OBS Studio or a Browser layer in Meld Studio. In Meld, add an audio track for the layer to hear alerts. You can switch alert designs without changing the link. Each overlay has its own link.'],
            ['Do I need to install both apps?', 'No. Set up alerts, overlays and commands in the browser. Chat and Control are optional. Sign in to Moomu and approve each app when prompted.'],
            ['Can I keep my current bot?', 'Yes. Leave the Moomu bot off until you want it to answer. If you run both, check for duplicate commands and timers.'],
            ['How much does it cost?', 'Moomu is free to use. Payment processing fees apply to tips, and song requests require Spotify Premium.'],
          ].map(([q,a]) => <details key={q}><summary>{q}<ChevronDown size={16}/></summary><p>{a}</p></details>)}
          <details>
            <summary>Can I earn points across Kick, Twitch and YouTube?<ChevronDown size={16}/></summary>
            <p>Yes. Sign in to Moomu, open <A className="text-white underline underline-offset-4" href="/viewer">My points</A> and link the accounts you watch with. You don’t need to set up a Moomu channel.
              Each creator has a separate loyalty balance for you. Within their channel, your linked accounts earn and spend from that same balance.
              Twitch and Kick keep their own native reward points separate.</p>
          </details>
          </div>
        </section>
        <div className="closing wrap">
          <h2>Ready for your next stream?</h2>
          <A className="start" href={start}>{creator ? 'Open dashboard' : signedIn ? 'Set up a channel' : 'Get started free'} <ArrowRight/></A>
        </div>
      </main>
      <footer className="wrap"><A href="/" aria-label="Moomu home"><Wordmark/></A>
        <A href="/privacy">Privacy</A><A href="/terms">Terms</A><a href="mailto:contact@moomu.live">Contact</a>
      </footer>
    </div>
  );
}
