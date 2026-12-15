# Moomu

[Moomu](https://moomu.live) brings streaming tools for Twitch, Kick and YouTube together. The dashboard runs at `/app`. The Cloudflare Worker is `moomu-edge`. Use the public domain for integrations.

Try the optional [setup guide](https://moomu.live/app/setup) to connect a channel, preview a command privately and add an alert source in OBS or Meld Studio. Check [stream setup and delivery history](https://moomu.live/app/checks) before going live. Choose a public address in [Public profile](https://moomu.live/app/settings?section=profile).

Desktop apps include [Moomu Control](https://github.com/MoomuBot/moomu-control) and [Moomu Chat](https://github.com/MoomuBot/moomu-chat).

This repository is in **Phase 1**. Streamers sign in with Twitch, and Moomu picks up their follows, subs, cheers, raids and chat, plays alerts on an overlay for OBS, and shows everything on its website: a landing page at `/` and a dashboard at `/app`. Read [docs/phase-1.md](docs/phase-1.md), [docs/site.md](docs/site.md) and, for Moomu Control, [docs/api.md](docs/api.md) for what is built and what comes next, and [docs/phase-0-findings.md](docs/phase-0-findings.md) for the tests behind the architecture.

## Layout

| Path | What it is |
| --- | --- |
| `crates/moomu-core` | Plain Rust with no Cloudflare code: the normalized event model, Twitch EventSub verification and parsing, the realtime protocol, and sign in helpers (scopes, cookies, token encryption). Moomu Control can depend on it too. |
| `workers/edge` | The Cloudflare Worker (Rust compiled to WebAssembly with workers-rs). Twitch sign in and webhooks, the API, and three kinds of Durable Object: `ChannelDo` per channel, `AccountDo` per account, and one `DirectoryDo`. |
| `workers/edge/overlay` | The alert overlay for OBS, styled like Moomu Control. |
| `site` | The website and dashboard: the landing page, public channel pages and `/app`, in React and TypeScript on [beUI](https://beui.dev) components, built with Vite. It is built into the Worker (`workers/edge/build.rs`), so one deploy carries everything. |
| `widgets` | The built-in overlay widgets (Spotlight alert, chat, redeems), served by the Worker and editable in the dashboard. |
| `tools` | Node scripts that test a running Worker the way Twitch, OBS and the dashboard would, plus a fake Twitch for sign in tests. |

## Run it locally

You need Rust (stable, with the `wasm32-unknown-unknown` target), Node 22 and `worker-build`:

```sh
rustup target add wasm32-unknown-unknown
cargo install worker-build --version 0.9.0 --locked
npm install
cp workers/edge/.dev.vars.example workers/edge/.dev.vars
npm run dev:test       # Worker and dashboard on http://localhost:8787, using a fake Twitch
npm run fake-twitch    # in another terminal, to sign in from a browser
```

Open `http://localhost:8787` and press **Continue with Twitch**. The fake Twitch signs you in as `moomutester` at once. To sign in with real Twitch locally, run `npm run dev` instead and put the app's real secret in `.dev.vars` (the app needs `http://localhost:8787/auth/twitch/callback` as a redirect URL).

`npm run dev` and `dev:test` build the site into the Worker, and rebuild when you save a Rust file. While working on the site, `npm run dev:site` serves it with hot reload and passes API calls to the Worker.

Tests, with the Worker running under `dev:test`:

```sh
cargo test -p moomu-core     # unit tests
npm run test:e2e             # webhooks, alerts, overlay links and sign in (SKIP_SLOW=1 skips the 30 s check)
npm run test:burst           # raid burst against one channel
```

## Deploy

GitHub deploys main to Cloudflare by itself once CI passes on it (`.github/workflows/deploy.yml`). To redeploy without a new commit, run the Deploy workflow from the Actions tab. It needs one repository secret, `CLOUDFLARE_API_TOKEN`, a Cloudflare API token made from the "Edit Cloudflare Workers" template for the account in `workers/edge/wrangler.toml`. `npm run deploy` still deploys from your own machine.

## API

| Route | Does |
| --- | --- |
| `GET /auth/twitch/start` | Sign in with Twitch |
| `GET /auth/twitch/callback` | Where Twitch sends the streamer back |
| `POST /auth/sign-out` | Sign out |
| `GET /v1/me` | Who is signed in and which channels they manage |
| `POST /v1/account/profile` | Change the channel's public name, address and bio as its signed-in owner |
| `GET /v1/channels/{key}/checks` | Read current connection, alert source and chat timer state without polling streaming providers |
| `GET /v1/channels/{key}/diagnostics` | Read the team's recent action history |
| `POST /twitch/eventsub` | Twitch EventSub webhook (the conduit's webhook shard points here) |
| `GET /v1/channels/{key}/ws` | Realtime socket. Protocol in `crates/moomu-core/src/protocol.rs` |
| `GET /v1/channels/{key}/state` | Alert state: paused, muted, playing, queued, overlays connected |
| `GET /v1/channels/{key}/events?after=&limit=` | The event log, oldest first |
| `GET /v1/channels/{key}/history?before=&limit=&filter=` | The event log, newest first. `filter` is `alerts`, `chat` or `all` |
| `GET /v1/channels/{key}/summary?since=` | Counts by kind and bits since a time (Unix ms) |
| `POST /v1/channels/{key}/alerts/{pause,resume,mute,unmute,skip,skip-redeem}` | Control alerts. `skip-redeem` skips the redemption on the redeems overlay |
| `POST /v1/channels/{key}/alerts/replay/{seq}` | Show an old event again, next |
| `POST /v1/channels/{key}/alerts/play-next/{alertId}` | Move a queued alert to the front |
| `POST /v1/channels/{key}/test-event` | Make a fake alert |
| `GET /v1/channels/{key}/overlay` | The overlay link for OBS |
| `POST /v1/channels/{key}/overlay/rotate` | Replace the overlay link. The old one stops working at once |
| `GET /v1/channels/{key}/twitch` | Which Twitch events are on |
| `POST /v1/channels/{key}/twitch/subscribe` | Turn them on again |
| `GET /v1/channels/{key}/platforms` | Linked Kick, Twitch and YouTube accounts, whether each is switched on, and what each can do |
| `POST /v1/channels/{key}/platforms/{kick,youtube}/{link,refresh,unlink}` | Link (from the Platforms page), read again, or unlink an account |
| `POST /v1/channels/{key}/platforms/{twitch,kick,youtube}/{on,off}` | Switch a platform on or off without unlinking it |
| `GET /auth/{kick,youtube}/callback` | Where each platform sends the streamer back after linking |
| `POST /kick/webhook` | Kick's event webhooks, signed by Kick |
| `GET /overlay/{key}?token=` | The overlay page. `&widget=redeems` is the redeems overlay: channel point redemptions and text to speech, in a queue of their own |

`{key}` stays tied to the original channel, for example `kick:12826`, `twitch:12826` or `youtube:UC…`. The public `@username` can change independently.

Channel routes need the channel's signed in owner (the session cookie), or `Authorization: Bearer <MOOMU_ADMIN_TOKEN>` for tests and setup. Changes made with the cookie must come from Moomu's own pages. An overlay link's token opens the socket as an overlay and nothing else: it cannot read the log or chat.
