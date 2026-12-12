import { useEffect, useRef, useState } from 'react';
import { Icon, Logo, Wordmark } from './ui';
import { startGlow } from './glow';
import screenshots from './screenshots.json';
import './landing.css';

const sections = [
  ['features', 'Features'], ['desktop', 'Desktop apps'], ['switching', 'Switching'], ['faq', 'FAQ'],
];

const features = [
  ['layers', 'Alerts and overlays', 'Add a browser source to OBS. Show new follows, raids, and goals in your own colors.'],
  ['bot', 'Chat commands', 'Answer recurring questions with commands and timers. Let viewers save quotes and request songs.'],
  ['shield', 'Moderation', 'Filter links, spam, and banned words. Choose when to warn a viewer or put them in timeout.'],
  ['trophy', 'Points and giveaways', 'Reward regulars for watching. Let them spend points on games or enter a giveaway with a verifiable draw.'],
  ['tip', 'Tips', 'Give viewers a page to tip you directly through Stripe. Moomu takes 0%. Stripe processing fees apply.'],
  ['chart', 'Stream reports', 'Compare viewer counts, follower growth, and chat activity. See which moments brought people back to chat.'],
];

const questions = [
  ['Is Moomu free?', 'Yes. The dashboard, Chat, and Control are free to use.'],
  ['Can I stream to more than one platform?', 'Yes. Sign in with Twitch, Kick, or YouTube, then link your other channels. You can read all three chats in Moomu Chat and see combined viewer counts in Control.'],
  ['Do I need to download anything?', 'The dashboard runs in your browser. For overlays, use OBS or any streaming software that supports browser sources. Both desktop apps are optional.'],
  ['How do tips work?', 'Connect Stripe and share your tip page. You can filter messages, set a character limit, and choose how they’re read aloud on stream. You can review flagged tips before they appear.'],
  ['Can my moderators help?', 'Yes. Invite your moderators in Settings and choose what each person can see and change.'],
];

const products = {
  dashboard: {
    name: 'Moomu dashboard', src: screenshots.dashboardLarge, width: 2560, height: 1868,
    alt: 'Dashboard with live viewer counts, a daily audience chart, and chat activity by hour.',
  },
  chat: {
    name: 'Moomu Chat', src: screenshots.chat, width: 840, height: 1640,
    alt: 'Chat showing a live poll, messages from three platforms, and a highlighted mention.',
    description: 'Read Twitch, Kick, and YouTube together. Catch mentions, follow polls, and choose where to reply.',
  },
  control: {
    name: 'Moomu Control', src: screenshots.control, width: 840, height: 1520,
    alt: 'Control showing live viewers, an ad countdown, recent activity, and four quick actions.',
    description: 'See who followed, gifted, or tipped. Snooze an ad break or pause alerts without leaving your game.',
  },
};
type Product = keyof typeof products;

function Glow() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) return startGlow(canvas.current);
  }, []);
  return <div className="lp-glow" aria-hidden="true"><canvas ref={canvas} /></div>;
}

function Screenshot({ product }: { product: Product }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { src, alt, width, height, name } = products[product];
  const dashboard = product === 'dashboard';
  return (
    <>
      <button className="lp-preview" aria-label={`Enlarge ${name} screenshot`} aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}>
        <img src={dashboard ? screenshots.dashboard : src}
          srcSet={dashboard ? `${screenshots.dashboard} 1280w, ${src} 2560w` : undefined}
          sizes={dashboard ? '(max-width: 1140px) 94vw, 1080px' : undefined}
          width={width} height={height} alt={alt} decoding="async"
          loading={dashboard ? 'eager' : 'lazy'} fetchPriority={dashboard ? 'high' : 'auto'} />
        <span><Icon id="plus" /></span>
      </button>
      <dialog ref={dialog} className="lp-viewer" aria-label={name}
        onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
        <div className="lp-viewer-head">{name}
          <button aria-label="Close screenshot" onClick={() => dialog.current?.close()}><Icon id="x" /></button>
        </div>
        <div className="lp-viewer-scroll" tabIndex={0} role="region" aria-label={`${name} screenshot`}>
          <img src={src} alt={alt} width={width} height={height} loading="lazy" />
        </div>
      </dialog>
    </>
  );
}

function Header({ home, signedIn }: { home: string; signedIn: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!header.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <header className="lp-head lp-wrap" ref={header}>
      <a className="lp-brand" href="/" aria-label="Moomu home"><Logo /></a>
      <button className="lp-menu" ref={trigger} aria-controls="lp-nav" aria-expanded={open}
        aria-label="Navigation" onClick={() => setOpen(!open)}><Icon id={open ? 'x' : 'menu'} /></button>
      <nav id="lp-nav" aria-label="Main" className={open ? 'is-open' : ''}>
        {sections.map(([id, label]) => <a key={id} href={`/#${id}`} onClick={() => setOpen(false)}>{label}</a>)}
      </nav>
      <a className="lp-button lp-login" href={home}>{signedIn ? 'Dashboard' : 'Sign in'}<Icon id="arrow" /></a>
    </header>
  );
}

export function Landing({ signedIn, error, notice, notFound }: {
  signedIn: boolean; error: string | null; notice: string | null; notFound: boolean;
}) {
  const home = signedIn ? '/app' : '/signin';
  useEffect(() => {
    document.title = notFound ? 'Page not found · Moomu' : 'Moomu · Stream tools for Twitch, Kick, and YouTube';
    // A landing link can arrive before account lookup and the first React render.
    const id = location.hash.slice(1);
    if (!notFound && (id === 'tips' || sections.some(([key]) => key === id))) document.getElementById(id)?.scrollIntoView();
  }, [notFound]);
  const start = (
    <a className="lp-button lp-primary" href={home}>
      {signedIn ? 'Open dashboard' : 'Get started free'}<Icon id="arrow" />
    </a>
  );
  return (
    <div className="lp">
      <Header home={home} signedIn={signedIn} />
      {notFound ? (
        <main id="content" className="lp-missing lp-wrap">
          <img width="104" height="104" alt="" src="/lost-bot.webp" />
          <h1>Page not found</h1>
          <p>The link may have changed. You can pick up from here.</p>
          <a className="lp-button lp-primary" href={signedIn ? home : '/'}>{signedIn ? 'Open dashboard' : 'Back to Moomu'}<Icon id="arrow" /></a>
        </main>
      ) : (
        <main id="content">
          <section className="lp-hero">
            <div className="lp-intro">
              <Glow />
              <h1>Your stream, <em>in sync.</em></h1>
              <p>Manage alerts, chat, and tips across Twitch, Kick, and YouTube from one free dashboard.</p>
              <div className="lp-actions">
                {start}
                <a className="lp-button" href="#desktop"><Icon id="monitor" />Desktop apps</a>
              </div>
              {error && <p className="lp-feedback" role="alert">{error}</p>}
              {notice && <p className="lp-feedback" role="status">{notice}</p>}
            </div>
            <Screenshot product="dashboard" />
          </section>

          <section id="features" className="lp-section lp-wrap">
            <h2>What you can do with Moomu</h2>
            <div className="lp-features">
              {features.map(([icon, name, copy]) => (
                <div key={icon} id={icon === 'tip' ? 'tips' : undefined}>
                  <Icon id={icon} /><h3>{name}</h3><p>{copy}</p>
                </div>
              ))}
            </div>
          </section>

          <section id="desktop" className="lp-section lp-wrap">
            <h2>Keep the stream in view</h2>
            <p>Two optional desktop apps for Windows, macOS, and Linux.</p>
            <div className="lp-apps">
              {(['chat', 'control'] as const).map(key => (
                <article key={key}>
                  <h3>{products[key].name}</h3>
                  <p>{products[key].description}</p>
                  <a className="lp-button" href={`https://github.com/MoomuBot/moomu-${key}/releases/latest`}>
                    <Icon id="download" />Download {products[key].name}
                  </a>
                  <Screenshot product={key} />
                </article>
              ))}
            </div>
          </section>

          <section className="lp-section lp-wrap lp-support" id="switching">
            <div>
              <h2>Bring your setup</h2>
              <p>In Settings, choose Import to bring over commands, timers, loyalty points, and past streams from StreamElements.</p>
              <p>Switching from Nightbot or Fossabot? Enter your channel name to copy your commands. For Streamlabs, upload a CSV export.</p>
              {signedIn && <a className="lp-button" href="/app/settings?section=import">Open import<Icon id="arrow" /></a>}
            </div>
            <div id="faq">
              <h2>Common questions</h2>
              {questions.map(([q, a]) => (
                <details key={q}><summary>{q}<Icon id="plus" /></summary><p>{a}</p></details>
              ))}
            </div>
          </section>

          <section className="lp-closing">
            <Glow />
            <div aria-hidden="true" className="lp-watermark"><Wordmark /></div>
            <h2>Ready for your next stream?</h2>
            <p>{signedIn ? 'Check your alerts and overlays before you go live.' : 'Sign in with Twitch, Kick, or YouTube to set up your channel.'}</p>
            {start}
          </section>
        </main>
      )}
      <footer className="lp-wrap">
        <a href="/" className="lp-brand" aria-label="Moomu home"><Logo small /></a>
        <a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="mailto:contact@moomu.live">Contact</a>
        <p>© 2026 Moomu. Independent of Twitch, Kick, and YouTube.</p>
      </footer>
    </div>
  );
}
