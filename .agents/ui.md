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
- The red bar on staging and development builds (`app-build-banner`) is the one
  exception. It counts as part of `--safe-area-inset-top`, so anything fixed to
  the top of the window has to use that variable, not a plain `top`.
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

## Light and dark theme

`<html data-bs-theme="light|dark">` selects the theme. A script in
`src/index.html` sets it before first paint and `ThemeService` keeps it current;
pages without scripts stay dark. Check every visual change in both themes.

- Material tokens and `--app-…` variables change by themselves. `dark` in
  `_app-colors.scss` holds every variable, `light` only the ones that differ.
  `theme-colors.spec.ts` also checks the contrast of common pairs in both.
- `--mat-sys-shadow` and `--mat-sys-scrim` are black in both themes. Use them for
  shadows and behind controls on photos, not to blend content into the page.
  Text on such a backing is `white` or a `--mat-sys-…-fixed` token, never
  `on-surface` or `primary`, which turn dark in light.
- Map markers and floating action buttons keep the dark theme's key colours in
  light as well. `m3-theme.scss` lists their classes; add a new marker there.
- White one-colour brand icons get the class `white-glyph`, which turns them
  black in light. Leave it out on the brand's own colour.
- Images with a version per theme go into the template twice, with
  `dark-theme-only` and `light-theme-only`, and load lazily.
- Publishing a map style in the Google Cloud Console changes every released app
  at once. The satellite view has no dark version: it always uses the light
  style of the map ID, also in dark mode. So never restyle the light slot of
  `environment.mapId`; the light theme has its own map ID. Check roadmap and
  satellite in both themes before publishing. Keep the Country layer of that map
  ID switched on: apps up to 1.3.3 draw the outlines of country pages with it.
- Code that needs a colour value (map features, canvas) reads it with
  `ThemeService.colorAsHex()` inside an effect or computed. A Google map takes
  its style only when it is created, so `google-map-2d` rebuilds the map on a
  theme change.

## Elevation

Cards and expansion panels have no shadow, at rest or on hover; the theme turns
it off. Surface colours set them apart, and hover uses the next surface colour
(inside `@media (hover: hover)`, because touch screens keep `:hover` after a
tap).

- A card for one thing (Spot, event, community, Google place) gets the class
  `app-card`: card background and a 1 px outline.
- A card that groups content, such as a form or a section, is a plain
  `mat-card`.
- Shadows are only for what floats above other content: buttons, bars, chips and
  markers on the map, menus, dialogs, sheets and the bottom navigation.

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
and the screenshot auth fixture for signed-in states. The tests' device is
dark. Add the route to `lightRouteVisualCases` when it shows colours that no
light screenshot has yet.
