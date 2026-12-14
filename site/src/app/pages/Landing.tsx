import { useEffect, useState, useRef } from 'react';
import { ArrowRight, ArrowDown, ArrowUpRight, Bell, ChartNoAxesCombined, ChevronDown, House, Menu, MessageSquare, X, ZoomIn } from 'lucide-react';
import { Wordmark } from '../brand/logo';
import { Mark } from '../brand/platforms';
import { A } from '../router';
import './landing.css';

const views = [
  { name: 'Home', id: 'overview', icon: House, href: '/app', copy: 'See recent activity across channels, replay a missed alert or review a reward request.' },
  { name: 'Alerts', id: 'alerts', icon: Bell, href: '/app/alerts', copy: 'Try a follow or raid before it goes live. Change designs without replacing your OBS browser source.' },
  { name: 'Chat bot', id: 'commands', icon: MessageSquare, href: '/app/commands', copy: 'Set up replies to common questions, schedule reminders and choose who can run each command.' },
  { name: 'Analytics', id: 'analytics', icon: ChartNoAxesCombined, href: '/app/analytics', copy: 'Compare chat activity and new followers with the previous week or month. Find the days when chat was busiest.' },
];

function Screenshot({ name, file }: { name: string; file: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const src = `/assets/${file}.webp`;
  return (
    <>
      <button className="capture" aria-label={`Enlarge Moomu ${name} screenshot`} onClick={() => dialog.current?.showModal()}>
        <img loading="lazy" src={src} alt={`Moomu ${name} with sample channel data`} />
        <ZoomIn aria-hidden />
      </button>
      <dialog ref={dialog} aria-label={`Moomu ${name}`} onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
        <button aria-label="Close screenshot" onClick={() => dialog.current?.close()}><X/></button>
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
          {views.map(v => <button key={v.id} aria-pressed={v === view} onClick={() => choose(v)}>
            <v.icon aria-hidden/>{v.name}
          </button>)}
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

const apps = [
  { name: 'Chat', id: 'chat', text: 'Read your chats together or keep channels in separate tabs. Reply, look up a command and moderate from the same window.' },
  { name: 'Control', id: 'control', text: 'Manage your alert queue, replay an event and update your title and category across connected platforms.' },
];
const imports = [
  ['streamelements', 'StreamElements', 'Choose which commands, timers, counters, points, store items, chat stats and stream history to bring over. Keep your existing overlays in OBS.'],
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
        <label className="source-picker">Moving from
          <select value={source[0]} onChange={e => setSource(imports[e.currentTarget.selectedIndex])}>
            {imports.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select>
          <ChevronDown aria-hidden/>
        </label>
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
            {apps.map((app,i)=><button key={app.id} aria-pressed={id===i} onClick={()=>setId(i)}>Moomu {app.name}</button>)}
          </div>
          <p>{current.text}</p>
          <a className="text-link" href={`https://github.com/MoomuBot/moomu-${current.id}/releases/latest`}>Get Moomu {current.name} <ArrowUpRight/></a>
          <small>Windows, macOS and Linux · Releases on GitHub</small>
        </div>
        <div className="app-photo"><Screenshot name={current.name} file={current.id}/></div>
      </div>
    </section>
  );
}

function GlassMark() {
  const stage = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const glass = stage.current!;
    const hero = glass.closest<HTMLElement>('.masthead')!;
    const spot = highlight.current!;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, previous = 0;
    let x = 0, y = 0, targetX = 0, targetY = 0;
    let pending: PointerEvent | undefined;

    const follow = (now: number) => {
      frame = 0;
      if (pending) {
        const box = glass.getBoundingClientRect();
        targetX = Math.min(box.width, Math.max(0, pending.clientX - box.left));
        targetY = Math.min(box.height, Math.max(0, pending.clientY - box.top));
        pending = undefined;
      }
      // Keep the same settling time on 60 Hz and high-refresh displays.
      const amount = previous ? 1 - Math.exp(-Math.max(0, now - previous) / 75) : 1;
      previous = now;
      x += (targetX - x) * amount;
      y += (targetY - y) * amount;
      spot.style.transform = `translate3d(${x}px,${y}px,0)`;
      if (Math.abs(targetX - x) + Math.abs(targetY - y) > 0.1) frame = requestAnimationFrame(follow);
    };
    const move = (event: PointerEvent) => {
      if (motion.matches || event.pointerType !== 'mouse') return;
      pending = event;
      if (!frame) {
        if (previous) previous = performance.now();
        frame = requestAnimationFrame(follow);
      }
      if (!glass.hasAttribute('data-lit')) glass.setAttribute('data-lit', '');
    };
    const dim = () => {
      cancelAnimationFrame(frame);
      frame = previous = 0;
      pending = undefined;
      glass.removeAttribute('data-lit');
    };
    const visibility = new IntersectionObserver(([entry]) => {
      glass.toggleAttribute('data-visible', entry.isIntersecting);
      if (!entry.isIntersecting) dim();
    });
    visibility.observe(glass);
    const onMotion = () => { if (motion.matches) dim(); };
    hero.addEventListener('pointermove', move);
    hero.addEventListener('pointerleave', dim);
    motion.addEventListener('change', onMotion);
    return () => {
      visibility.disconnect();
      dim();
      hero.removeEventListener('pointermove', move);
      hero.removeEventListener('pointerleave', dim);
      motion.removeEventListener('change', onMotion);
    };
  }, []);
  return (
    <div className="glass-mark" aria-hidden="true" ref={stage}>
      <div className="glass-light">
        <img src="/assets/moomu-glass.webp" width="1254" height="1254" alt="" fetchPriority="high" />
        <div ref={highlight} className="glass-spot" />
      </div>
      <div className="glass-reflection" />
    </div>
  );
}

export function Landing({ signedIn }: { signedIn: boolean }) {
  const [menu, setMenu] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const start = signedIn ? '/app' : '/signin';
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
    <div className="marketing">
      <div className="masthead">
        <header onKeyDown={e => { if (e.key === 'Escape' && menu) { setMenu(false); toggle.current?.focus(); } }}
          onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}>
          <div className="wrap">
            <A href="/" aria-label="Moomu home"><Wordmark /></A>
            <button ref={toggle} className="mobile-nav" aria-label="Menu" aria-expanded={menu} aria-controls="explore" onClick={() => setMenu(!menu)}>{menu ? <X/> : <Menu/>}</button>
            <nav aria-label="Explore" id="explore" data-open={menu} onClick={() => setMenu(false)}>
              <a href="#tools">Product</a><a href="#desktop">Desktop apps</a><a href="#switch">Import</a><a href="#help">FAQ</a>
            </nav>
            <A className="account" href={start}>{signedIn ? 'Dashboard' : 'Sign in'} <ArrowUpRight size={15} /></A>
          </div>
        </header>
        <div className="intro wrap">
          <GlassMark/>
          <div className="hero-copy">
            <h1>Your stream, <br/><span>in one place.</span></h1>
            <p>Bring your chats into one window. Manage alerts, overlays and viewer rewards from one dashboard.</p>
            <div className="hero-actions">
              <A className="start" href={start}>{signedIn ? 'Open dashboard' : 'Get started free'} <ArrowRight/></A>
              <a className="text-link" href="#tools">Explore Moomu <ArrowDown/></a>
            </div>
            <div className="platform-line" aria-label="Works with">
              <span><Mark brand="kick"/>Kick</span><span><Mark brand="twitch"/>Twitch</span>
              <span><Mark brand="youtube"/>YouTube</span><span><Mark brand="obsstudio"/>OBS Studio</span>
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
            ['Does Moomu replace OBS?', 'Keep using OBS to broadcast. Add a browser source in OBS and paste the private link from Alerts or Overlays. A single alert source plays your active alert design. Each separate overlay gets its own link.'],
            ['Do I need to install both apps?', 'No. Set up alerts, overlays and commands in the browser. Chat and Control are optional. Sign in to Moomu and approve each app when prompted.'],
            ['Can I keep my current bot?', 'Yes. Leave the Moomu bot off until you want it to answer. If you run both, check for duplicate commands and timers.'],
            ['How much does it cost?', 'Moomu is free to use. Payment processing fees apply to tips, and song requests require Spotify Premium.'],
          ].map(([q,a]) => <details key={q}><summary>{q}<ChevronDown size={16}/></summary><p>{a}</p></details>)}
          </div>
        </section>
        <div className="closing wrap">
          <h2>Ready for your next stream?</h2>
          <A className="start" href={start}>{signedIn ? 'Open dashboard' : 'Get started free'} <ArrowRight/></A>
        </div>
      </main>
      <footer className="wrap"><A href="/" aria-label="Moomu home"><Wordmark/></A>
        <A href="/privacy">Privacy</A><A href="/terms">Terms</A><a href="mailto:contact@moomu.live">Contact</a>
      </footer>
    </div>
  );
}
