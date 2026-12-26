# Moomu web design and rollout plan

Moomu has three main audiences. A visitor needs to see what the tools do before connecting a channel. A creator needs to spot a missed alert or a pending reward during a live show. A viewer arriving from chat needs to recognize the right channel before spending points or sending a tip.

## Design direction

Use [Radicle’s web explorer](https://github.com/radicle-dev/radicle-gui/tree/4b1b4b043a7089aac1fe08bc88142228fb48b7e9/explorer) as the visual reference for the website. The [marketing pages](https://github.com/radicle-dev/radicle-gui/tree/4b1b4b043a7089aac1fe08bc88142228fb48b7e9/explorer/src/marketing) inform the centered layout, compact header, left navigation and two-tone headline. The [shared UI](https://github.com/radicle-dev/radicle-gui/tree/4b1b4b043a7089aac1fe08bc88142228fb48b7e9/shared/ui/public) informs the palette, typography scale and geometry.

The explorer’s [README](https://github.com/radicle-dev/radicle-gui/blob/4b1b4b043a7089aac1fe08bc88142228fb48b7e9/explorer/README.md#L249) identifies its UI as GPLv3. Moomu declares itself unlicensed in Cargo.toml. This implementation uses Moomu’s own React components, existing beUI primitives, wordmark and licensed fonts. No upstream component files, brand assets or Booton fonts are bundled. A direct code import would need a separate decision on distribution terms and a license check for each asset.

## Implementation

| Area | What changed | What to check |
| --- | --- | --- |
| Shared controls | Light and dark surfaces, fine borders, compact buttons, input and picker sizes, button feedback with reduced motion | Read labels on both themes. Tab through a form and save twice in quick succession. |
| [Home](../docs/site/landing.png) and [mobile home](../docs/site/landing-mobile.png) | Search, section navigation, a two-line introduction and an interactive product tour | Try keyboard search and the mobile menu. Change the tool screenshot, open it, close it and check the import handoff. |
| [Sign-in](../docs/site/signin.png) and viewer pages | A common public header, account forms and clear routes back to the channel | Follow a device link, switch authentication methods and verify the return path. |
| [Dashboard](../docs/site/overview.png) | Persistent toolbar, searchable tools, compact channel identity and activity rows, separate playback and reward controls | Switch channels and roles, replay a sample alert and review queued rewards. |
| [Analytics](../docs/site/analytics.png) | Paired daily bars, a peak readout and exact values for each day | Hide a comparison, switch metrics, tap a column and move through the range with the arrow keys. |
| Public channels and payments | Shared navigation and typography, creator cover controls, themed checkout fields | Verify offline, one live destination, multiple destinations, a failed banner and an intentionally blank cover. Use simulated payments for checkout tests. |
| Marketplace and Seller Studio | Shared header, catalog cards and gallery controls | Open a listing, change the preview, test a failed save and return to the library. |

The homepage uses a [static lime cut-glass render of Moomu’s original mark](public/assets/moomu-glass.webp) centered in the wide panel below the headline, before the sign-up and product links. The panel is 480px tall on desktop and scales to a 3∶2 frame on phones. Show the image on solid black without animation, glow or filters. Keep the tour and installer images as real product captures with sample data. The native Chat and Control apps, OBS output and user-uploaded artwork have independent visual designs.

The [Open Graph card](public/assets/moomu-share.jpg) shows the same picture centered on black. Page titles and descriptions live in the metadata. When replacing the render, update the image versions in Landing.tsx and index.html, run `node site/tools/share-card.mjs` from the repository root with Playwright Chromium installed, then rebuild the site. Check the image at 1200 × 630 and at thumbnail size.

## Reading Analytics

The [weekly view](../docs/site/analytics-week.png) prints counts above the bars when there’s room. A solid green bar shows the current day’s count and the striped bar beside it shows the corresponding day in the preceding period. Each pair starts at zero. Pick either legend label to hide or restore its series. The report omits the comparison for All time and when the previous period was empty.

The [phone view](../docs/site/analytics-phone.png) fits a month across the screen. Longer histories keep a fixed vertical scale while the viewer scrolls or pages to earlier days. Focus the chart and use the arrow keys to inspect one day at a time. Home and End reach the first and last days. The chart includes a data table for screen readers. Each day uses the same time offset as the server and activity calendar. A person who chats on two days still counts just once in the unique chatter total for the period.

## Shared rules

- Theme values live in [styles.css](src/styles.css). The browser follows the device theme until the user picks one. Keep the pre-paint colors in [index.html](index.html) aligned.
- Use Inter for the interface and tabular figures for changing numbers. Reserve JetBrains Mono for code, commands, shortcuts and exact identifiers. Settings → Appearance lets readers choose system sans or opt into JetBrains Mono across the interface. Keep streamers’ own overlay fonts intact. A dashboard heading uses 22/28, a section heading 16/20, ordinary dashboard text 14/20 and metadata 12/16. The landing headline uses 48/52 on desktop and scales down on phones.
- Use 4px corners for controls and 8px for panels. Desktop controls are 36px high by default and 32px in compact groups. Allow 44px touch targets on narrow screens. Let fields wrap below their descriptions when needed.
- Pair editable fields with a strong border. Use `StatefulButton` for actions with progress and `Settings` and `Setting` for grouped preferences. Keep controls reachable at 320px. Check keyboard focus, disabled controls and long translated labels.
- On public channels, show a single watch destination directly. For multiple destinations, put live ones first. Keep an offline platform banner off the live page and honor creator cover choices during and after a stream. Show a song only while it plays.
- Keep the current channel visible while navigating the dashboard. Respect existing permissions, unsaved work and channel-specific settings. Show live status only when a platform reports it. A connected browser source does not confirm that its scene is visible.
- Keep identifiers and units intact. Bits, Kicks and Jewels use separate units. Viewer loyalty balances are specific to the creator. Hide unavailable actions and use sample data only in tests and product captures.

| Purpose | Token | Light | Dark |
| --- | --- | --- | --- |
| Page | `--background` | #f8f9fa | #121212 |
| Panel | `--card` | #ffffff | #1c1c1c |
| Text | `--foreground` | #0b0d12 | #f5f5f5 |
| Secondary text | `--muted-foreground` | #5a5f6b | #a3a3a3 |
| Separator | `--border` | #e9ebef | #323232 |
| Primary action | `--primary` | #bbf714 | #bbf714 |
| Text on primary actions | `--primary-foreground` | #121212 | #121212 |
| Link and focus | `--brand-ink`, `--ring` | #426000 | #bbf714 |

## Release plan

1. **Build and verify locally.** Run `npm run build:site`. With Playwright Core and Chromium available, run `node site/tools/typography.mjs`, `node site/tools/signin.mjs`, `node site/tools/dashboard-flow.mjs`, `node site/tools/analytics.mjs` and `node site/tools/platforms.mjs`. Check both themes, keyboard navigation, reduced motion and narrow layouts down to 320px. The fixtures use simulated accounts.
2. **Check the packaged site.** Run `worker-build --release` from `workers/edge`. The Worker embeds the website and separately serves the JetBrains Mono, Inter and Geist Mono files. Run `MARKET_GALLERY_BROWSER=1 node tools/market-orders.mjs` from the project root for the gallery and order fixtures. Use `node tools/analytics.mjs` for the Worker’s range comparisons.
3. **Review before release.** Compare the linked desktop and [phone](../docs/site/phone.png) screenshots, then check sign-in, the dashboard, a channel page and checkout in the release candidate. Keep all real payment and broadcast controls idle during visual review.
4. **Release through the existing pipeline.** A successful CI push on main triggers production deployment. After release, check that the site, fonts and tour images load, sign-in returns to the requested route and a saved theme survives refresh. Roll back to the preceding Worker version if essential navigation or authentication fails. This UI change requires no data migration.
