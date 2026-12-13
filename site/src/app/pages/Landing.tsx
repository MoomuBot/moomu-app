// moomu.live's front page. Written from scratch for the beUI rebuild.
import { useEffect } from 'react';
import { ButtonLink } from '@/components/motion/button/base';
import { BouncyAccordion } from '@/components/motion/bouncy-accordion';
import { Marquee } from '@/components/motion/marquee';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { TextReveal } from '@/components/motion/text-reveal';
import { Symbol, Wordmark } from '@/app/brand/logo';
import { Mark, WithMarks } from '@/app/brand/platforms';
import { A } from '@/app/router';
import { Field } from '@/app/ui/field';
import { Footer } from '@/app/ui/footer';

const PARTS = [
  'alerts', 'overlays', 'chat commands', 'timers', 'quotes', 'counters', 'tips', 'points', 'redeems',
  'text to speech', 'song requests', 'viewer media', 'giveaways', 'moderation', 'Discord go-live posts',
  'Stream Deck keys', 'slots', 'blackjack',
];

const WHAT = [
  {
    id: 'alerts',
    title: 'Alerts and overlays',
    description:
      'Follows, subs, raids and tips show up in OBS as alerts you design in the browser. Start from the built-in one or a blank canvas, or bring your own HTML, CSS and JavaScript.',
  },
  {
    id: 'chat',
    title: 'A chat bot that already knows your channel',
    description:
      'Commands, timers, quotes and counters, plus shoutouts, clips and the weather on request. It answers in chat on every platform you stream to.',
  },
  {
    id: 'tips',
    title: 'Tips paid straight to you',
    description:
      'Your tip page takes cards through Stripe and pays into your own Stripe account. Each tip can fire an alert and read its message aloud.',
  },
  {
    id: 'points',
    title: 'Points, redeems and games',
    description:
      'Viewers earn points for watching and chatting, then spend them on your redeems, text to speech, slots or blackjack. The same points work on Twitch, Kick and YouTube.',
  },
  {
    id: 'music',
    title: 'Song requests and viewer media',
    description:
      'Chat queues songs into your Spotify. Viewers can also put YouTube videos or your own clips on stream by asking, spending points or tipping, within your rules.',
  },
  {
    id: 'mod',
    title: 'Moderation and giveaways',
    description:
      'Word and link filters, timeouts with an undo, a log of every action, and giveaways that draw a winner from chat.',
  },
  {
    id: 'discord',
    title: 'Discord and Stream Deck',
    description:
      'Post to your Discord when you go live and a recap when you end. A Stream Deck plugin puts clips, ads, shoutouts and skips on keys.',
  },
];

const RELEASES = 'https://github.com/MoomuBot';

export function Landing({ signedIn }: { signedIn: boolean }) {
  useEffect(() => {
    document.title = 'moomu · alerts, chat and tips for your stream';
  }, []);

  const start = signedIn
    ? { href: '/app', label: 'Open your dashboard' }
    : { href: '/signin', label: 'Start with your stream account' };

  return (
    <div className="min-h-dvh bg-background text-foreground">
      {/* The brand field: the page's one loud moment. */}
      <header className="relative isolate overflow-hidden text-white">
        <Field />
        <div className="relative mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-8 sm:py-6">
          <A href="/" className="inline-flex min-h-11 items-center rounded-full" aria-label="moomu home">
            <Wordmark className="h-7 w-auto" title="moomu" />
          </A>
          <A
            href={signedIn ? '/app' : '/signin'}
            className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold text-white hover:bg-white/10"
          >
            {signedIn ? 'Dashboard' : 'Sign in'}
          </A>
        </div>

        <div className="relative mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-8 px-4 pb-0 pt-16 sm:px-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:pt-24">
          <div className="pb-16 lg:pb-32">
            <TextReveal
              as="h1"
              text="everything around your stream, in one place."
              split="word"
              stagger={0.05}
              className="max-w-[14ch] text-5xl font-extrabold leading-[1.02] tracking-[-0.035em] sm:text-6xl lg:text-7xl"
            />
            <p className="mt-6 max-w-[46ch] text-lg leading-8 text-white/90">
              <WithMarks chip text="Alerts, chat, tips, points and song requests for Twitch, Kick and YouTube. Set it up here in the browser, run it live from two small desktop apps. Free." />
            </p>
            <div className="mt-8">
              <ButtonLink href={start.href} size="lg" className="h-12 px-8 font-semibold">
                {start.label}
              </ButtonLink>
            </div>
          </div>

          {/* The creature, large, cut off by the bottom of the field. */}
          <div className="relative -mb-24 flex justify-center self-end lg:-mb-32 lg:justify-end">
            <Symbol className="w-64 text-white sm:w-80 lg:w-[30rem]" />
          </div>
        </div>
      </header>

      <section aria-label="What moomu covers" className="overflow-hidden border-b border-border py-6">
        <Marquee speed={60} gap="2rem" className="text-xl font-semibold tracking-tight text-foreground/80">
          {PARTS.map((p) => (
            <span key={p} className="whitespace-nowrap">
              <WithMarks text={p} />
            </span>
          ))}
        </Marquee>
      </section>

      <main>
        <section className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-8 px-4 py-16 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:gap-16 lg:py-24">
          <div className="lg:sticky lg:top-8 lg:self-start">
            <h2 className="text-4xl font-extrabold leading-tight tracking-[-0.03em]">one dashboard for the whole show.</h2>
            <p className="mt-4 max-w-[40ch] text-base leading-7 text-muted-foreground">
              Everything below is part of the free account. Open a row to see what it does.
            </p>
          </div>
          <BouncyAccordion
            items={WHAT.map((w) => ({ ...w, title: <WithMarks text={w.title} />, description: <WithMarks text={w.description} /> }))}
            defaultValue="alerts"
            classNames={{
              trigger: 'min-h-14 text-base font-semibold',
              description: 'text-base leading-7 text-muted-foreground',
            }}
          />
        </section>

        <section className="bg-card">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-8 lg:py-24">
            <h2 className="max-w-[18ch] text-4xl font-extrabold leading-tight tracking-[-0.03em]">
              three platforms, side by side.
            </h2>
            <p className="mt-4 max-w-[56ch] text-base leading-7 text-muted-foreground">
              Sign in with any of them and link the others when you want. Chat, points, alerts and moderation treat every
              platform the same, so no viewer is a second-class one.
            </p>
            <p className="mt-8 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-5xl font-extrabold tracking-[-0.04em] sm:text-7xl" aria-label="Twitch, Kick and YouTube">
              {(['twitch', 'kick', 'youtube'] as const).map((b) => (
                <span key={b} className="inline-flex items-center gap-4">
                  <Mark brand={b} chip className="size-[0.8em] self-center" />
                  {b === 'twitch' ? 'Twitch' : b === 'kick' ? 'Kick' : 'YouTube'}
                </span>
              ))}
            </p>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-8 lg:py-24">
          <h2 className="text-4xl font-extrabold leading-tight tracking-[-0.03em]">two apps for when you're live.</h2>
          <p className="mt-4 max-w-[56ch] text-base leading-7 text-muted-foreground">
            They sign in with your moomu account, so there's nothing to paste. Windows and macOS.
          </p>
          <Tabs defaultValue="chat" className="mt-8">
            <TabsList>
              <TabsTrigger value="chat" className="min-h-11">
                moomu Chat
              </TabsTrigger>
              <TabsTrigger value="control" className="min-h-11">
                moomu Control
              </TabsTrigger>
            </TabsList>
            <TabsContent value="chat" className="mt-6">
              <App
                text="Every platform's chat in one window, with badges, emotes and mod actions where you'd expect them. Type a command and it fills in as you go."
                href={`${RELEASES}/moomu-chat/releases/latest`}
                name="Chat"
              />
            </TabsContent>
            <TabsContent value="control" className="mt-6">
              <App
                text="Change your title and category on every platform at once and keep an eye on the stream without opening a browser tab."
                href={`${RELEASES}/moomu-control/releases/latest`}
                name="Control"
              />
            </TabsContent>
          </Tabs>
        </section>

        <section className="bg-black text-white">
          <div className="mx-auto flex max-w-6xl flex-col items-start gap-8 px-4 py-16 sm:px-8 lg:flex-row lg:items-end lg:justify-between lg:py-24">
            <h2 className="max-w-[16ch] text-4xl font-extrabold leading-tight tracking-[-0.03em] sm:text-5xl">
              your next stream can run on moomu.
            </h2>
            <ButtonLink href={start.href} size="lg" className="h-12 bg-lime px-8 font-semibold text-black hover:bg-lime/90">
              {start.label}
            </ButtonLink>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}

function App({ text, href, name }: { text: string; href: string; name: string }) {
  return (
    <div className="flex flex-col items-start gap-6 rounded-3xl bg-card p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
      <p className="max-w-[52ch] text-lg leading-8">{text}</p>
      <ButtonLink href={href} variant="secondary" size="lg" className="h-12 shrink-0 px-6 font-semibold" target="_blank" rel="noreferrer">
        Download {name}
      </ButtonLink>
    </div>
  );
}
