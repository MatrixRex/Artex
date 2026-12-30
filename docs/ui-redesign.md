# UI redesign: from a whiteboard to an editor

Review of the whole interface, 2026-10-18. Method: a walk through the installed app at
1440×900 (board, image card selected, vector card open, draw / pen / paint tools, right-click menu, Presets),
plus an inventory of every control in `apps/web/src`.

Goal: the calm, dense, predictable feel of Figma and the Affinity apps. Fewer things on screen at once,
everything in a fixed place, and each tool's options where an editor user expects them.

---

## 1. What's wrong today

### 1.1 The tool strip is a whiteboard's, not an editor's

- **14 tools in one flat column** (`leafer/Controls.tsx:14-27`): Select, Pan, Pen, Pencil, Draw, Highlighter,
  Arrow, Text, Note, Rectangle, Ellipse, Frame, Eraser, Paint. Figma's toolbar has 7 slots, Affinity groups
  related tools behind one button.
- **Three kinds of drawing are mixed together.** Pen and Pencil make real vector paths; Draw, Highlighter,
  Arrow and Eraser make *marks* (notes for the AI); Paint edits pixels. They sit next to each other and look
  the same, so nothing tells you which one makes artwork and which one makes an instruction.
- **The vector pen uses the marker's options.** Picking Pen (on the board *and* inside an open vector card)
  pops up the "Next mark" card: 13 tldraw swatches and S/M/L/XL. The real fill and stroke editor is in the
  Inspector and only works on an existing selection. One tool, two style systems (`vector/session.ts:716-800`
  reads `useTools.style`).
- Frame, Polygon and Star have no key. Shift+B and Shift+E mean different things on the board and in a card.

### 1.2 Tool options float beside the strip

- Draw, Pen and Paint all open a card at `left-14 top-1/2` that sits on top of the board
  (`Controls.tsx:94`, `paint/PaintControls.tsx:52`). For marks that's fine. For Paint it's a 176 px column holding
  8 sub-tools, a native colour input, 4 presets, 4 sliders, 2 pressure toggles and a collapsible brush shape.
  That's a whole panel squeezed into a popover, covering the picture you paint on.
- Meanwhile the Inspector next to it says "Select a card…" and holds nothing.

### 1.3 The prompt bar does three jobs

- Generate settings (count ×5, aspect, quality, model, Seamless, Transparent, Vector, Explore, Agent, Enhance):
  **13 buttons and 3 selects** on an empty board, all visible all the time.
- Card actions (Make solid, Redo, Repaint, Variations, Views, More with 14 items) appear inside the bar when a
  card is selected.
- Starred snippets.
- At 1440×900 it's 4 rows tall and covers the lower third of the selected card (seen on Garden Bench).

### 1.4 Panels

- **The Inspector for an image card is one long scroll** with a 300 px preview, Versions, Vectorize, Edit info,
  rating, prompt, AI note, full prompt, tags, AI check with every issue spelled out, views, paint layers, facts.
  Nothing folds, so the thing you need is always below the fold.
- **Two Layers lists in vector mode.** The left panel keeps listing board cards while the Inspector lists the
  card's paths, and every path is called "Path".
- **No Transform section.** A selected vector path has no X / Y / W / H / rotation fields. Every vector editor
  puts those first.
- The vector Selection section mixes geometry (radius, smoothing), text on path, brush, repeat, align, group
  and opacity in one block.

### 1.5 Chrome and visual weight

- Two bars on top (tabs 36 px + top bar) for little content. "N images today", "?" (a text glyph), Settings and the panel toggles all compete there.
- **Amber is used for everything**: active tool, selection, primary button, active chips, starred presets,
  the "Editing" chip, the Generate button. When everything is highlighted, nothing is.
- **No design tokens.** Raw Tailwind classes per file, 63× `text-[11px]`, 25× `text-[10px]`, control heights
  of 24, 28 and 32 px side by side, z-indexes from 100 to 3000 picked ad hoc. The vector overlay has its own
  `btn()` helper. This is the main reason it feels "soft": nothing lines up on a shared grid.
- Card labels scale with the card. Zoomed in, "Garden Bench · vector" is drawn ~30 px tall across
  the picture. Figma keeps frame names a fixed screen size *above* the frame.
- Small but visible: after leaving the vector card the board strip highlighted Frame instead of Select (worth
  checking).

---

## 2. Principles for the new UI

1. **Modes are explicit.** Board, Vector edit, Paint. Each has its own tools, and the mode is named at the top
   with a Done button. (Today Vector edit half-does this; Paint doesn't.)
2. **Fixed places.** Left = structure (layers, assets). Right = properties of the selection. Top context bar =
   the current tool's quick options. Bottom = the prompt. Nothing floats over the canvas except on-canvas
   handles and one small selection toolbar.
3. **Group by job, reveal on demand.** One button per tool family with a flyout; settings behind a summary
   chip; panel sections fold and remember it.
4. **One way to set a colour, one way to set a number.** A shared colour picker and a scrubbable number field
   everywhere.
5. **Quiet by default.** Neutral greys for chrome, one accent used only for selection and the primary action.

---

## 3. The proposal, area by area

### 3.1 Shell

```
┌ ≡  [Demo-Project ×] [Demo-Project-2]          ⧗ 2 jobs           ⚙ ┐  one 40 px bar
├──────────────────────────────────────────────────────────────────────────────┤
│ context bar: tool options / mode name + Done                              32px│
├────────┬──────────────────────────────────────────────────────┬─────────────┤
│ Layers │                                                      │ Design      │
│ Assets │                     canvas                           │  (props of  │
│  240px │   ▢ toolbar (left, grouped)                          │  selection) │
│        │                                                      │   280px     │
│        │           [ prompt …………………  ⚙ ×4·1:1  Generate ]     │             │
└────────┴──────────────────────────────────────────────────────┴─────────────┘
```

- **Merge TabBar and TopBar** into one 40 px bar: app menu (home, settings, shortcuts, help) at the left, tabs,
  then status on the right: jobs indicator (only a number when busy).
- **A context bar** (Affinity's context toolbar) under it, 32 px, full canvas width. Shows the active tool's
  quick options, or the mode ("Editing Garden Bench · vector — Snap ▾ · Export ▾ · Done").
  It replaces the floating vector toolbar at `top-3` and the floating DrawControls/PaintControls cards.
- Panel widths 240 / 280 px (today 288 / 380), so the canvas gets ~150 px back at 1440.

### 3.2 Toolbar: 14 buttons → 7 slots

Board mode:

| Slot | Default | Flyout (long-press or small corner triangle) | Keys |
|---|---|---|---|
| Move | Select | Hand | V, H |
| Frame | Frame | Card | Shift+F, C |
| **Vector** section: Shape | Rectangle | Ellipse, Line, Arrow, Polygon, Star | R, O, L, Shift+L |
| **Vector** section: Pen | Pen | Pencil | P, Shift+P |
| **Notes** section: Annotate | Marker | Arrow mark | D, A |
| **Notes** section: Text | Text | — | T |
| **Notes** section: Eraser | Eraser | — | E |

- The strip is split into sections with a divider and a small heading: **Vector** (everything that draws into a
  vector card) and **Notes** (every kind of mark: they are notes for the AI, in the note colour). Text is a mark, so it
  sits with the marker. The sticky Note tool is gone: it did what Text does (old notes turn into text marks
  when the board loads).
- The Highlighter is gone (a marker circle says the same), and so is the marks' Line option: Hand and Solid drew
  the same line, and dashes added nothing to a note. Old highlighter strokes load as marker strokes, dashed marks
  as solid ones.
- The Marker and the Arrow mark both follow the pointer, heavily smoothed (the pen trails the pointer on a short
  rope, then the points are averaged, as with Procreate's StreamLine); the arrow ends at the pointer with its head
  along the curve. Holding Shift draws either one as a straight line from where the stroke started.
- Paint has no strip button (it did nothing until an image card was selected): it is **Crop and paint** in the
  selected image card's toolbar, a double-click, or B with the card selected.
- The slot shows the last used tool of its family, like Figma and Affinity.
- **Annotate is visibly different**: its icon and its marks use a distinct "note" colour (e.g. the red they
  default to today), and its context bar says "Marks are instructions for the AI". Vector tools never show the
  mark swatches again.
- Shapes and Pen on the board make a new vector card (or add to the selected one) instead of a loose draft.

Vector edit mode (replaces CARD_TOOLS' 14):

| Slot | Default | Flyout |
|---|---|---|
| Move | Select | Direct select / Lasso points |
| Shape | Rectangle | Ellipse, Polygon, Star, Line, Arrow |
| Pen | Pen | Pencil, Width |
| Construct | Shape builder | Cut, Path eraser |
| Fill | Paint bucket | — |
| Text | Text | — |
| Hand | Hand | — |

Paint mode (new, mirrors vector mode): Brush · Eraser · Clone/Heal (flyout) · Smudge · Fill · Selection
(Lasso / Mask brush flyout) · Hand.

### 3.3 Where tool options go

- **Context bar = the 4–6 options you change every minute.**
  - Marker: colour swatch, size.
  - Pen / shapes: Fill swatch, Stroke swatch, stroke width, the *same* paint model as the Design panel (last
    used style remembered per tool, like Figma).
  - Brush: brush preset (dropdown with stroke previews), size, hardness, opacity, flow, pressure toggles,
    and a "Brush settings" button.
- **The full brush is a popover from the bar.** "Brush settings" opens it under the button (tip, spacing,
  smoothing, roundness, angle, jitter). Tool settings stay out of the sidebars (see Step 9).
- **Left panel in Paint mode = paint layers** (today they're deep in the Inspector). So layers are always on
  the left in every mode: board cards on the board, the card's paths in Vector edit, paint layers in Paint.

### 3.4 Right panel ("Design", per selection)

Folding sections with a `+` to add, Figma style. Sections remember open/closed.

- **Vector selection:** Transform (X, Y, W, H, rotation, lock ratio, flip) → Shape (radius / sides / points /
  arcs, only what applies) → Layer (opacity, blend) → Fill → Stroke (width, align, caps, joins, dash,
  profile under "⋯") → Effects → Path (booleans, flatten, outline stroke, text on path, repeat). Export is in
  the context bar's card menu.
  Alignment moves to a compact icon row at the top of the panel, as in Figma.
- **Image card:** header (name, approve ✓, cover) → small preview (120 px, click for full view) →
  tabs **Versions | Details | Check**:
  - Versions: the tree and Compare.
  - Details: rating, prompt with Insert, tags, AI note (folded), full prompt (folded).
  - Check (assets only): verdict line + issues folded, fixes, polycount, height.
  - Views and Vectorize leave the panel: they're actions (§3.5).
- **Nothing selected:** project info and runs, as now.

### 3.5 Prompt bar and card actions

- **Prompt bar, default: one line.** `[ref chips][prompt……][Style ▾][⚙ ×4 · 1:1 · Med][Generate ▾]`
  - The ⚙ chip opens one popover with count, aspect, quality, model, and Output: Seamless / Transparent /
    Vector.
  - **Generate is a split button**: Generate / Explore / Agent. Enhance becomes a small wand inside the
    field.
  - Starred snippets show only when the field is focused and empty, or after `/`.
- **Card actions leave the bar** for a small **selection toolbar** floating just above the selection (like
  Figma's on-canvas actions / Affinity's context bar for an object): the 3–4 actions for that kind of card
  (image: Edit · Variations · Repaint · ⋯; asset: Make solid · Check · ⋯; several: Make sheet · Approve · ⋯).
  The ⋯ menu is the same as right-click, so there is one list of actions, not three.
- With a card selected, the prompt bar becomes "Edit Watering Can…" in the same one line.

### 3.6 Canvas details

- Card labels at a fixed screen size above the card (as frame titles are), hidden when the card is tiny.
- Selection: blue, 1 px lines, white square handles (Figma) instead of thick amber with round dots.
- Version stepper `‹ 2/3 ›` on hover/selection only.

### 3.7 Visual system (do this first)

> Superseded by [design-system.md](design-system.md) (Apple HIG tokens, the shared controls and the `check-ui` guard). The notes below are the original plan.

- **Tokens in `index.css` `@theme`**:
  - Surfaces: `bg-canvas`, `bg-panel`, `bg-raised`, `bg-hover`, `border`, `border-strong`.
  - Text: `fg`, `fg-muted`, `fg-faint`.
  - Accent: blue for selection and focus, amber only for AI actions and AI work in progress (see §5).
    Status colours for approved / error.
  - Type: 11 (labels), 12 (body, default), 13 (titles). Drop 10 px.
  - Spacing on a 4 px grid; controls 28 px, icon buttons 28×28, icons 16 px, panel padding 12 px,
    section headers 32 px.
  - Radii: 4 (fields), 6 (buttons), 8 (popovers), 12 (floating bars).
  - Z layers as named tokens: canvas-ui, toolbar, popover, menu, modal, toast.
- **Shared primitives** in `components/ui/`: IconButton, ToolButton (+flyout), Segmented, NumberField
  (drag the label to scrub, arrows, Esc reverts), SliderField, ColorSwatch + ColorPicker (HSV, hex, alpha,
  eyedropper, document colours), Section (fold, `+`), Popover, Menu, Tabs. Replace the vector overlay's
  `btn()`, the native `<input type=color>` and the per-file class strings with them.
- Active tool: a filled neutral background, not an amber block. Blue for selection and focus rings, amber
  for Generate / Edit and AI work in progress, nothing else.
- Replace text glyph icons ("?", "×", "+", B, I) with lucide icons.

---

## 4. Order of work

Each step leaves the app working and is checked on a scratch project.

| # | Step | What changes | Size |
|---|---|---|---|
| 1 ✅ | **Tokens and primitives** | §3.7. Restyle existing UI onto them with no layout change. Most of the "soft" feel goes here. | M |
| 2 ✅ | **Shell** | One top bar, context bar, panel widths, fold state. Vector toolbar and DrawControls move into the context bar. | M |
| 3 ✅ | **Grouped toolbar** | 7 slots with flyouts on the board and in Vector edit; F for Frame; Annotate split from Vector; shortcut collisions fixed. | M |
| 4 ✅ | **Vector style and Design panel** | Pen/shapes use the real fill/stroke model with remembered defaults; Transform section; sections reordered; one Layers list (left) with real names (Rectangle, Path 12, Text "…"). | L |
| 5 ✅ | **Paint mode** | Paint as a mode: own toolbar, context bar, Brush section and colour picker on the right, paint layers on the left. | L |
| 6 ✅ | **Prompt bar and selection toolbar** | One-line bar, ⚙ settings popover, split Generate, on-canvas selection toolbar, one action list. | M |
| 7 ✅ | **Card Inspector** | Small preview, Versions / Details / Check tabs. | S |
| 8 ✅ | **Canvas polish** | Fixed-size labels, thin selection, stepper on hover. | S |

## 5. Decisions (confirmed 2026-10-18)

- **Toolbar position: left, vertical.** It stays where it is. Vector edit and Paint modes swap the contents of
  the same column, and the bottom is kept for the prompt bar.
- **Accent: neutral chrome, amber for AI.**
  - An active tool, tab or toggle is a grey fill (`fill-ghost-selected`), never a colour.
  - Selection outlines, handles, focus rings and the selected row in a list are blue (a Figma-like
    `#4f8cff`, which the vector overlay already uses).
  - Amber means "the AI does this". It is used for the Generate / Edit split button, the busy shimmer and Stop
    on a working card, and the "Editing <card>" target chip. Other primary buttons (Done, Save, Apply) are
    neutral (light fill on dark).
  - Status colours stay as they are: emerald for approved, red for errors and
    destructive actions, and the note colour for Annotate marks.
  - §3.7 and step 1 use this. Leafer's editor stroke (`LeaferCanvas.tsx:138`, now `#fbbf24`) becomes the blue.
- **Board pen: Pen and Shape make a new vector card.**
  - The first click or drag on an empty spot starts a vector card there, sized to what's drawn, and opens it
    in Vector edit mode with the same tool still active. The card gets a default name ("Vector 3"), and its
    first version is saved on Done.
  - A click on a closed vector card opens that card and draws into it.
  - On an image card, Pen/Shape start a new vector card on top of it (they don't draw into the picture: that's
    Paint).
  - Loose board drafts (`vector/session.ts:722-729`) go away. Annotate (Marker, Highlighter, Arrow mark) is the
    only way to draw loose on the board, and it's always a mark.
  - This goes into step 3 (grouped toolbar) and step 4 (vector style).

---

## 6. Progress

### Step 1: tokens and primitives (done 2026-10-18)

- **Tokens** in `apps/web/src/index.css` `@theme`: surfaces `canvas / panel / raised / control / control-hover /
  control-on`, lines `line / line-strong`, text `fg / fg-2 / fg-muted / fg-faint / fg-ghost / ink`, meaning
  `sel / sel-fg / ai / ai-fg / warn / star`, type `text-label` (11 px) and `text-sm` now 13 px, radii
  `field / btn / pop / bar`, and stacking layers `--z-hint … --z-update` used as `z-(--z-ui)`. A base layer adds a
  blue focus ring, blue checkboxes and a thin range slider. Canvas code takes `SEL` / `AI` from `lib/palette.ts`.
- **Codemod**: 717 raw `zinc-*`, `text-[10–13px]` and `z-[…]` classes in 41 files moved onto the tokens
  (10 px text is gone; the old tldraw files and the spike keep their own).
- **Accent rules applied** to every amber use, one by one:
  - Active tools, toggles and chips are grey (`control-on`): board and card tool strips, paint sub-tools,
    vector toolbar, snap toggles, prompt-bar options.
  - Selection is blue: Leafer's editor box, crop, pack and extend boxes, box editor, paint selection,
    selected rows (Layers, versions, the card's layers, style list), the active tab line, focus rings.
  - Amber is left for the AI: Generate / Edit / Run / Make / Detect / AI cleanup (`.btn-ai`), Apply marks
    (`.chip-ai`), the Editing chip, busy text, spinners, progress and the card busy bar.
  - `.btn-primary` is now light-on-dark for non-AI actions (Create project, Save, Reload, crop Done).
  - Warnings use `warn`, ratings and favourites `star`. Style and preset chips are neutral.
  - All-caps section headers are now sentence case.
- **Primitives** in `components/ui/`: `IconButton`, `Segmented`, `Toggle`, `NumberField` (scrub the label,
  arrows with Shift ×10, Esc reverts, one undo step per edit), `SliderField`, `Section` (folds, remembered per id),
  `ColorPicker` (saturation/value square, hue, opacity, hex, eyedropper, recent colours; one undo step per pick).
  In use:
  - Tool strip: `IconButton`.
  - Mark options: `Segmented` for thickness, fill and dash.
  - Paint panel: `IconButton`, `SliderField`, `Toggle`, and `ColorPicker` in place of the native colour input.
  - Vector panels: `NumberField` behind `NumField`, `ColorPicker` in `ColorField` (fills, strokes and stops),
    and `Section` for the docked Selection / Style / Layers.
### Step 2: shell (done 2026-10-18)

- **One top bar** (40 px, `components/TabBar.tsx`). From left to right:
  - Home and the Layers toggle.
  - The project tabs. Double-click the open tab to rename the project; that replaced the name in the old top
    bar.
  - On the right: the jobs progress in compact form (spinner, title, done/total, a thin bar, cancel), Reconnecting,
    Jobs (an icon; today's count is in its tooltip), help, Settings and the Inspector toggle.
  - Home shows the same bar without the project parts. The loading screen shows it too.
- **Context bar** (32 px, `studio/contextBar.tsx`). The canvas puts its content in it through `InContextBar`
  (`BarContent` in `LeaferCanvas.tsx`):
  - **Marker / mark tools, or marks selected:** the tool name, 13 colour dots, thickness, then Fill and Line
    where they apply. This replaces the floating "Next mark" card.
  - **Open vector card:** "Editing <card>", the tool hint (and eraser size), snapping, import, export and Done.
    While a drawing tool is on, the next shape's style goes before Done.
  - **Editing points:** the point tools.
  - **Other tools:** the tool name and a short hint.
  - The floating vector toolbar at the top of the canvas is gone. With the Inspector hidden, only the
    Selection and Style panels still float there.
- **Panel widths:** Layers is 240 px (was 288) and the Inspector 280 px (was 380). The card preview is 220 px
  high (was 300).
- **Folding sections in the Inspector**, remembered per section in this browser through `Section`: Versions
  (Compare in its header), Paint layers (+), Views (×), Vectorize (closed by default), Details, Asset and the
  vector card's Selection / Style / Layers.
### Step 3: grouped toolbar (done 2026-10-18)

- **Slots.** `components/ui/ToolSlot.tsx` is one button per tool family. It shows the family's last used tool (kept
  per slot in this browser as `studio.toolSlot.<board|card>.<slot>`, and also set when a key picks a tool), with a
  corner triangle. A long press (300 ms), the triangle or a right-click opens a flyout with the family's tools and
  their keys; Esc or a click outside closes it (`usePopover`).
  - Board (`TOOLS` in `leafer/Controls.tsx`): Move (Select, Hand) · Frame · Shape (Rectangle, Ellipse, Line, Arrow,
    Polygon, Star) · Vector (Pen, Pencil) · Text (Text, Note) · Annotate (Marker, Highlighter, Arrow mark, Eraser) ·
    Paint.
  - Vector card (`CARD_TOOLS` in `leafer/vector/cardTools.ts`): Move (Select) · Shape (Rectangle, Ellipse, Polygon,
    Star, Line, Arrow) · Pen (Pen, Pencil, Width) · Construct (Shape builder, Cut, Path eraser) · Fill (Paint bucket)
    · Hand. Lasso points stays in the point editor (Q) and the card has no text tool, so there is no Text slot.
  - Both lists are `ToolDef`s (`leafer/tools.ts`: id, icon, name, keys, hint, slot); `slotsOf` groups them and
    `toolForKey` is the one key handler for tool letters (with or without Shift). The Shortcuts dialog builds its tool
    rows from the same lists, with the slot in brackets.
- **Keys.**
  - Shift+F picks Frame; F zooms to the selection (nothing selected: everything), as before the redesign. Shift+2 and Shift+1 still zoom to the selection and to everything.
  - Polygon and Star have no key: they are in the Shape flyout.
  - The collisions are gone by giving the card tools other keys: Shift+E is always
    the prompt (on and off a card). In a card the paint bucket is K (Illustrator's Live Paint key) and the path
    eraser E (the card's eraser, as E is the board's); Cut X, Shape builder Shift+S and Width Shift+W stay.
  - The mark arrow is its own tool (`markArrow`, A), so Arrow (Shift+L) is always the vector arrow shape.
- **Annotate vs vector.** Annotate's icons are in a new `note` colour (`--color-note`), and the context bar says
  "Marks are notes for the AI" for its tools and for selected marks. The vector tools' bar says "Next shape" (still
  the mark style until step 4) and, on the board, how they make cards.
- **Board Pen / Shape make a vector card** (`vector/session.ts`):
  - On an empty spot or a non-vector card (an image card included), the press starts a new card there, about 320 px
    on screen, named "Vector N" (one past the highest on the board; the right-click "New vector card" uses the same
    name now). It opens in Vector edit with the tool still on, and the press draws into it.
  - The new card is only on this screen until Done: then it is fitted to what was drawn (stroke bounds plus 24 px)
    and saved with that as version 1 (one undo step). With nothing drawn it goes away. It has no unsaved-edit backup.
  - On a closed vector card, the press opens it and draws into it.
  - The loose board pen draft is gone, and Rectangle and Ellipse no longer make marks on the board: the Annotate
    tools (and Text / Note) are the only loose drawing.
### Step 4: vector style and Design panel (done 2026-10-18)

- **The vector tools' own style** (`leafer/vector/nextStyle.ts`): fill, stroke, stroke width, align, ends, joins and
  dash in the card's paint model (a colour string is a solid paint), not the mark style. Each tool family keeps its
  last used style: Pen and Pencil, closed shapes (Rectangle, Ellipse, Polygon, Star), Line and Arrow, and the paint
  bucket (its fill only). They're stored in this browser as `artex.vectorStyle`. The defaults: shapes `#d9d9d9` with
  no stroke, pen and lines a 2 px white stroke.
  - `vectorPath` / `shapePath` (`doc.ts`) take this style, and so does the bucket (`regionTools.ts`). `MARK_TOOLS` is
    now the Annotate tools plus Text and Note.
  - **Context bar** (`VectorStyleBar` in `VectorOverlay.tsx`): with a vector tool on, "Next shape", then Fill and
    Stroke (a box to turn each on or off, and a `ColorPicker` swatch) and a stroke Width `NumberField`. On the board it
    also shows the tool's name and how it makes cards. In an open card with items selected, a change goes to them too,
    one undo step each. With Select on and items selected, the bar shows and changes theirs ("2 selected").
  - A change made in the Design panel's style sections becomes the last used style of that kind of item (plain
    colours only; a gradient stays where it is), as Figma does.
- **Design panel** for a vector selection, in the Inspector (floating at the right of the canvas when the Inspector is
  hidden). The mixed Selection and Style panels are split into these sections:
  - an align and distribute icon row at the top
  - **Transform** (new): X, Y, W, H of the selection's box in the card's units, rotation, a ratio lock (remembered as
    `artex.vector.lockRatio`), flip H and V. Several items resize as one box from its top left corner, turn about its
    middle, and flip across it. One item turns about its rotation origin. Each edit is one undo step: the items and
    what's inside them are recorded (`VectorController.setBox / setRotation / flip`, applied as world matrices with
    `transformWorld`, so turned items scale and flip correctly). Resizing puts the new size into the paths (strokes
    keep their width) and into live shapes' settings; flips are mirrors, so live shapes keep their settings.
  - **Shape**, only what applies: sides, points and ratio, arc start, sweep and hole, corner radius and smoothing.
  - **Layer**: opacity, the fill's blend mode (moved here from the Fill row), Group, Ungroup, Mask, mask type, Unmask.
  - **Fill**, **Stroke** (width, align, ends, join, dash, gap, arrowheads; width profile and brush under a folded
    "More"), **Effects**.
  - **Path**: booleans, Flatten, Ungroup (boolean), Outline stroke, Text on path, Repeat along path, Repeat, Make
    brush, and a selected repeat's or text's settings.
  - **Export**: the card as SVG, PNG at a scale, or PDF (also still in the context bar).
  - Every section folds and is remembered (`vector.<Section>`).
- **One Layers list.** While a vector card is open, the left sidebar's Layers tab lists the card's own layers (the same
  tree: lock, eye, double-click to rename, drag to reorder) under the card's name, through a portal
  (`useVector.layers`, `VectorLayers` in `panels/Layers.tsx`). Done or Esc brings back the board's cards. The Layers
  section is gone from the Inspector. With the sidebar hidden, the list floats at the top left of the canvas.
- **Layer names** (`structure.ts`): new items are named by kind and number when the step that makes them is recorded
  (`History.onStep`): "Rectangle 3", "Ellipse 2", "Path 12", "Star 1", "Group 4", "Boolean 1", "Repeat 1", "Arrow 1".
  Text on a path shows `Text "…"` from its text. Unnamed items in older docs show a worked-out name in the same style
  (`layerNames`: numbered up from the bottom, skipping numbers that named items use). Nothing is written to the doc
  for them, so opening a card changes nothing. Renaming works as before.
- **Fix:** opening and closing a vector card whose size isn't its artboard's saved a new version with nothing changed.
  The change check compared the doc's placement in the card too, and that follows the card's size. It now compares
  only the doc's content (`docState` in `session.ts`).
### Step 5: Paint mode (done 2026-10-18)

- **A mode, like Vector edit** (`usePaint.card`, `PaintController.enter / leave / pick` in `leafer/paint/controller.ts`):
  - Paint (B) with one image card selected paints that card. With nothing selected the bar says "Select an image card and
    press B, or click a card’s picture, to paint it", and a press on a card's picture puts Paint mode on that card and
    paints it (a press on another card's picture moves the mode there, as painting worked before).
  - Done in the context bar or the Inspector, Esc, or any board tool but the hand leaves, back to Select. The layers
    save as they change, as before. A card that goes away (deleted) ends the mode.
  - The prompt bar folds while painting. A double click on the card no longer opens the crop editor while painting.
- **The strip** swaps to Paint mode's slots (`PAINT_TOOLS` in `leafer/paint/paintTools.ts`, the same `ToolSlot`s, last
  used tool kept as `studio.toolSlot.paint.<slot>`): Brush (B) · Eraser (E) · Clone (S) / Healing (J) · Smudge (R) ·
  Fill (G) · Selection: Lasso (L) / Mask brush (Q) · Hand (H). X swaps the colours, [ and ] size the brush. In the mode
  the board's tool letters do nothing (`slotsOf` and `toolForKey` take any tool list now). The Shortcuts dialog's
  "Paint mode" group is built from the same list.
- **Context bar** (`PaintBar` in `leafer/paint/PaintControls.tsx`): "Painting <card>", the tool, then only what applies:
  the preset (a dropdown with a small stroke drawn the way each paints; "Custom" once changed by hand), the brush colour
  and a new second colour (`ColorPicker`s with a swap), Size, Hardness (round tip), Opacity, Flow (Strength for smudge)
  as `NumberField`s, the Size / Opacity pressure toggles, Tolerance for Fill, the tool's hint (clone, healing, lasso,
  mask, hand), Brush settings and Done. The second colour is kept with the brush (`studio.paint.brush`).
- **Inspector** in the mode (`PaintInspector`): the card and Done, a Colour section (brush and second colour) and a
  Brush section (tip, size, hardness, spacing, smoothing, roundness, angle, jitter size / angle / scatter / opacity),
  folding and remembered. "Brush settings" shows the Inspector if it was hidden, unfolds Brush and scrolls to it
  (`openSection` in `components/ui/fields.tsx`, usable for any section). The floating paint card is gone.
- **Left panel = the card's paint layers** (`PaintLayersSide`, `PaintLayersList` in `PaintLayersPanel.tsx`): add,
  select, hide, rename, reorder, delete, blend and opacity, the Selection row (Fill, All, Invert, Clear), and Apply
  paint / AI cleanup / Repaint. With the Layers sidebar hidden the list floats at the top left of the canvas. Outside
  the mode the Inspector has one line, "Paint layers: N · Edit" (or "Paint"), which enters the mode.
### Step 6: prompt bar and selection toolbar (done 2026-10-18)

- **The prompt bar is one line** (`canvas/PromptBar.tsx`, 42 px at 1440×900, was 4 rows): ref, style and Editing chips, the
  field, Style ▾, the ⚙ chip and Generate ▾. The field grows with the text up to 180 px.
  - **⚙ chip** shows a summary (`×4 · 1:1 · Med`, small icons for Seamless / Transparent / Vector, the model when one is
    picked) and opens one popover (`usePopover`): Count, Aspect (greyed for Seamless), Quality (`Segmented`), Model, then
    Output: Seamless, Transparent and Vector (`Toggle`s) and Vector's Icon / Illustration.
  - **Generate is a split button.** The main part runs the current mode; ▾ picks Generate, Explore or Agent, each with
    a line on what it does. The label follows as before (Generate ×N, Explore ×N, Plan, Draw vector ×N).
  - **Enhance** is a wand icon at the right end of the field. Starred snippets show above the field only while it is
    focused and empty; `/` still opens the snippet search. Ctrl+Enter, Ctrl+K, Esc and Shift+E work as before
    (`focusPrompt` in `studio/prompt.ts` is shared by Ctrl+K, Shift+E and the toolbar's Edit).
  - **One card selected:** the same line with the amber Editing chip, "Edit Watering Can…" ("Instructions for extracting
    …" for an asset with no picture yet), and Agent, Quality and Model in the ⚙ popover (`Agent · Med`). The action row
    has left the bar.
- **Selection toolbar** (`leafer/SelectionToolbar.tsx`): a small bar 8 px above the selection's box, centred on it and
  kept inside the canvas; below the box when there is no room above. It is measured after every board render, like the
  card overlays, so it follows panning and zooming. It hides while dragging, resizing or drawing, in Vector edit, in
  Paint mode and with the paint tool, during a crop, when the selection is smaller than 48 × 32 px on screen, and when
  only marks are selected.
  - Image: Edit (focuses the prompt), Variations ▾ (Close / Bold, ×1–8, Make N), Repaint…, ⋯.
  - Asset: Make solid, Check, Views (Extract for an asset with no picture), ⋯.
  - Vector card: Edit vector card, Variations ▾, ⋯.
  - Several: Make sheet ▾ (Same asset family, Make sheet of N), Approve N, Variations ▾, ⋯.
  - Apply marks (N) comes first when the card has marks. It and the popovers' Make buttons are the only amber; the rest
    is neutral.
- **One action list** (`cardActions` in `canvas/CardActions.tsx`). The right-click menu shows it between the clipboard
  and Arrange, and ⋯ opens that same menu under the button (`openMenuAt`), so the two can't differ.
  - One card: Apply marks, Edit…, Make solid / Redo / Check (assets), Repaint…, Variations ›, Make views · Adjust ›
    (Extend / crop…, Remove background, Make seamless, Upscale 2×), Vectorize ›, Re-extract from source, Detect objects,
    Boxes… · Approve, Download › (Image, All versions,
    Contact sheet).
  - Several: Make sheet ›, Extract / Make solid / Check N, Variations ›, Make views · Approve N, Vectorize ›, Download ›.
  - Repaint, Extend / crop and Boxes open their editors through `useCardDialog` / `CardDialogs`, so they work from any of
    these places. Menu rows are shorter, short hints show beside the label and long ones as tooltips, and submenus
    open to the left or move up when they'd leave the board.
  - On the old tldraw canvas the bar gets a ⋯ with the same list.
### Step 7: card Inspector (done 2026-10-18)

- **Header** (`PanelHeader` in `components/ui/PanelHeader.tsx`, 40 px): the kind icon, the name, Set as cover and Approve ✓ as
  small icon buttons. The note, multi-selection, open vector card and Paint mode Inspectors use the same header; their
  contents are as before (the multi-selection hint now points at the selection toolbar and the right-click menu).
- **Preview** is 120 px high (was 220). A click opens the current version full screen (`FullView`: `ImageViewer`, wheel
  zooms, drag pans, double-click fits, Esc closes), or the tile preview while Tile is on. Tile and a full-view button show
  on hover; the seam verdict stays under the tiled preview (its hint says Adjust › Make seamless now).
- **Tabs** (`Tabs` in `components/ui/Tabs.tsx`: `role=tablist`, Left / Right / Home / End move and pick, the on tab a grey
  fill with a blue line). The last tab is kept in this browser (`artex.inspector.tab`). An asset whose AI check found
  issues opens on Check (its tab shows the count in the warning colour); a stored Check falls back to Versions on cards that
  have no Check tab.
  - **Versions:** the version tree with Compare in its header (no longer a folding section), the "Paint layers: N · Edit"
    line, and the views strip (`ViewsStrip` in `ViewsPanel.tsx`: the 4 thumbs with their side, redo / × on hover, a
    spinner while one is made, the stale warning, × for all).
  - **Details:** the Convert callout where it applies, rating, the prompt with Insert, tags, the agent note folded to its
    verdict ("Agent note · Passed on try 2"), the full prompt folded, the op, date and size of this version, then the card
    facts (assets detected, 3D status).
  - **Check** (asset cards only, `AssetCheck` in `AssetPanel.tsx`): a verdict line ("6 issues to fix", "Buildable", "Checked
    on an older version", "Not checked yet") that unfolds the AI's summary and the issues with their fixes (ticked ones go to
    Make solid), with Check / Re-check beside it; then stage, instances and category, description, polycount and height.
- **Views and Vectorize left the panel.** Make views was already in the selection toolbar and the action list. Vectorize's
  options moved from the Inspector to a small dialog, Vectorize › Options… in the action list (right-click and ⋯):
  colours, detail (`Segmented`), redraw first, kept as before in `artex.vectorize`; its button is amber only with redraw on.
### Step 8: canvas polish (done 2026-10-18)

- **Card labels above the card** (`CardLabel` in `leafer/overlay.tsx`): the name at a fixed 11 px on screen, 2 px above the
  card's top left and truncated to its width, as Figma's frame names. It is `fg-muted` (`fg-faint` with no name) and `fg`
  while the card is selected or hovered. Cards narrower than 72 px on screen get none, and a label whose row another card
  covers (rows packed tighter than the label at this zoom) shows only while its card is selected or hovered. Notes keep
  their own title bar.
  - **Status moved into the row**, on the right: ⚒N AI-check issues (`warn`), `!` for an error (the message as its
    tooltip; the red strip over the picture stays), a box icon for the 3D model (sky ready, red failed, grey on its
    way), ✓ approved (emerald), then the version count. The busy shimmer with Stop still covers the picture, and small cards
    still get the canvas's amber bar.
  - **Measured like the other overlays** (one pass after each board render, in the same loop as the busy and note
    overlays): only cards on screen, at most 200 labels and 60 live overlays. The crowding check compares the cards on
    screen only. Hover comes from Leafer's own `EditorEvent.HOVER` (no pointer listener of ours).
- **The in-card label strip is gone.** A card element is now its picture: image cards fill it, vector cards are a faint
  fill with a 1 px outline round the artwork, corners 8. Stored card heights still include the 30-unit strip (the
  server's layout, every saved board, the old canvas and the server's board preview use it), so nothing on the server
  changed and no board was rewritten: `card.ts` turns a stored height into the element's (`cardH`, minus `STRIP` for all
  but notes) and back when a size is saved (`storedH` in the board patch, `+ STRIP` where a new vector card, a crop or an
  import saves one). The picture area keeps the same place and size in board units, so marks, paint layers, the crop
  editor and an open vector card's artboard land where they did. `LABEL_H` is gone from the Leafer code; hit tests (`clip`
  is now the whole card), Pack, align, frame fitting and the selection toolbar use the picture's box. The strip's 30 units
  stay as space under each card in the server's layouts.
- **Selection** is Figma's: Leafer's editor box is a 1 px `SEL` line with 7 px white square corner handles (radius 1), and
  the hover outline is the same thin blue. The Pack box and the crop box match (1 px blue, 7 px white handles). The
  selection toolbar sits a label row higher, so it clears the selected card's name.
- **Version stepper** `‹ 2/3 ›` is in the label row (`VersionStepper` with `active`): just a faint "2/3" until the card is
  selected or hovered, then the arrows. Moving the pointer up from the card to the arrows keeps them (300 ms grace, and the
  row's controls count as hovering their card). The arrows stay in the tab order and show while one has focus. Cards under
  120 px on screen show the count only when active.
- **§1.5 leftover checked:** after leaving a vector card the strip no longer shows Frame. A card-only tool (Shape builder)
  falls back to Select; a tool both strips have (Pencil, Star) stays on and is the one highlighted.
### Step 9: one layout for the edit modes (done 2026-10-24)

Image edit and Vector edit used the same slots differently: the right panel held the brush in one and the selection in
the other, Export sat in the bar in one and in the bar and the panel in the other, the layer lists looked unrelated, and
editing points swapped in a bar with a second Done. Both now use `components/EditMode.tsx` (catalogue: Edit mode):

- **Context bar** (`EditBar`): the card menu (its name; Import SVG… in Vector edit, Export… with format and scale), the
  Selection menu (Image: Fill with brush colour, Select all, Invert, Deselect; Vector: Select all, Deselect, Delete),
  then the tool on, its options and its hint, snapping at the right, and Done last (always: close the card). The full
  brush is the Brush settings popover. Vector edit's Fill / Stroke / width show only for a drawing tool (the next
  shape); the selection's style is in the Design panel. Editing points puts the point tools in the options and a
  Points chip in the tool's place (it, or Esc, goes back).
- **Left** (`EditLayers`, `LayerRow`): a Layers header with the count and buttons (Image: new layer, delete the active
  one; Vector: group, delete the selection), then the same rows in both: fold, name (double-click renames), lock and
  eye on hover, drag to reorder (into a group too in Vector edit).
- **Right** (`EditHeader` + sections): the card's name and the mode, then what is selected and what can be done to it.
  Image edit: the active layer's blend mode and opacity, and Paint (Apply paint, Render paint with AI). Vector edit:
  the Design panel without its Export section.
- **Hidden sidebars**: their panels float over the canvas on the same side (`EditFloat` from `OpenOverlay` in
  `LeaferCanvas.tsx`), 240 px at the left clear of the tool strip and 280 px at the right, for both modes.

### Step 10: the Design panel after Figma (done 2026-10-24)

Vector edit's Inspector (`leafer/vector/DesignPanel.tsx`, moved out of `VectorOverlay.tsx`) is rebuilt on
`components/PropGrid.tsx` (catalogue: Design panel). Sections in Figma's order: align row, Position, the live shape's
own (Polygon, Star, Ellipse), a selected repeat's or text on a path's settings, Appearance (opacity, blend, radius and
smoothing, mask type), Fill, Stroke, Effects, Actions. By proximity: fields that belong together share one box split by
hairlines (X | Y, W | H, Points | Ratio, Radius | Smooth, Blur | Spread, Dash | Gap, Ends | Join, a paint's kind |
opacity), a field on its own has its own box, every gap is 4 px and groups are 8 px apart; buttons are bordered, joined
in one strip when they belong together (align, flips, eye and remove, booleans, the Actions list). Fill, Stroke and
Effects have a + in the header; a paint or effect is one row (swatch or fold and name, value, eye, remove) with its
details under it; a fill or stroke can be hidden (the paint's `visible`, which Leafer skips when drawing). The stroke's
sliders open ends and joins, dashes, arrowheads, width profile and brush. Group, ungroup, mask, outline stroke, text
on a path, the repeats, text to outlines, detach and Make brush are rows of the Actions strip; Export lives in the
card menu.

### Step 11: the edit bar by the same rules (done 2026-10-24)

The context bar of an open card (catalogue: Edit bar) follows the Design panel: every control is 24 px, and things that
belong together share one box or strip. The card and Selection menus are one strip (EditBar). Image edit: the preset
as a select box, the two colours and the swap in one box, Size | Hardness and Opacity | Flow (Strength) in boxes,
Pressure as a strip of two toggles, Tolerance in a box, Brush settings a bordered button. Vector edit: the next shape's
Fill | Stroke | Width in one box (a paint's name turns it off and on, struck through while off), the eraser's size in a
box, the point tools, the handle modes and Join | Split as strips, the Radius in a box, and the snapping switches as a
strip. A row of joined buttons is now 24 px like a box (its buttons fill it), in the Design panel too.
