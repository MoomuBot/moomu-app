# The Moomu API for apps such as Moomu Control

Apps sign in to a streamer's Moomu with a device code, then call the same API the dashboard uses with an API token. All bodies are JSON.

## Signing in (device code)

The flow follows OAuth's device authorization grant (RFC 8628).

1. **Start.** `POST /v1/device/code` with `{"clientName": "Moomu Control"}`. The reply:

   ```json
   {
     "device_code": "64 hex characters, keep it private",
     "user_code": "BCDF-GHJK",
     "verification_uri": "https://moomu.live/device",
     "verification_uri_complete": "https://moomu.live/device?code=BCDF-GHJK",
     "expires_in": 600,
     "interval": 5
   }
   ```

2. **Show the code.** Show `user_code` and open `verification_uri_complete` in the browser. The creator signs in with Moomu, checks the account, app name and code, then chooses Allow access or Deny. A browser can include the displayed `accountId` with its decision. A changed account gets 409 and leaves the code available.

3. **Poll.** Every `interval` seconds, `POST /v1/device/token` with `{"deviceCode": "..."}`. Until the streamer answers, the reply is a 400 with `{"error": "authorization_pending"}`. Other errors: `slow_down` (wait longer between polls), `access_denied` (the streamer pressed Deny), `expired_token` (the code expired, or the token was already handed out: start again). On success:

   ```json
   { "access_token": "moomu_<account id>.<secret>", "token_type": "Bearer", "account_id": "..." }
   ```

   The token is handed out once. Store it like a password (on Windows, in Credential Manager).

## Calling the API

Send `Authorization: Bearer moomu_...` on every request. API tokens do not expire on their own; the streamer can remove an app in Settings, after which calls get 401 and the app should sign in again.

Chat and Control include `X-Moomu-Client` (the name used in the approval), `X-Moomu-Version` and `X-Moomu-OS` (`windows`, `macos` or `linux`) on authenticated requests. These are labels for the user. They grant no access. When Chat uses Control’s saved sign-in, the two apps share one session.

Open `/app/settings?section=apps` to manage installations. Append `channel` with the URL-encoded channel key to dashboard links, for example `/app/checks?channel=kick%3A123`. A link for an inaccessible channel prompts the user to choose another account. `GET /v1/desktop/chat` and `GET /v1/desktop/control` return the latest release version for installer links.

An API token can't read or change how the streamer signs in: `/v1/account/sign-in/*` (see [site.md](site.md#signing-in)) takes only the browser session.

| Call | What it does |
| --- | --- |
| `GET /v1/me` | The account, its linked identities and channels, each channel with `key`, `role` (`owner`, `editor`, `moderator` or `viewer`), `name`, `login` and `avatar`. A channel may also have a public `profile` with a Moomu name, handle and revision. Select an owned channel by role and keep its stable key when the name changes. See [Team](site.md#team) for role limits. A refused call gets 403 with the reason. |
| `GET /v1/channels/{key}/team` | Owner only. Returns the owner's shareable `teamId`, the team size limit `max` and `team`. Each member has `id`, `platform`, `login`, `name`, `avatar`, `role`, `addedAt` and `joined`. Treat the member ID as opaque and URL-encode it in paths. |
| `POST /v1/channels/{key}/team/preview` | Owner only. Send `{"teamId":"team-…"}` to view the account's platform and public profile before granting access. |
| `POST /v1/channels/{key}/team` | Owner only. Send `{"teamId":"team-…","role":"editor"}` to add a verified account. Unknown IDs return 404. Existing membership or a full team returns 409. Legacy clients can still invite a Twitch username using `login` in place of `teamId`. |
| `POST /v1/channels/{key}/team/{id}/role`, `.../team/{id}/remove` | Owner only. Send `{"role":"moderator"}` to change an existing member's role, or use the remove endpoint to revoke access. Both return the updated team. |
| `GET /v1/channels/{key}/history?filter=alerts&limit=100&before=&q=` | Events, newest first. `filter` is `alerts`, `chat` or left out for both. `q` searches names and messages. |
| `GET /v1/channels/{key}/summary?since=<ms>` | Counts by kind since a time, and bits. |
| `GET /v1/channels/{key}/stats?view=overview&days=30&end=0&tz=0` | Daily activity, comparison period, per-platform counts and rankings, and up to eight recent streams. `days=0` selects all time. `tz` is the browser’s `getTimezoneOffset()` in minutes. Omit `view` for the detailed report including monetary totals, heatmap, commands and viewer samples. |
| `GET` / `POST /v1/channels/{key}/chat-alerts` | Each alert definition has a `platform`. Keep all saved rules when editing a single chat. The bot posts only in the chat that generated the event. |
| `GET /v1/channels/{key}/state` | The alert queue: `paused`, `muted`, `playing`, `queued`, `overlaysConnected`. |
| `POST /v1/channels/{key}/alerts/{pause,resume,mute,unmute,skip}` | Control the alert queue. Returns the new state. For `skip` and `skip-redeem`, send `{ expectedSeq }` with the current playback ID from `playing` or `redeemPlaying`, never the event sequence. A stale ID returns 409 without advancing the queue. An invalid ID returns 400. Empty requests from older clients still skip the current item. |
| `POST /v1/channels/{key}/alerts/replay/{seq}` | Play an old event's alert next. |
| `POST /v1/channels/{key}/alerts/reload` | Every overlay of the channel loads its page again (as OBS's Refresh would). Returns the state. |
| `POST /v1/channels/{key}/test-event` | `{"kind": "follow", "name": "Maple", "amount": 5, "message": "..."}`. The reply says whether it went into the alert queue (`alert`). |
| `GET` / `POST /v1/channels/{key}/alert-settings` | Per kind alert settings. |
| `GET` / `POST /v1/channels/{key}/widget-settings` | The goal. |
| `GET /v1/channels/{key}/commands` | The public command list for the selected channel, resolved by key. A disabled bot returns 404. |
| `POST /v1/channels/{key}/songs/changes`, `.../songs/enabled` | Editors and owners can change a subset of the request rules. The second route takes only `{"enabled":true}` or `{"enabled":false}`. Both preserve unrelated settings and return the full song view. |
| `GET` / `POST /v1/channels/{key}/bot` | Bot settings and commands. Each linked chat has its own `timerPlatforms` entry with `platform`, `canSend` and `timers`. Each timer reports `nextAt` or a `waiting` reason, including `chat` with `linesNeeded` and `quiet` after five minutes of silence. A positive minimum counts viewer messages in that chat since its last post. Zero means time only. |
| `POST /v1/channels/{key}/bot/try` | `{"message": "!lurk", "level": "everyone"}`. What the bot would answer, without sending. |
| `POST /v1/channels/{key}/bot/timers/{id}/send?platform=kick` | Post now and restart the wait in the selected chat only. Use `kick`, `youtube` or `twitch` (the default for older clients). Returns 404 for an unknown timer, 409 when disabled or unavailable, and 502 if the platform declines the post. |
| `POST /v1/channels/{key}/bot/counters/{name}/set` | `{"value": 10}`. Sets a counter. |
| `GET` / `POST /v1/channels/{key}/bot/quotes` | Every quote, or `{"text", "by", "game"}` to add one. `id` and `at` put a removed quote back under its old number. |
| `POST /v1/channels/{key}/bot/quotes/{id}` and `.../{id}/delete` | Edit or remove a quote. |
| `GET` / `POST /v1/channels/{key}/moderation` | Moderation rules: `preset`, `rules`, `exempt`, `steps`, `words`, `allowedLinks`, `notice`. The answer adds `permission` (`ok`, `missing` or `expired`) and what each preset sets. |
| `POST /v1/channels/{key}/moderation/try` | `{"message": "...", "level": "everyone", "settings": {...}}`. Which rule the message breaks, if any, without acting. `settings` is optional, to try unsaved rules. |
| `GET /v1/channels/{key}/moderation/log?before=&limit=50` | What Moomu did, newest first. |
| `POST /v1/channels/{key}/moderation/log/{id}/undo` | Lifts a timeout that is still running. 409 for a removed message, which Twitch cannot bring back. |
| `GET` / `POST /v1/channels/{key}/loyalty` | Loyalty points: `enabled`, `name`, `watch`, `active`, `follow`, `sub`, `gift`, `cheer`, `give`. The answer adds `permission` for the chat list, `live`, `botOn`, `viewers` and `everyMinutes`. |
| `GET /v1/channels/{key}/loyalty/viewers?q=&limit=50&offset=0` | Viewers with points, most first: `id`, `login`, `name`, `balance`, `earned`, and `total`. |
| `POST /v1/channels/{key}/loyalty/viewers/{id}/adjust` | `{"delta": 100, "reason": "Won the raffle"}`. A minus delta takes points away, never below zero. |
| `GET /v1/channels/{key}/loyalty/viewers/{id}/ledger` | The viewer's newest 100 changes, with their reasons. |
| `GET` / `POST /v1/channels/{key}/loyalty/store` | The points store: `enabled` and `items` (`id`, `name`, `description`, `cost`, `enabled`, `stock` or null, `cooldown` in minutes, `input`). Ids are the server's. The answer adds `pointsOn`, `pointsName`, `botOn`, `login` and `pending`. |
| `GET /v1/channels/{key}/loyalty/redemptions?status=pending&before=&limit=50` | Redemptions: waiting ones oldest first, or `status=done` for done and refunded, newest first. |
| `POST /v1/channels/{key}/loyalty/redemptions/{id}/done`, `.../reopen`, `.../refund` | Settle a redemption. A refund gives the points back and returns a limited reward to the stock. 409 when it is already in that state. |
| `GET` / `POST /v1/channels/{key}/giveaways` | Returns the current giveaway when present, its latest 500 `entries`, 20 `past` draws, `pointsOn`, `pointsName`, `botOn` and eligible chats in `announcements`. Start with `prize`, `keyword`, `level`, `cost`, `subLuck` the exact `announcements` list shown to the creator and its `audienceRevision`. Returns 409 if another draw is running or a platform, account or broadcast has changed, and 400 for a reserved keyword. |
| `POST /v1/channels/{key}/giveaways/{id}/close`, `.../draw`, `.../end`, `.../cancel` | Run the current giveaway. A draw closes entries and adds a winner; cancel gives entry costs back and is refused once someone has won. Each giveaway has `seedHash` from the start and `seed` once a winner is drawn or it is over. |
| `GET /v1/channels/{key}/discord` | Discord posts: `connected`, the webhook's `name` and `channelUrl` (never its token), `settings` (`live`, `message`, `mention` of `none`, `here`, `everyone`, `role` with `mentionRole` or `custom` with `mentionCustom`, `headline` of `title`, `custom` with `headlineText` or `none`, `ended`, `endedMessage`, `recapMessage`, the card labels `liveFooter`, `watchLabel`, `endedDescription`, `endedFooter`, `recapTitle` and `thanksLabel`, `platforms`, `recap`, `recapMinMinutes`, and for new YouTube videos `videos`, `videoOwnChannel`, `videoMessage` with `{name}`, `{title}` and `{link}`, `videoMention`, `videoMentionRole`, `videoMentionCustom` and `videoFooter`), the last `error` and post, the video channel `videoHook` (`name`, `channelUrl`), `videoRoles`, the linked `youtube` channel's name and `videoError`, `ready` when the Connect Discord button can be shown, the server's `roles` when Moomu's bot is in it, and `addBotUrl` to add the bot when it is not. |
| `POST /v1/channels/{key}/discord/settings`, `.../test` | Save settings or send a test without pings. Tests use selected, connected platforms currently live, falling back to the selected connected accounts when offline. |
| `POST /v1/channels/{key}/discord/videos/test` | Sends the latest verified public upload from the enabled YouTube account to the configured video destination without pings. No message is sent if verification fails or the upload is a broadcast. |
| `POST /v1/channels/{key}/discord/connect`, `.../webhook`, `.../disconnect` | Owner only. `connect` answers `{ url }`, Discord's page to pick a channel, which returns to `/auth/discord/callback`. `webhook` takes `{ url }`, a webhook link copied from Discord. 400 when the link is not one. The same three under `.../discord/videos/` set the separate channel for new YouTube videos. |
| `GET /v1/public/{login}?viewer=` | No sign in. A channel's rewards, its top ten and, with `viewer`, one viewer's points. 404 when the channel has no points. |
| `GET /v1/channels/{key}/scene` | The overlay layout: `draft`, `published` (with `version`) and `versions`. |
| `POST /v1/channels/{key}/scene`, `.../scene/publish`, `.../scene/restore/{version}` | Save the draft, publish it, or bring a version back into the draft. |
| `GET /v1/channels/{key}/platforms` | Kick and YouTube: each with `platform`, `label`, `ready` (this server has the platform's keys), `capabilities`, `enabled` (switched on) and, once linked, `account` (`id`, `login`, `name`, `avatar`, `url`, `linkedAt`, `live`, `followers`, `needsRelink`). Never tokens. |
| `POST /v1/channels/{key}/platforms/{kick,youtube}/refresh`, `.../unlink` | The owner only. Refresh reads the account again and restarts its events; unlink revokes Moomu's access. Both return the list. Linking itself needs the streamer in the browser, on the Platforms page. |
| `POST /v1/channels/{key}/platforms/{twitch,kick,youtube}/on`, `.../off` | The owner only. Off keeps the link, but Moomu ignores the platform's events, posts nothing there, stops reading YouTube chat and lends the apps no token for it (409 `platform_off`). Returns the list; feeds get a `platforms` frame. |
| `POST /v1/channels/{key}/platforms/youtube/info` | The owner only. `{ "title", "category" }` (either): an app changed the YouTube title or category, which YouTube sends no event for, so it shows in the activity feed. 204. |
| `GET /v1/channels/{key}/ws` | The live socket. Send `{"type":"hello","role":"feed","lastSeq":N}` first; see `crates/moomu-core/src/protocol.rs`. |

A feed sends `{"type":"profile"}` when the public identity changes, `{"type":"settings","section":"commands"}` for command changes and `platforms` when a link or its availability changes. Refresh the matching resource. A `songs` frame carries the full current queue and rules. On reconnect refresh the latest state, since these updates are outside event history.

A close with code 4003 and reason `app revoked` ends access for that installation, including any shared sign-in. For `access changed`, recheck membership with `/v1/me` before opening the feed again.

An app cannot approve other apps or list or remove them; those need the streamer in the browser.

## Twitch, Kick and YouTube tokens for the owner's apps

Moomu Chat and Moomu Control talk to Twitch, Kick and YouTube directly, but they never sign in to any of them on their own. Moomu keeps the sign-ins and renews them, and an app asks for a working access token with its API token:

`GET /v1/channels/{key}/platforms/{twitch|kick|youtube}/token`

Only an API token of the channel's owner may ask (others get 403). The reply:

```json
{ "platform": "twitch", "accessToken": "...", "clientId": "...", "userId": "12826", "expiresAt": 1765400000 }
```

Kick's and YouTube's replies also have `login`, `name`, `avatar` and `scopes`. Kick's `scopes` holds `channel:write` once the streamer has allowed title edits (below). `expiresAt` is in Unix seconds, a minute early. Ask again shortly before then, or when Twitch or Kick refuses the token: add `?fresh=1` and Moomu checks its copy, renews it once (one renewal at a time, shared by every app asking) and returns the new one. Renewal tokens never leave Moomu.

A 409 says what the streamer has to do once, in `error`, `message` and `url` (a page to open in the browser):

- `needs_permission`: Twitch has not allowed the apps yet, or stopped. `url` is `/app/reconnect?for=apps`, which asks Twitch for the `apps` permission and comes back. The approval page offers this step separately for an enabled Twitch connection. Append `&channel=` and the encoded key to scope the request.
- `not_linked` / `needs_relink`: Kick or YouTube is not linked on the Platforms page, or stopped accepting Moomu's sign-in. `url` is that page with `?connect=kick` or `?connect=youtube`, which points the streamer at the right row.
- `platform_off`: the streamer switched the platform off on the Platforms page. Leave it alone until a `platforms` frame says it is back.

Moomu's Kick link reads the channel but does not ask to change it. To change the Kick title and category from an app, open `/app/platforms?connect=kick-edits`: the streamer presses Allow title edits there, which links Kick again with `channel:write` (`POST /v1/channels/{key}/platforms/kick/link?edits=1`). Linking again later keeps it.

Network trouble reaching Twitch or Kick is a 5xx; keep the token you have and try again later.

#### YouTube chat for owner apps

`GET /v1/channels/{key}/platforms/youtube/chat?after={cursor}` uses the same owner API token restriction. A missing, disabled or expired link returns 409. The bot and connected copies of Chat share one YouTube reader. Each app keeps its own opaque cursor.

A live response includes `ownerId`, `chatId`, `items`, `activePollItem`, `snapshot`, `cursor` and `retryAfterMs`. Check the linked owner and room before rendering or sending. Start without a cursor. On a snapshot, deduplicate the latest messages by ID. Subsequent responses carry new items and the current poll. History is in memory and resets when the account or room changes.

Only send while `state` is `live`. Other states are `waiting`, `offline`, `disabled`, `unavailable`, `rate` and `daily`. They carry no messages or send target. Honor `retryAfterMs` and keep the last live cursor during temporary pauses. Avoid starting another Google reader during recovery.

## Site stats for operators

A creator signed into the website who owns a channel and has a linked Twitch identity in `MOOMU_OPERATOR_IDS` receives `operator: true` from `GET /v1/me`. This enables **Manage → Site stats** at `/app/site-stats`. The selected channel has no effect on this permission.

`GET /v1/operator/stats` checks the browser session again. It returns only `{ "totalAccounts": number }`, with `Cache-Control: no-store`. A missing session or a bearer token gives 401, a viewer session or account without operator access gives 403, and unavailable statistics give 503. The dashboard clears the previous number on refresh.

The total counts distinct current registered account IDs in the directory, including viewers and creators. Linked sign-in methods count once. Deleted accounts and internal service records are excluded. There is no historical signup series.

After building the site and Worker, run `node tools/operator-stats.mjs` with the local fixtures. With Playwright Core and Chromium available, run `node site/tools/site-stats.mjs` for navigation, access changes, refresh and layout.

## Public addresses

For browser sessions, `GET /v1/me` can include a `profile` on each channel with `handle`, `name`, `about`, `revision` and `renameAt` (Unix ms). Share `/@{handle}`, `/tip/@{handle}`, `/c/@{handle}` and `/s/@{handle}`. These resolve through the Moomu directory. A provider login alone cannot establish who owns a URL. Older bare addresses keep their existing resolution order.

To edit a profile, the owner submits `channel` (the stable key), `handle` without the @, `name`, `about` and the current `revision` to `POST /v1/account/profile` from the dashboard. A conflict returns 409. Usernames can change once per 24 hours. Previous names continue to point to the same channel. Deletion removes the profile and leaves a hash of each reserved address so old tip links cannot pay a new owner.

## Stream checks and import review

Channel members can read `GET /v1/channels/{key}/checks` to inspect the last known connections, retry deadlines, bot settings, per-chat timer progress and alert playback state. A connected source is an open overlay connection. Visibility and audio still require checking the scene. This endpoint performs no provider requests or test sends.

`GET /v1/channels/{key}/diagnostics` returns up to 100 recent action results from the last seven days, newest first. `at` uses Unix milliseconds. Repeated identical skips may be grouped. The log excludes viewer message bodies and provider credentials. Expired entries fall out of results automatically and are removed on the next write or channel deletion.

The owner can open `/app/settings?section=import`. Use `POST /v1/channels/{key}/import/other` with `source: "preview"` and `preview` set to `file`, `nightbot` or `fossabot`. Submit only reviewed commands and selected data with `source: "apply"`. Kick and YouTube balances require provider user IDs. Twitch rows use a login lookup. For StreamElements, request a bot preview at `import/streamelements/preview`, then pass its `review` value with the same selections to `import/streamelements`. Review historical imports and settings replacements separately from the bot proposal.

## Linked platforms

A channel keeps the key of the account it was created with. Link other platforms from the dashboard's Platforms page. Their events arrive in the same feed, history and socket. Apps tell them apart by:

- `platform` on every event: `twitch`, `kick`, `youtube` (also `moomu` for tests and `stripe` for tips).
- `actor.id`, which carries the platform for Kick and YouTube (`kick:123456`, `youtube:UCxxxx`), so ids never collide with Twitch ids. Twitch ids stay bare.
- `chat` on Kick and YouTube chat lines, in place of the Twitch payload in `raw`: `messageId`, `color`, `roles` (Twitch's names: `broadcaster`, `moderator`, `vip`, `subscriber`, `verified`), `avatar`, `emotes` (`text` and `url`) and `replyTo`. Draw a line from `message` and `chat.emotes`.
- Kicks arrive as `cheer` with `currency: "kicks"`, YouTube's Jewels gifts with `currency: "jewels"`; Super Chats and Super Stickers as `tip` with their real currency; YouTube memberships and Kick subs as `subscriber`, gifts as `communityGift`.
- `kick.stream.online` / `kick.stream.offline` and `youtube.stream.online` / `youtube.stream.offline` as `other` events, for live status.
- Title and category updates: Twitch's `channel.update`, Kick's `kick.livestream.metadata.updated` and `youtube.channel.update` (noted by Moomu when it or an app changes YouTube) carry `raw.moomuInfo`: `changed` (any of `title`, `category`, `language`, `labels`; empty when Moomu had nothing to compare with), `title`, `category`, `platforms` (every platform the same change reached, Twitch first) and, when platforms name the category differently, `categories` (`platform`, `name`). The same change made on several platforms within three minutes is one event: when another platform's update joins it, Moomu rewrites the stored event and sends feeds an `updated` frame (the whole event, same `seq`) to replace it.

`GET /v1/public/{login}/profile` lists linked accounts under `platforms` (`platform`, `label`, `login`, `name`, `url`, `live`).

The `connections` list from `/checks` includes `id` and `linkedAt` so apps can detect a different account or a replacement link after reconnecting. For a paused connection, `pauseScope` identifies whether the deadline applies to the whole provider (`provider`), YouTube live chat (`chat`) or Kick event delivery (`events`). A chat or event pause leaves unrelated broadcast controls available.

Each entry's `capabilities` and the Platforms page describe the features each platform supports. Kick has chat, replies, follows, subs, Kicks, reward redemptions, moderation and live status, but no raids. YouTube has live chat, replies, memberships, Super Chats, Jewels gifts, moderation and live status while live, but no follows, raids or rewards. Chat and the bot share the same reader. Private and unlisted chats stay in the owner's apps. TikTok can no longer be linked because its API offers apps no LIVE access.

## Song requests

Viewers add songs with `!sr`. Moomu finds the song on Spotify with the
streamer's own Spotify sign in and adds it straight to their Spotify queue
(Spotify Premium), keeping its own row of who asked for what. A YouTube link is
searched on Spotify by its title. Spotify can't take a song back out of its
queue, so removing a request marks it and Moomu skips it when Spotify reaches
it. While requests wait or one plays, the channel reads what Spotify plays every
few seconds and lines the requests up with it. Types are in
`crates/moomu-core/src/songs.rs`.

| Route | Does |
| --- | --- |
| `GET songs` | `SongsView`: `settings`, `now` (what Spotify plays, with `requestId` when it is a request), `requests` (waiting, oldest first), `skipping` (removed ones still in Spotify's queue), `history`, `spotify` (`ready`, `name`, `needsPremium`, `needsReconnect`), `banned` |
| `POST songs/spotify/connect` | Owner only. `{ url }`: the Spotify page to send the streamer to. Spotify returns them to `/auth/spotify/callback` |
| `POST songs/spotify/disconnect` | Owner only. Forget the Spotify sign in |
| `POST songs/settings` | Save `SongSettings` (editors and the owner). `service` must be `spotify` for now; `voteskipVotes` is 1 to 50 |
| `POST songs/add` `{ query }` | Add a link or a search to Spotify's queue, as the streamer |
| `POST songs/skip` `{ id? }` | Skip what Spotify plays. With `id`, only if that request is still the one playing, so two clicks never skip twice |
| `POST songs/{id}/remove`, `POST songs/clear` | Take requests out. They are skipped when they come up; the one playing is skipped at once |
| `POST songs/unban` `{ track }` | Let a banned Spotify track be requested again |

Feed sockets also get `songs` frames (a `SongsView`) whenever the requests or
what Spotify plays change. `GET /v1/public/{login}/songs` is the queue for the
public channel page, without viewer ids or what the streamer plays for
themselves.
