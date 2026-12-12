# moomu web design

The website and dashboard at moomu.live, rebuilt from scratch on beUI
(github.com/starc007/ui-components). Nothing from the retired design is used.
Stream overlays and alerts are out of scope.

## Signature

The brand field: moomu's blue-to-mist backdrop, drawn live with beUI's
`ShaderBackground` (mesh gradient, brand colours only), with the antenna
creature large and cut off by the field's bottom edge. It appears once per
page at most (landing hero, sign-in panel). Everything else stays quiet so the
field carries the brand.

Noted exception: a moving mesh gradient is normally off-limits. It is used here
because it is the brand's own backdrop (see the official backgrounds) and Josh
asked for beUI backgrounds. It freezes under prefers-reduced-motion.

## Type

Plus Jakarta Sans (variable, 200 to 800), self-hosted from /fonts.

| Role | Size / line | Weight | Notes |
| --- | --- | --- | --- |
| Display | 48 / 72px, 1.02 | 800 | lowercase, -0.035em, echoes the wordmark |
| Heading | 36px, 1.25 | 800 | lowercase sentence, -0.03em |
| Body large | 18px / 32px | 400 | |
| Body | 16px / 28px | 400 | |
| Small | 14px / 24px | 500 | labels, hints |

## Colour tokens (light / dark)

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| background | #EEF2EE mist | #000000 | page |
| foreground | #000000 | #F4F7F4 | text |
| card | #FFFFFF | #101211 | raised surfaces |
| muted | #E2EAE4 | #1B1E1C | quiet fills |
| primary | #000000 on #BBF714 text | #BBF714 on #000000 text | the one primary action per view |
| blue (brand) | #1129D3 | #9DB0FF as brand-ink | brand field, links, focus, selection |
| danger / success / warning | #C4261D / #12804A / #9A5B00 | #FF6B5E / #4FD38C / #F5B740 | status only |

Lime appears only on the primary action and text selection.

## Spacing

4 / 8 / 16 / 24 / 32px. Section padding uses 64 / 128px (multiples of 32) so
long pages have room to breathe.

## Shape and motion

beUI defaults: pill buttons, 24px card radius, no outlines as decoration.
Targets are at least 44px high. One motion moment per page (the field, plus
the headline's word reveal on the landing page). All beUI motion honours
reduced motion.
