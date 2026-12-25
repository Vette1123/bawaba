# Design

A Cairo Deco lobby. The menu is the lacquered door, the page is the stone wall, and brass marks what matters. By day: pale stone and malachite. By night: malachite with brass inlay.

Tokens live in `web/src/index.css`; that file wins if this one disagrees.

## Color

All colors are OKLCH and semantic. Components use token names (`bg-card`, `text-warn`), never raw values.

| Token | Job |
|---|---|
| `door`, `door-*` | The menu, the phone header and the tab bar. Dark in both themes. |
| `background`, `card`, `popover` | The page, raised areas, sheets and menus |
| `primary` | The one main action. Malachite by day, brass by night. |
| `brass`, `brass-soft` | Selected, new, or waiting for a decision |
| `jade` | The second series in a chart |
| `good`, `warn`, `bad` | State only, always next to words or an icon |

Outages are striped as well as red, so they read without color.

## Type

Alexandria, variable, for Latin and Arabic. Body 15 px at weight 380, headings at 520 to 560, tabular figures everywhere. Arabic headings drop the negative tracking and get more line height. Addresses and speeds stay left to right inside Arabic lines (`.ltr`).

## Layout

- Lists are ledgers: rows and thin rules. A box is only for something that needs a decision, and boxes never nest.
- A header closes with `.inlay`, two thin brass lines.
- The device panel is a side sheet on a wide screen and a bottom sheet on a phone. The menu becomes a tab bar.
- Every screen works from 320 px, in both directions. Use logical properties (`ms-`, `text-start`), never left and right.
- Touch targets are at least 44 px. Small controls grow their hit area, not their drawing.

## The gate

48 bars, one per half hour, stepped like a Deco doorway. A taller brass fill is a faster line. It is the only decorative shape in the app, and it is a chart. `web/src/lib/gate.ts` holds the shape, and the film draws from the same file.

## Motion

150 to 250 ms with `--ease-out`, on transform and opacity. Nothing moves for keyboard actions. Reduced motion keeps fades and drops movement.

## Words

Say what happened and what to do next. Buttons name the action. Numbers are measured on this line or left out. Arabic is Egyptian and written on its own, not translated word by word.

## Before a change ships

Look at it with `?demo` and `?demo=worst`, in English and Arabic, light and dark, at 320, 390 and 1280 px.
