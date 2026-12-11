# Moomu for Stream Deck

The Moomu plugin for Elgato Stream Deck (Stream Deck 7.1 or later, macOS 12+ or Windows 10+).

## Keys

| Key | What it does | Settings |
| --- | --- | --- |
| Shoutout | Shouts out a streamer in chat, the same as `!so` | Who to shout out (a name or a pasted link) |
| Clip | Clips the last moments of the stream | Title, and whether to post the link in chat |
| Run ad | Runs a Twitch ad | Length, 30 seconds to 3 minutes |
| Say | Sends a line to chat as Moomu's bot, on every platform switched on for chat | The message |
| Skip song | Skips the song request playing now | |
| Skip alert | Skips the alert on screen, with its text to speech | |
| Skip redeem | Skips the point redemption playing now | |
| Pause | Pauses alerts so they wait in line; turns light while paused | |
| Mute | Mutes alert sound and text to speech; turns light while muted | |

Moderators can use every key except Run ad and Say, the same as what they can do in chat and on the dashboard. Editors and owners can use them all.

## Sign in

Any key's settings has **Sign in to Moomu**. It opens moomu.live with a code filled in; allowing it there signs in every key on that computer. Moomu may go on to Twitch once to ask for the permission ads need. The plugin keeps the token in Stream Deck's plugin settings on that computer and sends it only to moomu.live. Removing Stream Deck under Settings, Connected apps on moomu.live signs it out everywhere.

The keys call `POST /v1/channels/{key}/deck/{shoutout|clip|ad|chat}`, `songs/skip`, `viewer-media/skip` and `alerts/{skip|skip-redeem|pause|resume|mute|unmute}` with that token. There is no open link: every call needs the signed-in token and the role checks in `crates/moomu-core/src/team.rs`.

## Building

```sh
cd streamdeck
npm ci
npm run check      # types
npm test           # the plain rules in src/logic.ts
npm run pack       # builds and writes dist/live.moomu.streamdeck.streamDeckPlugin
```

Double-click the `.streamDeckPlugin` file to install it. `npm run icons` rewrites the SVG key images from `tools/icons.mjs`.

From the repository root, with `npm run dev:test` running, `npm run test:deck` launches the built plugin against the local Worker, plays the Stream Deck app's part, signs in with a device code and presses each kind of key. CI runs it and keeps the packed plugin as a build artifact.
