# UI guide

Read this before changing how anything looks: colours, cards, panels, menus,
icons or page layout.

## Colours

Use Material 3 system tokens (`var(--mat-sys-primary)` and so on). Hex values
only as fallbacks.

- **Green (`--mat-sys-secondary`) means live:** active check-ins, live events,
  the active nav-rail item, "ongoing" badges. Never use it for decoration, or it
  stops meaning "happening now".
- **Blue (`--mat-sys-primary`) is the highlight:** Spot pins, primary actions
  ("Sign in", "Add Spot"), active selections, links in body text.
- **Red (`--mat-sys-error`) is destructive, past or wrong:** past-event banners,
  validation errors, delete confirmations.
- **Event regions** have their own colours, `--event-region-europe` and so on
  in `src/theming/_app-colors.scss`. Use them only for the place of an event,
  always next to a flag or the region's name. Live, past and cancelled win over
  them.
- Tertiary, surface variants and outline tokens are free for structure.
- **Never put an accent border on one side only** (`border-left`,
  `border-inline-start` and the like) of a card, pill or chip, whatever its
  border radius. Give the whole surface one solid Material 3 tonal or filled
  colour instead, as the events in the calendar do.
- A colour no Material role fits becomes a variable in
  `src/theming/_app-colors.scss`, never a hex value in a component, so a
  second theme can redefine it. Global theme partials use `var(--mat-sys-…)`,
  not `mat.get-theme-color()`. `src/theming/theme-colors.spec.ts` fails when
  Material tokens get fixed colours again.

## Tonal cards

Coloured information and status cards all share one structure: the role's
container and on-container colours, a 1 px outline in the role colour, an 18 px
radius, and a separate 40 px tonal icon tile with a 13 px radius.

## Shared components

- Expandable panels: Angular Material `mat-expansion-panel`. No custom
  disclosure panels and no native `details`/`summary`.
- FABs with several actions: the shared `app-fab-menu`
  (`src/app/components/fab-menu`). No `mat-menu` and no other speed dial. Use
  `direction="down"` and `alignment="start"` for top-left navigation; page
  actions use the default upward menu.

## Floating navigation clearance (Alain Mode)

On viewports under 500 px high, or under 768 px wide and under 700 px high, the
app shows the `#alainMenuButton` FAB in the top-left instead of the usual
navigation. A scrolling page whose content starts at the top reserves the space
itself, with the same media condition and
`padding-block-start: max(80px, calc(72px + var(--safe-area-inset-top, env(safe-area-inset-top, 0px))))`.
Never move or restyle the menu FAB to fix a collision. Add an Alain-mode visual
route that uses `assertAlainClearance` on the page header or first interactive
element (at least an 8 px gap).

## Icons

The app ships subsets of Material Symbols Rounded.

- After you use a new icon name, run `npm run icons:optimize`. It finds every
  icon in `src/`, adds missing ones to `src/assets/fonts/icons_list.txt` and
  rebuilds the fonts. It stops when Google's font has no icon of that name.
  Commit the lists, both fonts, `scripts/icons/built-icons.json` and
  `src/index.html` together.
- `src/icon-subset.spec.ts` fails when an icon in the code is not in the fonts.
  It reads `<mat-icon>` text and names in fields, variables and functions
  called `icon`, `somethingIcon` or `SOMETHING_ICONS`, so use such a name for
  code that chooses an icon. Icon names that only exist in stored data, such as
  event markers, must be added to the list by hand.
- Outlined icons use a second subset. Add the base name to
  `src/assets/fonts/icons_outline_list.txt`. If the name is not a real Google
  glyph (for example `mobile_border`), add an alias in
  `scripts/optimize_icons.py`. Select the font in the template or CSS with
  `material-symbols-rounded-outline` or
  `font-family: "Material Symbols Rounded Outlined"`; adding the name alone does
  not switch a `<mat-icon>`. Run `npm run icons:optimize` afterwards.

## Visual tests

A new user-facing route or first-level page gets route-level coverage in
`e2e/visual/routes.visual.spec.ts`, with stable fixture data for dynamic pages
and the screenshot auth fixture for signed-in states.
