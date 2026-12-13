# Moomu

> **Retired.** Josh retired this design on Dec 12, 2026. The website and dashboard were rebuilt from scratch in `site/` on beUI with the new brand (Plus Jakarta Sans, blue #1129D3, lime #BBF714). Don't use this guide as a style reference for new work.

Quiet greys, one royal blue, and selection you can see from across the room.

This is the written guide for moomu.live (the landing page, public pages and the /app dashboard) and the two desktop apps, Moomu Chat and Moomu Control. The design system page with live light and dark examples is at https://claude.ai/artifact/BtuczGWMMLkVMHjH3neuH4.

## Principles

1. **Grey does the work, blue says "this one".** Surfaces, buttons and rows are neutral greys. Royal blue marks the main action on a page and things that are on. Nothing else is blue.
2. **Selected is ink.** A picked chip, segment or tab is ink on paper (or the 2px ink line under a tab). It never looks like hover and never relies on the accent.
3. **One shape for pressing.** Everything you press has 4px corners. Things that hold content (panels, menus, dialogs) have 8px. Dots and switches are round. Nothing is a pill.
4. **Lines, not shadows.** Panels are a hairline box. The one shadow is for what floats above the page.
5. **Spacing from five steps.** 4, 8, 16, 24 and 32. Panels have 16 inside, sections sit 32 apart, pages have 32 padding.
6. **Say it plainly.** Labels are a verb and a thing. Help text is one short sentence.

## Colour

Both themes follow the system setting. Use tokens, never raw values.

| Token | Light | Dark | Use |
|---|---|---|---|
| `paper` | #ffffff | #141516 | page |
| `raised` | #ffffff | #1c1d1f | panels, menus |
| `sunk` | #f6f7f8 | #0f1011 | wells, the settings sidebar |
| `bar` | #f1f2f3 | #222427 | button and chip fill, hover on rows |
| `bar-hover` | #e7e8ea | #2c2f32 | hover on grey, the current sidebar row |
| `bar-pressed` | #dcdee1 | #373a3e | pressed, switch track off |
| `line` | #e3e5e8 | #2a2d30 | hairlines |
| `edge` | #8a8f96 | #7d838a | field borders (3:1 or more) |
| `ink` | #191a1c | #ececed | text, selected fill |
| `ink-2` | #3c3f44 | #c7cacd | secondary text |
| `muted` | #5f646a | #9b9fa5 | labels, meta (4.5:1 or more) |
| `accent` | #2f56d6 | #3a5fd9 | primary fill, on states, counts |
| `accent-hover` | #2749bf | #4a6de3 | primary hover |
| `accent-text` | #2f56d6 | #7d9bff | blue text and icons |
| `field-focus` | #2f56d6 | #7d9bff | focus rings |
| `accent-soft` | #eaf0ff | #1b2440 | tinted tiles |
| `danger` | #6b1424 | #ff8577 | error text and icons |
| `danger-fill` | #6b1424 | #8f1f33 | destructive buttons, "needs you" counts |

Platform colours (`twitch` #9146ff, `kick` #53fc18, `youtube` #ff0000) mark where something came from, on a platform's own tile and nowhere else.

The older hue names (`ember`, `lilac`, `sun`, `moss`, `blue`) still exist so the older app cards keep working. They now point at greys or the accent. Don't use them in new work.

## Type

Stack Sans Headline for titles, Stack Sans Text for everything else, Stack Sans Notch for big numbers, Geist Mono for addresses and code.

| Style | Size / line | Weight | Use |
|---|---|---|---|
| `page-title` | 36/44 (28/36 on phones) | 500 | the page head |
| `pane-title` | 24/32 | 500 | settings pane, big dialogs |
| `section-title` | 20/28 | 500 | section heads |
| `group-title` | 16/24 | 500 | groups inside settings |
| `body` | 15/22 | 400 | text |
| `row-title` | 15/20 | 500 | panel row titles |
| `key-label` | 15/20 | 500 | buttons, tabs |
| `key-label-sm` | 14/20 | 500 | small buttons, chips, labels |
| `small` | 14/20 | 400 | help text, notices, tables |
| `nav` | 13/20 | 400 | sidebar links |
| `caption` | 12/16 | 400 | table heads, meta, group labels |
| `field` | 16/22 | 400 | what people type |
| `stat` | 32/40 | 600 | numbers on Home |

## Spacing, size and corners

- Spacing: `space-4`, `space-8`, `space-16`, `space-24`, `space-32`. 12 is allowed only inside small keys, fields and nav rows.
- Heights: keys 44, small keys 32, nav and settings rows 32, panel rows at least 56, top bar 64, app title bar 48.
- Widths: dashboard sidebar 256, settings sidebar 232 on the site and 224 in the apps, content 1056, settings form 560, notifications 360.
- Corners: `radius-sm` 4 on everything you press and every field. `radius-md` 8 on panels, menus, dialogs and the settings window. `radius-full` on dots, avatars and switches.

## Elevation

Flat by default. Panels are a 1px `line` border on `raised`. Only floating things (menus, notifications, dialogs, the settings window) take `shadow-pop`, and in light theme they keep a hairline too.

## Components

- **Button**: primary blue, plain grey, ghost, danger; 44 or 32 tall; 4px corners.
- **Selection**: chips and segments; picked is an ink fill.
- **Tabs**: text with a 2px ink line under the open one; counts mean "new".
- **Sidebar** and **SettingsWindow**: current row is the stronger grey with medium ink.
- **Group** (panels and sections), **LinkCard**, **Table**.
- **Field** and **Switch**.
- **Notice**, **Status**, **ListStates**.
- **Dropdown** (menus and notifications), **Modal**.
- **PageHeader**, **Layout**, and **AppShell** for the desktop apps.

## Page patterns

**Dashboard page.** Sidebar, top bar, then a page head (title, one line, at most two buttons), then sections. Each section is a title and line with small buttons on the right, a panel, and an optional footnote. A page with more than one job uses tabs under the head (Tips: Tip page, History, Payouts, Settings).

**Lists with filters.** Chips above the list, counts inside the chips, the list in a panel. On Activity, every picked filter is ink, so you can see at once what you are looking at.

**Settings.** One window, sections on the left, one form on the right. Changes save as they happen.

**Public pages.** Header and body share one edge 1056 wide. The landing page keeps its own larger type and art.

**Desktop apps.** A 48 tall title bar with the app name, the channel pill, the bell and settings. Accounts are 56 tall rows. The bell opens a 360 wide panel where items that need you come first with a red "Needs you".

## Words

- Buttons: "Open tip page", "New reward", "Copy link", "Sign in". Not "Submit", "OK" or "Click here".
- Accounts: "Signed in as NAME", "Kept signed in by Moomu", "Not linked".
- Empty lists say what fills them: "Share your tip page and tips show up here."
- Errors say what to do next.

## Accessibility

- Text 4.5:1 or more in both themes (muted on white is 5.97:1, on dark paper 6.87:1). Field borders and focus rings 3:1 or more.
- Every control has a visible focus ring in `field-focus`.
- Small buttons are 32 tall but keep a 44px hit area.
- Selected states use `aria-pressed`, `aria-selected` or `aria-current`, and never colour alone.
- Motion is limited to colour fades and the switch knob, and stops under reduced motion.

## In the code

`web/src/system.css` loads last and holds the shared rules; tokens are CSS custom properties in `web/src/app.css` (light) and its dark block.

| Thing | Markup |
|---|---|
| Button | `<button class="btn primary">`, `.btn`, `.btn.ghost`, `.btn.danger`, `.btn.sm`, `.btn.icon` |
| Tabs | the `Tabs` component in `web/src/ui.tsx` |
| Chips and segments | `aria-pressed="true"` on the picked one |
| Panel | `.grp` with `.gr` rows; sections use `.sect` and `.sect-head` |
| Page head | `PageHead` in `web/src/pages.tsx`: title, one line, up to two buttons |
| Notice | `.notice`, with an optional small button |
| Settings | `web/src/settings.tsx`: grouped sidebar with search, one form pane |

Before adding a new pattern, check whether one of these already does the job. New colours go in the tokens first, in both themes, at 4.5:1 for text.

## Where the site and apps still differ

The apps show picked chips and segments as a stronger grey with medium-weight ink; the site uses an ink fill. The site's version is the reference here because it reads more clearly. Everything else (keys, corners, the primary blue, the settings sidebar, panels) matches.
