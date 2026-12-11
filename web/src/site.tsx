// Pieces shared by the public pages (home, /device, /privacy, /terms), and
// the privacy and terms pages themselves.

import { useEffect, type ReactNode } from 'react';
import { Link } from './router';
import { Logo } from './ui';

export function SiteHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="site-nav">
      <Link className="brand" href="/" aria-label="Moomu home">
        <Logo />
      </Link>
      {children}
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <span>© {new Date().getFullYear()} Moomu</span>
      <nav className="footer-links" aria-label="About Moomu">
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
        <span>Not affiliated with Kick, Twitch or YouTube.</span>
      </nav>
    </footer>
  );
}

/** Where questions about data and these terms go. */
export const CONTACT = 'contact@moomu.live';

const UPDATED = '11 December 2026';

/** The header of the privacy and terms pages. */
function LegalHeader({ signedIn }: { signedIn: boolean }) {
  return (
    <SiteHeader>
      <span className="spacer" />
      {signedIn
        ? <Link className="btn primary" href="/app"><span className="wide-only">Open dashboard</span><span className="phone-only">Dashboard</span></Link>
        : <Link className="btn" href="/">Home</Link>}
    </SiteHeader>
  );
}

export function PrivacyPage({ signedIn }: { signedIn: boolean }) {
  useEffect(() => {
    document.title = 'Privacy · Moomu';
  }, []);

  return (
    <div className="site">
      <LegalHeader signedIn={signedIn} />
      <main id="content" className="prose wrap">
        <h1>Privacy</h1>
        <p className="prose-lede">
          What Moomu keeps, why, and how to delete it. In short: only what it needs to run your alerts and
          dashboard, never sold or shared for advertising, and gone the moment you delete your account.
        </p>
        <p className="prose-meta">Last updated {UPDATED}.</p>

        <h2>What Moomu keeps</h2>
        <ul>
          <li><b>The account you sign in with:</b> its id, name, display name and profile picture address, from Kick, Twitch or YouTube, whichever you use.</li>
          <li>
            <b>Your sign in:</b> the access and refresh tokens the platform you sign in with or link gives Moomu, encrypted before
            they are stored. Moomu uses them only to receive your channel's events and chat, and for the features below you turn on.
          </li>
          <li>
            <b>Moderation permission, if you allow it:</b> a second pair of Twitch tokens that may remove
            messages and time out chatters, encrypted the same way and used only for the moderation rules you turn on.
          </li>
          <li>
            <b>Command permission, if you allow it:</b> a Twitch token that may make clips, change your
            stream title and category, and read your followers, encrypted the same way and used only when
            someone with the level you set runs !clip, !settitle, !setgame or !followage.
          </li>
          <li>
            <b>Chat alert permission, if you allow it:</b> a Twitch token that may read your charity
            donations, ad breaks, hype trains, predictions and polls, encrypted the same way, so the chat
            alerts you turn on can announce them. Moomu keeps the category and title it last saw, to notice changes.
          </li>
          <li>
            <b>Your StreamElements token, if you import:</b> used once to read your StreamElements commands,
            timers, points, watch time and stream history, then thrown away. Moomu never stores it. The stream history
            it brings over (past streams and the names behind their follows, subs, bits, raids and tips) is kept with
            your channel and removed when you delete your account.
          </li>
          <li>
            <b>Your AI API key, if you set up !ask:</b> encrypted with your channel and used only to send
            questions from your chat to the AI company you pick (Anthropic, OpenAI, Google, xAI, DeepSeek, Mistral or OpenRouter). Moomu never shows the key
            again and forgets it when you remove it or delete your account. That company receives each question, the
            viewer's name and your extra instructions, under its own privacy policy. OpenRouter passes them on to the
            company behind the model it uses. Moomu does not keep the questions.
          </li>
          <li>
            <b>Translations, if you turn on !translate:</b> the line a viewer asks to translate is sent to Google
            Translate, or to the AI company you set up for !ask if you choose that. Moomu does not keep it.
          </li>
          <li>
            <b>Tips, if a streamer takes them:</b> the tipper's name, message, amount, payment method type, country and
            IP address, and a coded form of their email and card that cannot be turned back into them. Moomu uses these
            to stop fraud and to answer chargebacks with evidence. Card details go only to Stripe; Moomu never sees them.
            Someone who disputes a tip is blocked from tipping on every Moomu channel. If the streamer has tips read
            aloud, the tipper's name, the amount and the message are sent to Amazon Polly (or Cloudflare's own speech
            model when Polly is unavailable) to make the audio, which is kept with the tip. Tip records are removed when
            the streamer deletes their account.
          </li>
          <li>
            <b>Chat list permission, if you allow it:</b> a Twitch token that may read who is in your chat,
            encrypted the same way and used only to pay loyalty points to viewers who watch without chatting.
          </li>
          <li>
            <b>Kick, if you link it:</b> your Kick account's id, name, channel name and profile picture, whether
            you are live, and the access and refresh tokens Kick gives Moomu, encrypted the same way. Kick then sends
            Moomu your chat, follows, subs, gifted subs, Kicks, reward redemptions and live status. Moomu uses the
            tokens to answer commands in your Kick chat, to delete messages and time out chatters under your
            moderation rules, and, only if you allow title edits, to change your Kick stream title.
          </li>
          <li>
            <b>YouTube, if you link it:</b> your YouTube channel's id, name, handle, profile picture and subscriber
            count (unless you hide it), and the access and refresh tokens Google gives Moomu, encrypted the same way.
            While you are live, Moomu reads your live chat, including Super Chats, Super Stickers and memberships, and
            checks every few minutes whether you went live. It uses the same access to answer commands in your live
            chat as your channel, and to delete messages and time out chatters under your moderation rules.
          </li>
          <li>
            <b>TikTok, if you link it:</b> your TikTok account's id, username, name, profile picture and follower
            count, shown on your channel page. TikTok gives apps no access to LIVE, so Moomu reads nothing else.
          </li>
          <li>
            <b>Spotify, if you connect it for song requests:</b> the tokens Spotify gives Moomu, encrypted the same
            way, used to find requested songs, add them to your Spotify queue, read what is playing, skip a removed
            request, and save a song to your library when you use <code>!songlike</code>. Moomu keeps the waiting and
            recent requests with each requester's name, and the songs you ban.
          </li>
          <li>
            <b>Your linked accounts in your own apps:</b> Moomu Chat and Moomu Control, signed in as you, can ask
            Moomu for your Kick or YouTube access so they can show and send your chat. No one else can.
          </li>
          <li>
            <b>Uploads:</b> the sounds and images you upload for alerts and overlays, kept with your channel until you
            delete them or your account.
          </li>
          <li>
            <b>Your channel's activity:</b> follows, subs, gifted subs, cheers, raids, chat messages, and
            when your stream starts, ends or changes title, with the viewer names Twitch sends. This is your
            Activity feed and history.
          </li>
          <li><b>Your settings:</b> alert settings, your goal, your overlay layouts, whether alerts are paused or muted, and your overlay link.</li>
          <li><b>Your chat bot:</b> its commands, timers, counters and quotes, how often each command was used, and when each was last used, for cooldowns.</li>
          <li>
            <b>Moderation:</b> your rules and word lists, and a log of the last 500 actions with the message
            that broke a rule and who sent it. Strikes against a chatter are forgotten after an hour.
          </li>
          <li>
            <b>Loyalty points, if you turn them on:</b> for each viewer who earns them, their Twitch id, name,
            balance and total earned, and a history of why their balance changed (the newest 20,000 changes in your channel).
          </li>
          <li>
            <b>Your points store, if you open it:</b> your rewards, and each redemption with the viewer's name,
            what they wrote with it and whether it is done (every waiting one, and the newest 5,000 others).
            Your public points page at <code>/s/</code> and your Twitch name shows your rewards and the ten viewers
            with the most points, and lets anyone look up a viewer's points, as <code>!points</code> does in chat.
          </li>
          <li>
            <b>Giveaways, if you run them:</b> each giveaway's prize, settings, seed and winners, and each entry
            with the viewer's Twitch id, name and tickets (your last 50 giveaways).
          </li>
          <li>
            <b>Your team, if you add one:</b> each teammate's Twitch id, name and picture, their role, and when they
            were added. Each teammate's account keeps your channel's name and their role, so they can open it.
          </li>
          <li>
            <b>Sign ins:</b> for each browser session and each connected app (such as Moomu Control), a one way hash
            of its secret, when it was made and when an app was last used. Moomu cannot recover the secret from it.
          </li>
          <li>
            <b>Ways to sign in, if you add them in Settings:</b> your email address and when you confirmed it; the
            username you choose to sign in with; a password as a slow one way hash (Argon2id), never the password itself; each passkey's public key, name,
            and when it was added and last used (the private key never leaves your device or password manager);
            and for two-factor, the authenticator secret encrypted by Moomu and a one way hash of each recovery
            code. Emailed sign-in links and codes are kept as hashes for 15 minutes, until used. Moomu emails you
            from noreply@moomu.live, sent through Cloudflare Email Service, only for sign-in links, codes and
            notices about changes to how you sign in. To check a new password against known leaks, Moomu sends
            the first five characters of its SHA-1 hash to Have I Been Pwned, never the password.
          </li>
        </ul>

        <h2>What Moomu does not do</h2>
        <ul>
          <li>It posts in your chat (on Twitch, Kick or YouTube) only when you turn on the chat bot (to answer your commands, counters and quotes, and to post your timers) or moderation notices, and it removes messages or times out chatters only under moderation rules you turn on. It changes your title or category, or makes a clip, only when an allowed chatter runs a built-in command for it. It does not change anything else on your channel.</li>
          <li>It does not sell your data, show ads, or share data with anyone for advertising.</li>
          <li>
            It has no analytics or tracking scripts. Its pages load nothing from other sites except profile pictures
            and emotes from Twitch, Kick, YouTube, TikTok, 7TV, BetterTTV and FrankerFaceZ, and Stripe's payment form
            on tip pages.
          </li>
          <li>
            Moomu's use of information received from Google APIs adheres to the Google API Services User Data Policy,
            including the Limited Use requirements. YouTube data is used only to run the features above for the
            channel that linked it, is never sold, never used for advertising, and never read by people except when
            you ask for help with your own account.
          </li>
        </ul>

        <h2>Cookies and browser storage</h2>
        <p>
          Moomu sets one cookie to keep you signed in (<code>moomu_session</code>, for up to 30 days) and a few
          short lived cookies while you sign in, which protect the sign in and remember the page to return to
          (for up to 15 minutes). Your theme, your Activity filters and which setup steps you finished are kept in this
          browser's storage.
          None of these are used for tracking.
        </p>

        <h2>Who can see what</h2>
        <ul>
          <li>Your activity, chat and settings are visible only to you when signed in, to teammates you add, and to apps you connected.</li>
          <li>Your channel page shows the Kick, Twitch, YouTube and TikTok accounts you linked, with their names and links.</li>
          <li>Anyone with your overlay link sees what it puts on stream (alerts and the widgets you add), nothing else. You can replace the link at any time on the Overlay page.</li>
        </ul>

        <h2>Where it is stored</h2>
        <p>
          Moomu runs on Cloudflare Workers. Your data is stored with Cloudflare Durable Objects, and is
          encrypted in transit and at rest by Cloudflare. Every sign in token (Twitch, Kick, YouTube, TikTok and
          Spotify) is also encrypted by Moomu itself.
        </p>

        <h2>How long it is kept</h2>
        <p>
          Until you delete your account. Sign in sessions end after 30 days, and unused connection codes for
          apps after 10 minutes.
        </p>

        <h2>Deleting your data</h2>
        <p>
          In <Link href="/app/settings">Settings</Link>, choose <b>Delete account</b>. Moomu then asks each platform you linked to
          stop sending your channel's events, deletes your account, activity, chat history, settings, overlay
          links and connected apps at once, and asks each platform to forget its sign in where the platform allows it.
          This cannot be undone. You can also remove Moomu's access in your Kick, Twitch or Google account settings.
        </p>
        <p>
          To remove one linked account, choose <b>Unlink</b> on the <Link href="/app/platforms">Platforms</Link> page.
          Moomu asks the platform to cancel its tokens where the platform allows it, and forgets the account and its
          tokens. You can also remove Moomu's access from your Google, Kick, Twitch, TikTok or Spotify account settings at any time.
        </p>

        <h2>Contact</h2>
        <p>
          Questions about your data, or a request to see or delete it: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}

export function TermsPage({ signedIn }: { signedIn: boolean }) {
  useEffect(() => {
    document.title = 'Terms · Moomu';
  }, []);

  return (
    <div className="site">
      <LegalHeader signedIn={signedIn} />
      <main id="content" className="prose wrap">
        <h1>Terms of service</h1>
        <p className="prose-lede">
          The rules for using Moomu: the website at moomu.live, its dashboard, overlays, chat bot and tip pages, and
          the Moomu Chat and Moomu Control apps. By using Moomu you agree to them.
        </p>
        <p className="prose-meta">Last updated {UPDATED}.</p>

        <h2>Your account</h2>
        <ul>
          <li>You sign in with Kick, Twitch or YouTube. You are responsible for what happens in your Moomu account and on the channels you link.</li>
          <li>
            When you link Kick, Twitch, YouTube, TikTok or Spotify, you let Moomu act for you there as the
            {' '}<Link href="/privacy">privacy page</Link> describes. Their own terms still apply to you, including
            YouTube's Terms of Service and Twitch's, Kick's, TikTok's and Spotify's.
          </li>
          <li>You can unlink an account or delete your Moomu account at any time from the dashboard.</li>
        </ul>

        <h2>Using Moomu fairly</h2>
        <ul>
          <li>Use Moomu only for channels you own or are allowed to manage.</li>
          <li>Do not use it to send spam, harass people, or post content that breaks the law or a platform's rules.</li>
          <li>Do not try to break, overload or get around Moomu's limits and security, or reach other people's data.</li>
          <li>Upload only sounds, images and widgets you have the right to use.</li>
        </ul>
        <p>Moomu may suspend or remove an account that breaks these rules.</p>

        <h2>Tips</h2>
        <p>
          Tips are paid through the streamer's own Stripe account, so a tip is a payment from the tipper to the
          streamer, not to Moomu. Stripe's terms apply to every payment. Refunds and disputes are between the tipper,
          the streamer and Stripe. Someone who disputes a tip may be blocked from tipping on every Moomu channel.
        </p>

        <h2>Your content</h2>
        <p>
          What you put into Moomu (commands, quotes, uploads, overlay layouts and settings) stays yours. You let
          Moomu store and show it only to run the features you use.
        </p>

        <h2>Other services</h2>
        <p>
          Moomu depends on Twitch, Kick, YouTube, TikTok, Spotify, Stripe, Cloudflare and the AI companies you choose
          for !ask. If one of them changes or stops what it offers, a Moomu feature may change or stop with it.
        </p>

        <h2>No warranty</h2>
        <p>
          Moomu is provided as it is, without any warranty. Alerts, chat, song requests and tips may be late, missing
          or wrong at times. To the extent the law allows, Moomu is not liable for lost revenue, lost data or other
          indirect losses from using it.
        </p>

        <h2>Changes</h2>
        <p>
          These terms may change as Moomu does. The date at the top shows the last change. Using Moomu after a change
          means you accept the new terms.
        </p>

        <h2>Contact</h2>
        <p>Questions about these terms: <a href={`mailto:${CONTACT}`}>{CONTACT}</a></p>
      </main>
      <SiteFooter />
    </div>
  );
}
