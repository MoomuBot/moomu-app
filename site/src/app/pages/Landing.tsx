import { useEffect, useState, useRef } from 'react';
import { ArrowRight, ArrowDown, ArrowUpRight, ChevronDown, Menu, X, ZoomIn } from 'lucide-react';
import { Wordmark } from '../brand/logo';
import { Mark } from '../brand/platforms';
import { A } from '../router';
import './landing.css';

const tools = [
  { title: 'Alerts', href: '/app/alerts', text: 'Choose what plays when someone follows, subscribes or raids. Preview the design before you send it to OBS.' },
  { title: 'Overlays', href: '/app/overlays', text: 'Add chat or custom widgets to your scene with a browser source. Keep your current layout.' },
  { title: 'Chat bot', href: '/app/commands', text: 'Answer common questions with commands. Schedule reminders and choose who can use each command.' },
  { title: 'Viewer rewards', href: '/app/points', text: 'Give viewers points for joining in. Choose how they earn them and what they can spend them on.' },
];
const apps = [
  { name: 'Chat', id: 'chat', text: 'Read your chats together or keep channels in separate tabs. Reply, look up a command and moderate from the same window.' },
  { name: 'Control', id: 'control', text: 'Manage your alert queue, replay an event and update your title and category across connected platforms.' },
];
function Desktop() {
  const [id,setId] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = apps[id];
  return (
    <section id="desktop" className="desktop-story">
      <div className="wrap">
        <div className="desktop-copy">
          <div className="folio">01 / Desktop apps</div>
          <h2>Stay with<br/>your audience.</h2>
          <div className="app-options">
            {apps.map((app,i)=><button key={app.id} aria-pressed={id===i} onClick={()=>setId(i)}>Moomu {app.name}</button>)}
          </div>
          <p>{current.text}</p>
          <a className="text-link" href={`https://github.com/MoomuBot/moomu-${current.id}/releases/latest`}>Get Moomu {current.name} <ArrowUpRight/></a>
          <small>Windows, macOS and Linux · Releases on GitHub</small>
        </div>
        <button className="capture" aria-label={`Enlarge Moomu ${current.name} screenshot`} onClick={()=>dialog.current?.showModal()}>
          <img loading="lazy" src={`/assets/${current.id}.webp`} alt={`Moomu ${current.name} with an example stream`}/>
          <ZoomIn/>
        </button>
      </div>
      <dialog ref={dialog} aria-label={`Moomu ${current.name}`} onClick={()=>dialog.current?.close()}>
        <button aria-label="Close screenshot"><X/></button>
        <img src={`/assets/${current.id}.webp`} alt={`Moomu ${current.name} with an example stream`}/>
      </dialog>
    </section>
  );
}

export function Landing({ signedIn }: { signedIn: boolean }) {
  const [menu, setMenu] = useState(false);
  const start = signedIn ? '/app' : '/signin';
  useEffect(() => {
    document.title = 'Moomu — Chat, alerts and overlays for your stream';
  }, []);
  return (
    <div className="marketing">
      <div className="masthead">
        <header onKeyDown={e => { if (e.key === 'Escape') setMenu(false); }}>
          <div className="wrap">
            <A href="/" aria-label="Moomu home"><Wordmark /></A>
            <nav aria-label="Explore" id="explore" data-open={menu} onClick={() => setMenu(false)}>
              <a href="#desktop">Desktop apps</a><a href="#tools">Stream tools</a><a href="#switch">Switch to Moomu</a><a href="#help">Help</a>
            </nav>
            <A className="account" href={start}>{signedIn ? 'Dashboard' : 'Sign in'} <ArrowUpRight size={15} /></A>
            <button className="mobile-nav" aria-label="Menu" aria-expanded={menu} aria-controls="explore" onClick={() => setMenu(!menu)}>{menu ? <X/> : <Menu/>}</button>
          </div>
        </header>
        <div className="intro wrap">
          <img className="sculpture" src="/assets/moomu-glass.webp" width="1280" height="1280" alt="" fetchPriority="high"/>
          <div className="hero-copy">
            <h1>Your stream.<br/>One place.</h1>
            <p>Bring chat, alerts and overlays together for Kick, Twitch and YouTube. Keep the OBS setup you already use.</p>
            <div className="hero-actions">
              <A className="start" href={start}>{signedIn ? 'Open dashboard' : 'Get started free'} <ArrowRight/></A>
              <a className="text-link" href="#desktop">See the apps <ArrowDown/></a>
            </div>
          </div>
        </div>
        <div className="platform-line wrap">
          <span>Works with</span>
          <Mark brand="kick"/>Kick <Mark brand="twitch"/>Twitch <Mark brand="youtube"/>YouTube <Mark brand="obsstudio"/>OBS Studio
        </div>
      </div>
      <main>
        <Desktop/>
        <section id="tools" className="wrap editorial">
          <div><div className="folio">02 / Stream tools</div><h2>Build your show<br/>in the browser.</h2></div>
          <div>{tools.map(({title,href,text})=><A key={href} href={href}>
            <h3>{title} <ArrowUpRight/></h3><p>{text}</p>
          </A>)}</div>
        </section>
        <section id="switch" className="wrap editorial">
          <div><div className="folio">03 / Switching</div><h2>Keep your<br/>commands.</h2></div>
          <div>
            <p>Bring supported commands over from StreamElements, Nightbot, Fossabot or a file. Check what transfers before you import, then turn on your bot when you’re ready.</p>
            <A className="text-link" href="/app/settings?section=import">Review import options <ArrowRight/></A>
          </div>
        </section>
        <section id="help" className="wrap editorial">
          <div><div className="folio">04 / Help</div><h2>Before you start</h2></div>
          <div>
          {[
            ['Does Moomu replace OBS?', 'Keep using OBS to broadcast. Add a browser source in OBS and paste the private link from Alerts or Overlays. A single alert source plays your active alert design. Each separate overlay gets its own link.'],
            ['Do I need to install both apps?', 'No. Set up alerts, overlays and commands in the browser. Chat and Control are optional. Sign in to Moomu and approve each app when prompted.'],
            ['Can I keep my current bot?', 'Yes. Leave the Moomu bot off until you want it to answer. If you run both, check for duplicate commands and timers.'],
            ['How much does it cost?', 'Moomu is free to use. Payment processing fees apply to tips, and song requests require Spotify Premium.'],
          ].map(([q,a]) => <details key={q}><summary>{q}<ChevronDown size={16}/></summary><p>{a}</p></details>)}
          </div>
        </section>
      </main>
      <footer className="wrap"><A href="/" aria-label="Moomu home"><Wordmark/></A>
        <A href="/privacy">Privacy</A><A href="/terms">Terms</A><a href="mailto:contact@moomu.live">Contact</a>
      </footer>
    </div>
  );
}
