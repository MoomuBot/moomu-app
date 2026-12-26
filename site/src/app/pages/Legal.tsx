// /privacy and /terms. One layout for both: a contents list that stays put
// on wide screens, and the text in a column sized for reading.
import { type ReactNode, useEffect } from 'react';
import { A } from '@/app/router';
import { SiteFrame } from '@/app/ui/site';

const CONTACT = 'contact@moomu.live';

interface Part { id: string; title: string; body: ReactNode }

function Legal({ signedIn, title, updated, lead, parts }: { signedIn: boolean; title: string; updated: string; lead: string; parts: Part[] }) {
  useEffect(() => { document.title = `${title} · moomu`; }, [title]);
  return (
    <SiteFrame signedIn={signedIn} wide>
      <div className="grid gap-8 pt-8 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-16 lg:pt-12">
        <nav aria-label="On this page" className="hidden lg:block">
          <ol className="sticky top-8 flex flex-col text-sm">
            {parts.map((p) => (
              <li key={p.id}>
                <a href={`#${p.id}`} className="flex min-h-(--control-height) items-center rounded-md px-3 text-muted-foreground hover:bg-muted hover:text-foreground">{p.title}</a>
              </li>
            ))}
          </ol>
        </nav>
        <article className="max-w-[68ch]">
          <h1 className="text-[2rem] font-semibold leading-9 tracking-tight">{title}</h1>
          <p className="mt-4 text-base leading-6">{lead}</p>
          <p className="mt-3 text-xs text-muted-foreground">Last changed {updated}.</p>
          {parts.map((p) => (
            <section key={p.id} id={p.id} className="scroll-mt-8 border-t border-border pt-8 mt-8">
              <h2 className="text-[1.375rem] font-semibold leading-7 tracking-tight">{p.title}</h2>
              <div className="mt-4 flex flex-col gap-4 text-base leading-7 [&_code]:rounded-md [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-sm [&_a]:text-brand-ink [&_a]:underline [&_a]:underline-offset-4">{p.body}</div>
            </section>
          ))}
        </article>
      </div>
    </SiteFrame>
  );
}

/** A list of facts, each opening with what it covers. */
function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="flex flex-col gap-4">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt className="font-semibold">{k}</dt>
          <dd className="text-muted-foreground">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Points({ items }: { items: ReactNode[] }) {
  return <ul className="flex list-disc flex-col gap-2 pl-6 marker:text-muted-foreground">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}

const mail = <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;

export function Privacy({ signedIn }: { signedIn: boolean }) {
  return (
    <Legal signedIn={signedIn} title="Privacy" updated="16 December 2026"
      lead="What moomu keeps, why it keeps it, and how to delete it. moomu never sells your data or shares it for advertising."
      parts={[
        { id: 'keeps', title: 'What moomu keeps', body: (
          <Facts items={[
            ['The account you sign in with', 'Its id, name, display name and profile picture address, from whichever of Kick, Twitch or YouTube you use.'],
            ['Viewer sign-in', 'Moomu checks your profile with the platform and discards the viewer access and refresh tokens. You can link other profiles to the same Moomu account without setting up a channel.'],
            ['My points', 'Moomu keeps a private list of up to 12 recent channels and when your points changed there. It uses that list to show your current balances, ranks and up to ten recent changes per channel.'],
            ['Creator permissions', 'When you authorize a creator connection, Moomu encrypts the access and refresh tokens it stores to receive channel events and chat and run the features you enable.'],
            ['Moderation permission, if you allow it', 'A second pair of Twitch tokens that can remove messages and time out chatters, encrypted the same way, and used only for the moderation rules you turn on.'],
            ['Command permission, if you allow it', 'A Twitch token that can make clips, change your stream title and category, and read your followers, encrypted the same way. It’s used only when someone at the level you set runs !clip, !settitle, !setgame or !followage.'],
            ['Chat alert permission, if you allow it', 'A Twitch token that can read your charity donations, ad breaks, hype trains, predictions and polls, encrypted the same way, so the chat alerts you turn on can announce them. moomu keeps the category and title it saw last, to notice changes.'],
            ['Your StreamElements token, if you import', 'Used once to read your StreamElements commands, timers, points, watch time and stream history, then thrown away. moomu never stores it. The stream history it brings over (past streams, and the names behind their follows, subs, bits, raids and tips) stays with your channel until you delete your account.'],
            ['Your AI API key, if you set up !ask', 'Encrypted with your channel and used only to send your chat’s questions to the AI company you pick (Anthropic, OpenAI, Google, xAI, DeepSeek, Mistral or OpenRouter). moomu never shows the key again, and forgets it when you remove it or delete your account. That company receives each question, the viewer’s name and your extra instructions, under its own privacy policy. OpenRouter passes them on to the company behind the model it uses. moomu doesn’t keep the questions.'],
            ['Translations, if you turn on !translate', 'The line a viewer asks to translate goes to Google Translate, or to the AI company you set up for !ask if you choose that. moomu doesn’t keep it.'],
            ['Tips, if a creator accepts them', 'The display name, amount and message can appear on stream and may be read aloud. Stripe handles the payment and receives an optional receipt email. Moomu keeps payment and refund references, payment method type, country, IP address, a masked email hint and coded identifiers to help detect abuse and handle disputes. Moomu never stores your full card number. The creator can review a private timeline for a disputed tip and respond through Stripe. Moomu never submits evidence automatically. An active dispute can restrict that card on the channel. A fraud dispute lost by the creator can block the card across Moomu. Tip records are removed when the streamer deletes their account. Stripe keeps its own records.'],
            ['Text to speech', 'Moomu sends the filtered text for spoken tips, platform alerts, channel rewards, store messages and browser previews to Amazon Polly to generate audio. Depending on the creator’s settings, this can include a display name, amount and message. Browser previews return audio to the dashboard without adding it to the stream queue.'],
            ['Chat list permission, if you allow it', 'A Twitch token that can read who’s in your chat, encrypted the same way, and used only to pay loyalty points to viewers who watch without chatting.'],
            ['Kick, if you link it', 'Your Kick account’s id, name, channel name and profile picture, whether you’re live, and the access and refresh tokens Kick gives moomu, encrypted the same way. Kick then sends moomu your chat, follows, subs, gifted subs, Kicks, reward redemptions and live status. moomu uses the tokens to answer commands in your Kick chat, to delete messages and time out chatters under your moderation rules, and, only if you allow title edits, to change your Kick stream title.'],
            ['YouTube, if you link it', 'Your YouTube channel’s id, name, handle, profile picture and subscriber count (unless you hide it), and the access and refresh tokens Google gives moomu, encrypted the same way. While you’re live, moomu reads your live chat, Super Chats, Super Stickers and memberships included, and checks every few minutes whether you went live. It uses the same access to answer commands in your live chat as your channel, and to delete messages and time out chatters under your moderation rules.'],
            ['TikTok, if you link it', 'Your TikTok account’s id, username, name, profile picture and follower count, shown on your channel page. TikTok gives apps no access to LIVE, so moomu reads nothing else.'],
            ['Spotify, if you connect it for song requests', <>The tokens Spotify gives moomu, encrypted the same way, used to find requested songs, add them to your Spotify queue, read what’s playing, skip a removed request, and save a song to your library when you use <code>!songlike</code>. moomu keeps waiting and recent requests with each requester’s name, and the songs you ban.</>],
            ['Your linked accounts, in your own apps', 'moomu Chat and moomu Control, signed in as you, can ask moomu for your Kick or YouTube access so they can show and send your chat. Nobody else can.'],
            ['Uploads', 'The sounds and images you upload for alerts and overlays, kept with your channel until you delete them or your account.'],
            ['Marketplace designs', 'Your drafts, source code, design settings, designer name, listing details and review feedback belong to your account. Reviewers see submissions and published sets. Published listings show your designer name, a shop ID and details about the set. Anyone can download a published free set, including its code. Keep secrets and private links out of your files. Bookmarks stay in your browser.'],
            ['Listing galleries', 'Saving a listing uploads the images and videos you choose, their captions and still previews. Reviewers can see them after submission. Files on a public listing are public, including any metadata in the originals. Remove sensitive details before uploading. Unpublishing hides the gallery and keeps the draft. Screenshots used with Try my scene stay on your device.'],
            ['Marketplace test orders', 'For sandbox checkout, Stripe receives the design title, price, order reference, fee and connected test account. moomu stores the order, design version, payment references and status to provide access and show sales. The seller sees the order details without the buyer’s account information. Only use test payment details.'],
            ['Your channel’s activity', 'Follows, subs, gifted subs, cheers, raids, chat messages, and when your stream starts, ends or changes title, with the viewer names Twitch sends. This is your Activity feed and history.'],
            ['Your settings', 'Alert settings, your goal, your overlay layouts, whether alerts are paused or muted, and your overlay link.'],
            ['Your chat bot', 'Its commands, timers, counters and quotes, how often each command ran, and when each last ran, for cooldowns.'],
            ['Moderation', 'Your rules and word lists, and a log of the last 500 actions with the message that broke a rule and who sent it. Strikes against a chatter are forgotten after an hour.'],
            ['Loyalty points, if you turn them on', 'Moomu stores each viewer’s platform ID, name, balance and total earned, plus the newest 20,000 balance changes in your channel. Verified accounts linked to the same Moomu account share one balance per channel.'],
            ['Your points store, if you open it', <>Your rewards, and each redemption with the viewer’s name, what they wrote with it and whether it’s done (every waiting one, and the newest 5,000 others). Your public rewards page, at <code>/s/</code> plus your Moomu handle, shows your rewards and the ten viewers with the most points, and lets anyone look up a viewer’s points, as <code>!points</code> does in chat.</>],
            ['Giveaways, if you run them', 'Each giveaway’s prize, settings, seed and winners, and each entry with the viewer’s Twitch id, name and tickets (your last 50 giveaways).'],
            ['Your team, if you use it', 'A random team ID lets you share your profile with another channel owner. For each teammate, moomu stores their platform, user ID, name and picture, their role and when they were added. Each teammate’s account keeps your channel’s name and their role so they can open it.'],
            ['Sign-ins', 'Moomu stores when each browser or app session started and a one-way hash of its secret. For an app, we also record its name, last use and, when supplied, version and operating system so you can identify it in Connected apps.'],
            ['Ways to sign in, if you add them in Settings', 'Your email address and when you confirmed it; the username you choose to sign in with; a password as a slow one-way hash (Argon2id), never the password itself; each passkey’s public key, name, and when it was added and last used (the private key never leaves your device or password manager); and for two-factor, the authenticator secret encrypted by moomu and a one-way hash of each recovery code. Emailed sign-in links and codes are kept as hashes for 15 minutes, until used. moomu emails you from noreply@moomu.live, through Cloudflare Email Service, only for sign-in links, codes and notices about changes to how you sign in. To check a new password against known leaks, moomu sends the first five characters of its SHA-1 hash to Have I Been Pwned, never the password.'],
          ]} />
        ) },
        { id: 'never', title: 'What moomu doesn’t do', body: (
          <Points items={[
            'It posts in your chat (on Twitch, Kick or YouTube) only when you turn on the chat bot (to answer your commands, counters and quotes, and to post your timers) or moderation notices. It removes messages or times out chatters only under moderation rules you turn on. It changes your title or category, or makes a clip, only when an allowed chatter runs a built-in command for it. It changes nothing else on your channel.',
            'It doesn’t sell your data, show ads, or share data with anyone for advertising.',
            'It has no analytics or tracking scripts. Its pages load profile pictures and emotes from Twitch, Kick, YouTube, TikTok, 7TV, BetterTTV and FrankerFaceZ. Stripe provides the payment form on tip pages and the financial tools in the creator’s Tips dashboard.',
            'moomu’s use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. YouTube data is used only to run the features above for the channel that linked it, is never sold, never used for advertising, and never read by people except when you ask for help with your own account.',
          ]} />
        ) },
        { id: 'cookies', title: 'Cookies and browser storage', body: (
          <p>moomu sets one cookie to keep you signed in (<code>moomu_session</code>, for up to 30 days), and a few short-lived cookies while you sign in, which protect the sign-in and remember the page to come back to (for up to 15 minutes). Your theme, your Activity filters and the setup steps you finished are kept in this browser’s storage. None of these are used for tracking.</p>
        ) },
        { id: 'who', title: 'Who can see what', body: (
          <Points items={[
            'Your activity, chat and settings are visible only to you when signed in, to teammates you add, and to apps you connected.',
            'Your channel page shows the Kick, Twitch, YouTube and TikTok accounts you linked, with their names and links.',
            'If you choose to appear on a tip leaderboard, anyone visiting the tip page can see the display name, amount and currency of that tip while it ranks. The leaderboard never shows your message, email or payment reference. To remove an entry, use Payment help on the tip page and share your reference privately.',
            'Anyone with your overlay link sees what it puts on stream (alerts and the widgets you add), and nothing else. You can replace the link at any time on the Overlays page.',
          ]} />
        ) },
        { id: 'where', title: 'Where it’s stored', body: (
          <p>moomu runs on Cloudflare Workers. Your data is stored in Cloudflare Durable Objects and encrypted in transit and at rest by Cloudflare. moomu also encrypts every sign-in token (Twitch, Kick, YouTube, TikTok and Spotify) itself.</p>
        ) },
        { id: 'how-long', title: 'How long it’s kept', body: (
          <p>Sign-in sessions end after 30 days and unused connection codes for apps after 10 minutes. Account deletion removes your marketplace listings and unlinks your account from test orders. The other party keeps their order record, including the design and public designer name. Copies that people already downloaded or installed stay with them.</p>
        ) },
        { id: 'delete', title: 'Deleting your data', body: (
          <>
            <p>In <A href="/viewer/security">Security</A>, open Account deletion and choose Delete account. This permanently deletes your sign-ins, private list of recent channels, settings and app connections. It also deletes the Moomu channels you own, including their chat history and overlay links. Other creators keep their own chat and points records.</p>
            <p>Open <A href="/viewer">My points</A> to unlink a viewer profile. Its remaining points stay with that profile on each channel. Your other browsers and connected apps will be signed out.</p>
            <p>Creators can disconnect a stream integration with Unlink on the <A href="/app/platforms">Platforms</A> page. Viewer sign-ins are separate. You can also remove moomu’s access from your Google, Kick, Twitch, TikTok or Spotify account settings at any time.</p>
          </>
        ) },
        { id: 'contact', title: 'Contact', body: <p>For questions about your data, or to ask to see or delete it, write to {mail}.</p> },
      ]} />
  );
}

export function Terms({ signedIn }: { signedIn: boolean }) {
  return (
    <Legal signedIn={signedIn} title="Terms" updated="16 December 2026"
      lead="The rules for using moomu: the website at moomu.live, its dashboard, overlays, chat bot and tip pages, and the moomu Chat and moomu Control apps. By using moomu you agree to them."
      parts={[
        { id: 'account', title: 'Your account', body: (
          <Points items={[
            'You sign in with Kick, Twitch or YouTube. You’re responsible for what happens in your moomu account and on the channels you link.',
            <>When you link Kick, Twitch, YouTube, TikTok or Spotify, you let moomu act for you there as the <A href="/privacy">privacy page</A> describes. Their own terms still apply to you, including YouTube’s Terms of Service and Twitch’s, Kick’s, TikTok’s and Spotify’s.</>,
            <>You can disconnect creator integrations in the dashboard or delete your Moomu account from <A href="/viewer/security">Security</A>.</>,
          ]} />
        ) },
        { id: 'fair', title: 'Using moomu fairly', body: (
          <>
            <Points items={[
              'Use moomu only for channels you own or are allowed to manage.',
              'Don’t use it to send spam, harass people, or post content that breaks the law or a platform’s rules.',
              'Don’t try to break, overload or get around moomu’s limits and security, or reach other people’s data.',
              'Upload only sounds, images and widgets you have the right to use.',
            ]} />
            <p>moomu may suspend or remove an account that breaks these rules.</p>
          </>
        ) },
        { id: 'tips', title: 'Tips', body: (
          <><p><strong>Tips are voluntary, final and non-refundable.</strong> Check the recipient, amount and currency before you pay. Stripe processes the payment on the creator’s account under Stripe’s terms. Changing your mind or entering the wrong amount does not qualify for a refund.</p>
          <p>Your name, amount and message may appear on stream or be read aloud. Creators choose what to show. A tip does not guarantee an alert, a spoken message, media playback or a leaderboard position. Moderation or a playback failure does not entitle you to a refund.</p>
          <p>Exceptions are limited to verified payment errors, such as a single payment being processed twice, and refunds required by law. Your legal rights, including the right to dispute an unauthorized charge, remain in effect. To report an error, use Payment help on the tip page and share your tip reference privately. Never send card details. If you can’t reach the creator, contact {mail}.</p></>
        ) },
        { id: 'content', title: 'Your content', body: (
          <p>What you put into moomu (commands, quotes, uploads, overlay layouts and settings) stays yours. You let moomu store and show it only to run the features you use.</p>
        ) },
        { id: 'others', title: 'Other services', body: (
          <p>moomu depends on Twitch, Kick, YouTube, TikTok, Spotify, Stripe, Cloudflare and the AI companies you choose for !ask. If one of them changes or stops what it offers, a moomu feature may change or stop with it.</p>
        ) },
        { id: 'warranty', title: 'No warranty', body: (
          <p>moomu is provided as it is, without any warranty. Alerts, chat, song requests and tips may be late, missing or wrong at times. To the extent the law allows, moomu isn’t liable for lost revenue, lost data or other indirect losses from using it.</p>
        ) },
        { id: 'changes', title: 'Changes', body: (
          <p>These terms may change as moomu does. The date at the top shows the last change. Using moomu after a change means you accept the new terms.</p>
        ) },
        { id: 'contact', title: 'Contact', body: <p>For questions about these terms, write to {mail}.</p> },
      ]} />
  );
}
