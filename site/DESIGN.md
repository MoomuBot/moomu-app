# Moomu web design

Moomu helps creators run a show while paying attention to their audience. A viewer following a link from chat should land in the creator’s world. A streamer during a live show should be able to act quickly. Those are different design jobs.

## Public site

The home page has one statement, the existing wordmark, a cobalt-glass interpretation of the antenna mascot and a sky primary action. Use large type, generous space and a clear reading order. The next section shows Chat and Control at actual desktop proportions. Use real release captures. Keep the app switch and enlargement functional. Put prerequisites, destinations and migration limits near their actions.

The references informed four decisions.

- [Linear](https://linear.app/) gives product imagery room to tell the story. Use short headings and real interface detail.
- [Vercel](https://vercel.com/) gives type, alignment and negative space much of the work. Use one clear starting action.
- [Framer](https://www.framer.com/) uses creative work as evidence. Show the output a creator can actually use.
- [Raycast](https://www.raycast.com/) makes a desktop product tangible. Use real windows and show what a shortcut or action does.

## Channel pages

The name, bio, destination and support action belong together. Keep the creator visible across rewards, songs, games, leaderboards, commands and chat stats. The channel uses a dark canvas with warm highlights. The illustrated mountain cover is shared fallback art. The existing API's banner can contain offline messaging. Show it only while offline and fall back when the image fails. Owners can override it in Settings → Channel cover. A custom upload stays in place while live and offline.

Show a direct watch link for one destination. If there are several, list live destinations first and alphabetize within each group. Only show a song during playback. A reward shortcut copies the actual command and explains any message it requires. The store handles detailed limits and balance lookup. Hide unavailable features and never fill an empty channel with sample data.

## Shared controls

Use the Sky on Neutral tokens in `site/src/styles.css`. The page uses `--background`, grouped settings use `--card`, and editable fields sit on `--background` with a `--border-strong` edge. Use `--brand-ink` for links and `--primary` with `--primary-foreground` for filled actions. Keep platform colors on platform identifiers.

- Use the default button, input and picker sizes together. `--control-height` is 40px, and `--control-compact` is 36px. Both become 44px on touch or narrow screens. Keep 8px between adjacent actions and between an icon and its label.
- Pair 8px control corners with 12px panels. The panel owns its outer inset through `--panel-inset`, 20px on desktop and 16px on phones. Keep both insets on single-row groups.
- Use `StatefulButton` for actions with a progress state. Keep the visible and measured copies of rich labels aligned. Verify the toolbar with its longest label, an icon-only action, disabled controls and an open menu.
- Use `Settings` and `Setting` for grouped preferences. Let a control wrap below its description when space runs out. Keep all controls and text reachable at 320px.

## Dashboard

Use Inter for the interface and Geist Mono for commands, values that benefit from alignment, and keyboard shortcuts. Keep light and dark backgrounds neutral. Blue marks selected navigation and primary actions. Group related controls with space, headings and subtle changes in tone. Keep visible focus styles. Reserve borders for meaningful boundaries such as text inputs and dense rows.

Home is for recent events, channels in use, setup shortcuts and faults a person can resolve. Activity owns history and replay. Analytics owns comparisons. The editor distinguishes local preview, testing in OBS and making a design active. The command palette follows the navigation vocabulary and includes deep links. On phones use a dismissible drawer and keep account and channel context visible.

## Before adding anything

1. Who needs it, when, and what will they do differently?
2. What data proves the statement? Show a queued event as queued. A browser source connection cannot confirm the scene is visible.
3. Can they act? Keep setup and recovery next to the feature, scoped to the selected channel and the person’s role. A healthy subscription needs no status grid.
4. Is the unit valid? Never sum Bits, Kicks and Jewels into one currency or rank. Compare like periods only. Avoid empty charts and fabricated adoption claims.
5. Test Kick, Twitch and YouTube independently, plus multiple linked channels and a mismatched sign-in identity. Preserve real platform constraints and avoid global defaults based on the account that signed in first.

Run `npm run build:site` and `node site/tools/platforms.mjs` with playwright-core and a local Chromium installation to exercise the main paths with fixtures.
