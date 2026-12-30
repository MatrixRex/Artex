# Design system

Artex follows Apple's Human Interface Guidelines for macOS in dark mode, translated to a web app that also runs on
Windows. The tokens live in `apps/web/src/index.css` (`@theme`). Canvas and SVG code uses the same values from
`apps/web/src/lib/palette.ts`. `scripts/check-ui.mjs` runs before every web build and fails on anything outside the system
(see [Guard](#guard)).

**The catalogue:** `/design.html` (run `pnpm dev`, open http://localhost:5173/design.html; source
[`apps/web/src/design/main.tsx`](../apps/web/src/design/main.tsx)) shows every token, control and composed pattern: panel,
list rows, empty state, context bar, prompt bar, selection toolbar, popover, menu, dialog, toasts and errors, the agent
card. Each entry says when to use it, the classes to copy and where the live one is. **Before building or changing UI,
find the matching pattern there and copy its markup.** When the app's version of a pattern changes, change the catalogue in
the same commit; a new pattern gets an entry there first.

## 1. Principles

- **Clarity.** Text is legible at every size, and controls look like controls. Hierarchy comes from weight, size
  and the text colour levels, not from boxes and borders.
- **Deference.** The chrome is quiet neutral grey, so the pictures on the board carry the colour. Floating chrome uses
  translucent materials over the board.
- **Consistency.** A control looks and behaves the same everywhere. Use the shared classes and components. Never
  restyle one in place (`btn-ghost px-1.5 py-0.5` is the kind of thing this replaces: use `btn-ghost btn-sm`).

## 2. Colour

Use only the token names. Raw Tailwind palette colours (`zinc-*`, `red-*`, `sky-*`, `white`, `black`…) and hex values
in `.tsx` are not allowed.

| Role | Tokens |
|---|---|
| Surfaces, darkest to lightest | `canvas` (board), `panel` (sidebars, bars), `raised` (popovers, fields, cards in panels), `control` (filled controls), `control-hover`, `control-on` (an active tool or toggle) |
| Fills over any surface | `hover`, `press` (plain buttons) |
| Lines | `line` (separators, borders), `line-strong` (a field's or chip's edge that must show) |
| Text | `fg` (titles, values), `fg-2` (body text), `fg-muted` (secondary, idle controls), `fg-faint` (hints, captions), `fg-ghost` (placeholders, disabled glyphs); `ink` on a light or orange fill, `on-accent` on blue or red |
| Accent | `sel`, `sel-hover`, `sel-fg` (blue text on dark). Used for selection, focus, the default button and the highlighted menu item |
| AI | `ai`, `ai-hover`, `ai-fg`. Only for AI actions and AI work in progress |
| Status | `danger`, `danger-hover`, `success`, `warn`; `star` (ratings); `ref` (a reference card); `note` (Annotate) |
| Scrim | `scrim` with an opacity: `bg-scrim/60` behind a dialog or under text on a picture |

An active tool or toggle is a **grey fill** (`control-on`), never a colour. A plain button's hover is `hover`, its press
is `press`. Filled buttons step up a grey level on hover and again on press.

## 3. Type

The face is **Inter** (bundled, variable, optical sizes): the closest freely licensed match for SF Pro, which can't
ship on Windows. Sizes follow the macOS scale:

| Class | Size / line | Use |
|---|---|---|
| `text-caption` | 11 / 14 | Labels over fields, hints, counts, section headers, small buttons |
| `text-callout` | 12 / 16 | Controls (buttons, chips, menus in bars), dense rows and lists |
| `text-body` | 13 / 20 | Text people read (messages, notes, descriptions), fields, menu items |
| `text-title3` | 15 / 20 | Dialog and empty-state titles |
| `text-title2` | 17 / 22 | Page titles (project picker) |
| `text-title1` | 22 / 28 | Rare display text |

Weights: `font-normal` for text, `font-medium` for controls and emphasis, and `font-semibold` for titles and headlines
(a headline is `text-body font-semibold`). Numbers that change use `tabular-nums`. Shortcuts use `.kbd`. Text-role
helpers: `.t-title`, `.t-secondary`, `.t-hint`.

## 4. Spacing and size

- **A 4 px grid.** Padding, margin, gap and offsets use the Tailwind steps `0.5` (2 px, hairline nudges only), `1`
  (4), `2` (8), `3` (12), `4` (16), `5`, `6`, `8`… **`1.5` (6 px) is allowed only as `gap-1.5`** between an icon and
  its label inside a control. `2.5` and `3.5`, and arbitrary `[..px]` spacing, are not allowed.
- **Roles:**
  - Panel inset: 12 (`px-3`); section content `px-3 pb-3`.
  - Popover inset: 12 (`p-3`); menu inset: 4 (`p-1`).
  - Gaps between rows in a stack: 4 for related items, 8 between items, 12–16 between groups.
  - Gaps between controls in a row: 4 when joined, 8 apart.
  - Text inside a filled shape (bubble, callout, toast): `px-3 py-2`.
- **Control heights:** 24 (`h-6`, small: rows, chips, segmented), 28 (`h-7`, regular: buttons, fields, bar
  buttons), 32 (`h-8`, large: tool strip, the bar's Generate). Header rows: section 32 (`h-8`), panel header 40
  (`h-10`).
- **Icons** (lucide, 1.5–2 stroke): 12 (`size-3`) in small and caption controls, 14 (`size-3.5`) in regular
  buttons and chips, 16 (`size-4`) in icon-only and tool buttons (14 in a 24 px one). Kind icons in headers are 16.

## 5. Shape and depth

- **Radii:** `rounded-xs` 3 (swatches, thumbnails in rows), `rounded-inner` 4 (a fill inside a control: a segment, a
  menu item), `rounded-field` 6, `rounded-btn` 6, `rounded-pop` 10 (popovers, menus, cards in panels), `rounded-bar`
  14 (floating bars), `rounded-sheet` 14 (dialogs), `rounded-full` (pills, dots, avatars). A shape inside another
  uses the outer radius minus the inset.
- **Elevation:** `shadow-bar` (floating bars), `shadow-pop` (popovers, menus, tooltips), `shadow-sheet` (dialogs).
  Nothing else casts a shadow.
- **Materials:** `.material-bar`, `.material-pop` (translucent + blur + hairline + shadow) and `.material-sheet`
  (opaque dialog). Use `.popover` and `.menu` / `.menu-item` / `.menu-sep` / `.menu-label` for their content.

## 6. Controls

| Need | Use |
|---|---|
| A text button | `.btn` (secondary), `.btn-primary` (the default action), `.btn-ai`, `.btn-danger`, `.btn-ghost` (rows, bars); add `.btn-sm` or `.btn-lg` for size |
| An icon-only button | `<IconButton>` (`size` tool 32 / md 28 / sm 24), or `.btn-ghost.btn-icon` |
| A toolbar button in a floating bar | `.bar-btn` (+ `.bar-btn-on`) |
| An open card (Image edit, Vector edit) | `components/EditMode.tsx`: `EditBar` (card and Selection menus, tool, options, Done), `EditLayers` + `LayerRow` at the left, `EditHeader` + sections at the right, `EditFloat` when a sidebar is hidden (catalogue: Edit mode) |
| The context bar (the 32 px row for a tool or an open card) | small controls only (24 px: `.btn-ghost.btn-sm`, `.bar-btn.h-6`, `IconButton size="sm"`); Done is `.btn-primary.btn-sm` at the right end |
| A small toggle or tag | `.chip` (+ `.chip-on`, `.chip-ai`) |
| One of a few choices | `<Segmented>` |
| An on/off option | `<Toggle>` |
| A text input | `.field` (in a `.lbl` with its caption) |
| A field in a property panel (Design panel) | `components/PropGrid.tsx`: `<Prop>` (a boxed `NumberField`: label inside, `.field-box`), `<Choice>` (`.select-box`), in a `<Grid>`; its buttons bordered: `<IconButton outline>`, `.btn-outline`, or joined in a `.btn-group` (catalogue: Design panel) |
| A number | `<NumberField>`, everywhere (panels, bars, dialogs): underlined text at rest; drag to scrub; press to type, with a slider when it has a range; ↑ ↓ ±1, Shift ±0.1, Ctrl ±10. No raw `<input type="number">`. `<SliderField>` only where a full slider fits |
| A folding group | `<Section>` |
| Tabs in a panel | `<Tabs>` |
| A panel's header | `<PanelHeader>` |
| A menu or context menu | `.menu` + `.menu-item` (`.menu-item-danger` for Delete) |
| A popover | `.popover` |
| A dialog | `.material-sheet` over `bg-scrim/50` |

**States** are part of the classes. Don't add your own:

- hover: a fill one step up (`hover` for plain buttons, `control-hover` for filled ones). Text goes to `fg`, never
  `white`.
- press: one more step (`press`, `control-on`, or the colour at 80 %).
- on: `control-on` + `fg`.
- focus: the accent halo from `:focus-visible` (fields: `focus:border-sel/70 focus:ring-3 focus:ring-sel/30`).
- disabled: `opacity-40` and no pointer events. No other disabled opacity.

## 7. Motion

Transitions use the defaults (150 ms, `cubic-bezier(0.2, 0, 0, 1)`): write `transition` or `transition-colors`
without a duration or easing. Nothing bounces. Reduced motion turns animation off.

## 8. Canvas

Card drawing, marks and overlays use `lib/palette.ts` (`CANVAS`, `SEL`, `AI`, `FONT`…), not hex values in place.

## Guard

`node scripts/check-ui.mjs` (run by `pnpm --filter @studio/web build` and `lint:ui`) scans `apps/web/src` and fails on:

- the stock text sizes `text-xs|sm|base|lg|xl…` and arbitrary `text-[..]` sizes
- raw palette colours (`bg-zinc-800`, `text-red-400`, `text-white`, `bg-black/60`…)
- the stock radii `rounded`, `rounded-sm|md|lg|xl|2xl|3xl` and arbitrary `rounded-[..]`
- the stock shadows `shadow`, `shadow-sm|md|lg|xl|2xl` and coloured shadows
- off-grid spacing (`*-2.5`, `*-3.5`, `p*/m*-1.5`, arbitrary `[..px]` spacing)
- disabled opacities other than 40
- hex colours in `.tsx` files
- raw `<input type="number">` (use `<NumberField>`)

A line that really needs an exception ends with the comment `// ui-allow: <reason>` (or `{/* ui-allow: … */}` in JSX).
