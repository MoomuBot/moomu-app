import { Picker } from '@/app/ui/Picker';
import { Button } from '@/components/motion/button/base';
import { useEffect, useState, useRef } from 'react';
import { ArrowRight, ArrowDown, Bell, ChartNoAxesCombined, ChevronDown, House, Menu, MessageSquare, Gift, Monitor, Search, Store, X, ZoomIn } from 'lucide-react';
import { CommandPalette, type CommandItem } from '@/components/motion/command-palette';
import { SiteHeader } from '../ui/site';
import { Footer } from '../ui/footer';
import { apps, Installer } from '../desktop';
import { Mark } from '../brand/platforms';
import { A, go } from '../router';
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
  const src = `/assets/${file}.webp${file === 'control' ? '?v=0.30.2' : file === 'chat' ? '?v=0.27.3' : '?v=lime-1'}`;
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
    <section id="tools" className="tour">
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
        <A className="text-link" href={view.href}>Open {view.name} <ArrowRight size={16}/></A>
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
    <section id="switch" className="editorial">
      <div><div className="folio">Switching to Moomu</div><h2>Import your data</h2></div>
      <div>
        <div className="source-picker">Moving from
          <Picker label="Moving from" value={source[0]} onChange={v=>setSource(imports.find(i=>i[0]===v)??source)}
            options={imports.map(([value,label])=>({value,label}))}/>
        </div>
        <p aria-live="polite">{source[2]}</p>
        <A className="text-link" href={'/app/settings?section=import&from=' + source[0]}>Review import options <ArrowRight size={16}/></A>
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
          <h2>{id === 0 ? 'Keep chat close while you stream.' : 'Run the show from your desktop.'}</h2>
          <div className="app-options">
            {apps.map((app,i)=><Button variant="plain" key={app.id} aria-pressed={id===i} aria-label={`Moomu ${app.name}`} onClick={()=>setId(i)}>
              <img loading="lazy" src={`/assets/${app.id}-icon.webp?v=lime-1`} width="28" height="28" alt=""/>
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

const sections = [
  { id: 'overview', name: 'Overview', keywords: ['streaming', 'Twitch', 'Kick', 'YouTube'] },
  { id: 'tools', name: 'Product', keywords: ['tour', 'dashboard', 'screenshots'] },
  { id: 'desktop', name: 'Desktop apps', keywords: ['Chat', 'Control', 'download', 'install', 'Windows', 'macOS', 'Linux'] },
  { id: 'switch', name: 'Import', keywords: imports.map(([,name]) => name) },
  { id: 'help', name: 'FAQ', keywords: ['help', 'price', 'pricing', 'OBS', 'Meld Studio', 'points'] },
];

function Navigation({ active }: { active: string }) {
  return (
    <nav aria-label="Explore" className="section-nav">
      {sections.map(({ id, name }) => (
        <a key={id} href={'#' + id} aria-current={active === id ? 'location' : undefined}>{name}</a>
      ))}
      <A href="/marketplace">Marketplace <ArrowRight size={14}/></A>
    </nav>
  );
}

function SiteSearch() {
  const [open, setOpen] = useState(false);
  const visit = (href: string) => {
    go(href);
    window.scrollTo(0, 0);
  };
  const items: CommandItem[] = [
    ...sections.map(({ id, name, keywords }) => ({
      id, label: name, keywords, group: 'Explore', icon: ArrowDown,
      onSelect() {
        // The same hash can be chosen again after scrolling away.
        location.hash = id;
        document.getElementById(id)?.scrollIntoView();
      },
    })),
    ...[
      { name: 'Marketplace', href: '/marketplace', icon: Store, keywords: ['designs', 'overlays'] },
      { name: 'Enter a sign-in code', href: '/device', icon: Monitor, keywords: ['device', 'approve'] },
      { name: 'My points', href: '/viewer', icon: Gift, keywords: ['viewer', 'rewards'] },
    ].map(({ name, href, ...options }) => ({
      ...options, id: href, label: name, group: 'Moomu', onSelect: () => visit(href),
    })),
    ...views.map(({ name, icon, href, copy }) => ({
      id: href, label: name, icon, keywords: [copy], group: 'Dashboard', onSelect: () => visit(href),
    })),
  ];
  return (
    <>
      <button type="button" className="site-search" aria-label="Search Moomu" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Search size={16} /><span>Search Moomu…</span>
        <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      <CommandPalette items={items} open={open} onOpenChange={setOpen} placeholder="Search Moomu…" />
    </>
  );
}

function GlassMark() {
  const picture = useRef<HTMLImageElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const image = picture.current!;
    const canvas = surface.current!;
    const stage = canvas.parentElement!;
    const hero = stage.parentElement!;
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
      <img ref={picture} src="/assets/moomu-glass.webp?v=lime-1" width="1254" height="1254" alt="" fetchPriority="high" />
      <canvas ref={surface} />
    </div>
  );
}

export function Landing({ signedIn, creator }: { signedIn: boolean; creator: boolean }) {
  const [menu, setMenu] = useState(false);
  const [active, setActive] = useState(sections[0].id);
  const toggle = useRef<HTMLButtonElement>(null);
  const start = creator ? '/app' : '/viewer/start';
  const action = creator ? 'Open dashboard' : signedIn ? 'Set up a channel' : 'Get started free';
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest('.mobile-explore')) setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);
  useEffect(() => {
    document.title = 'Moomu — Chat, alerts and overlays for your stream';
    const anchors = sections.map(({ id }) => document.getElementById(id)!);
    const update = () => {
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const current = atEnd ? anchors.at(-1) : anchors.findLast(el => el.getBoundingClientRect().top <= 112);
      setActive(current?.id ?? sections[0].id);
    };
    // Deep links from the other public pages may arrive before React mounts.
    anchors.find(el => '#' + el.id === location.hash)?.scrollIntoView();
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return (
    <div className="marketing">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:bg-card">Skip to content</a>
      <SiteHeader nav={<SiteSearch/>}>
        {!creator && <A className="account" href={signedIn ? '/viewer' : '/signin'}>{signedIn ? 'My points' : 'Sign in'}</A>}
        <A className="header-start" data-creator={creator} href={start}>{creator ? 'Dashboard' : 'Get started'}</A>
        <div className="mobile-explore"
          onKeyDown={e => { if (e.key === 'Escape' && menu) { setMenu(false); toggle.current?.focus(); } }}
          onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}>
          <button ref={toggle} type="button" aria-label="Menu" aria-expanded={menu} aria-controls="explore" onClick={() => setMenu(!menu)}>
            {menu ? <X size={18}/> : <Menu size={18}/>}
          </button>
          <div id="explore" hidden={!menu} onClick={() => setMenu(false)}>
            <Navigation active={active}/>
            <A className="start" href={start}>{action} <ArrowRight size={16}/></A>
          </div>
        </div>
      </SiteHeader>
      <div className="marketing-body">
        <aside><Navigation active={active}/></aside>
        <main id="main">
          <section className="intro" id="overview">
            <h1>Chat, alerts and overlays. <span>For Twitch, Kick and YouTube.</span></h1>
            <div className="glass-banner"><GlassMark/></div>
            <div className="intro-links">
              <div className="hero-actions">
                <A className="start" href={start}>{action} <ArrowRight size={16}/></A>
                <a className="text-link" href="#tools">Explore Moomu <ArrowDown size={16}/></a>
              </div>
              <div className="platform-line" aria-label="Works with">
                <span><Mark brand="twitch"/>Twitch</span><span><Mark brand="kick"/>Kick</span>
                <span><Mark brand="youtube"/>YouTube</span>
                <span><Mark brand="obsstudio"/>OBS Studio</span><span><Mark brand="meld"/>Meld Studio</span>
              </div>
            </div>
          </section>
          <Tour/>
          <Desktop/>
          <SwitchGuide/>
          <section id="help" className="editorial">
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
              <p>Yes. Sign in to Moomu, open <A className="underline underline-offset-4" href="/viewer">My points</A> and link the accounts you watch with. You don’t need to set up a Moomu channel.
                Each creator has a separate loyalty balance for you. Within their channel, your linked accounts earn and spend from that same balance.
                Twitch and Kick keep their own native reward points separate.</p>
            </details>
            </div>
          </section>
          <div className="closing">
            <h2>Ready for your next stream?</h2>
            <A className="start" href={start}>{action} <ArrowRight size={16}/></A>
          </div>
        </main>
      </div>
      <Footer/>
    </div>
  );
}
