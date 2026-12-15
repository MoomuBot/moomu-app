# Historical beUI component map

This inventory predates the current rebuild. See [the design guide](DESIGN.md) for current direction.

beUI piece names are files in github.com/starc007/ui-components
(components/motion, components/charts, components/agents). "Custom" means beUI
has nothing for it; those are built from beUI tokens, Card and Button so they
match.

## Everywhere

| Element | beUI piece |
| --- | --- |
| Page backdrop (brand field) | shader-background (mesh-gradient, brand colours) |
| All buttons and button links | button (Button, ButtonLink) |
| Buttons that confirm by holding (delete channel, end giveaway) | hold-action-button |
| Destructive single actions (remove a command, unlink) | delete-button |
| Copy a link or key (overlay URL, tip link, bot token) | copy-button |
| Save / Saved feedback | action-swap |
| Toasts (saved, errors, live events) | animated-toast-stack |
| Notification inbox in the top bar | notification-bell + notification-stack |
| Tooltips | tooltip |
| Loading | loader, plus text-shimmer for skeleton text |
| Empty pages and 404 | not-found variant, rewritten copy |
| Light / dark switch | theme-toggle |
| Confirm dialogs, editors that open over the page | morphing-modal (desktop), bottom-sheet (phone) |
| Side panels (alert settings, viewer details) | drawer |
| Search everything, jump to a page | command-palette |
| Menus on rows (edit, duplicate, delete) | dropdown-menu, overflow-actions |
| Right-click on a list row | context-menu |
| Small pickers that float (emote, colour) | popover |
| Page progress on long pages | scroll-progress |
| Breadcrumbs inside nested settings | breadcrumb |
| Pagination on long tables | pagination |

## Forms

| Element | beUI piece |
| --- | --- |
| Text fields, textareas | input |
| Passwords | password-reveal |
| Email codes, two-factor codes | otp-input |
| On/off settings | switch |
| Multiple choice settings | checkbox, radio |
| Dropdowns (category, voice, platform) | select |
| Typeahead (game category, viewer lookup) | combobox |
| Pick several (platforms, roles) | multi-select |
| Numbers with a range (volume, cooldown, cost) | range-slider |
| Colour of an alert or overlay | color-picker |
| Date ranges (stats, ledger, tips) | date-range-picker |
| File upload (alert sounds, media clips, images) | file-upload |
| Drag to reorder (timers, redeems, alert order) | sortable-list |
| Steps for setup (connect Stripe, add bot) | adaptive-stepper |

## Public site

| Element | beUI piece |
| --- | --- |
| Landing hero | shader-background + text-reveal |
| Feature strip | marquee |
| What moomu does | bouncy-accordion |
| App downloads (Chat, Control) | tabs + ButtonLink |
| Sign in | button, input, password-reveal, otp-input |
| Tip page amount and message | input, range-slider-bubble, button |
| Tip sent | confetti (one burst) |
| Channel page tabs (leaderboard, commands, songs, games) | morphing-tabs |
| Leaderboard | table + number-ticker |
| Store items | card |
| Chat stats | charts: bar-chart, heat-calendar, donut-chart |
| Channel games | [beUI Casino](https://beui.dev/casino) motion utilities and game sounds for Crash, Mines, Plinko and Slide. Moomu supplies the boards, controls, points and server settlement. |
| Device code page (Stream Deck sign-in) | otp-input + button |
| Privacy, terms | plain prose on beUI tokens |

## Dashboard

| Element | beUI piece |
| --- | --- |
| Frame: side navigation | animated-sidebar (desktop), bottom-sheet menu (phone) |
| Top bar channel switcher | select-morph |
| Overview stat tiles | card + number-ticker |
| Overview trends | charts: line-chart, sparkline, bar-chart |
| Stream health | charts: status-bar |
| Activity feed | timeline + animated-badge for platform and event type |
| Alerts and overlays list | card (selected state) |
| Alert editor panels (Events, Design, Code, Source) | expandable-tabs; code view from agents/code-block |
| Platforms (link, switch on/off, refresh) | card + switch + status-icon |
| Tips list and held tips | table |
| Song request queue | sortable-list + swipeable-list on phone |
| Viewer media queue | sortable-list |
| Commands, timers, counters, quotes | tabs + table-editable |
| Announcements | input + switch |
| Moderation filters | switch + range-slider; log in table-async |
| Points: viewers and ledger | table-async |
| Point redeems | sortable-list + card |
| Giveaways: entries and draw | table + slide-action-button to draw |
| Discord | card + switch |
| Settings: sign-in and security | password-reveal, otp-input, qr-code (two-factor setup), copy-button |
| Settings: team | avatar-group + table |
| Connected apps | card + delete-button |
| AI chatbot section | agents/message-bubble for the preview |
