# Moving the canvas from tldraw to Leafer

Decided after the spike ([leafer-spike.md](leafer-spike.md)). Leafer becomes the only canvas, and tldraw is removed at the
end of phase 1. The phases are: a performance gate, board parity, then vector tools, then paint tools. Each phase ships
on its own, and the app keeps working between them.

## Status (2026-10-17, branch `leafer-migration`)

Decision: migrate. The speed fixes are in, but not re-measured (by choice).

**Done.**
- **1.1 seam:** `studio/boardView.ts`. Panels, shortcuts, the update check, copy and Apply marks no longer call tldraw.
  `canvas/tldrawView.ts` implements the view for tldraw.
- **Leafer canvas (`apps/web/src/leafer/`)**:
  - **Cards:** one custom element per card (`card.ts`) draws the picture, label, badges, busy and error.
  - **Frames, select/move/resize/delete:** dropping a card on a frame makes it a member, and dragging it out takes it out.
  - **Sync:** `sync.ts` sends the same patches as tldraw, with the same debounce and wait-while-dragging.
  - **Camera** is saved per project; **fly-to** comes from Layers, recipes and versions.
  - **Images** can be dropped or pasted (`studio/dropImages.ts` is shared with tldraw).
  - **React overlay** (`overlay.tsx`): version stepper, Busy with Stop, and formatted note text, for cards ≥ 150 px on screen.
- **Speed fixes** (phase 0 levers 1 and 2):
  - **Picture tiers by on-screen size** (`pictures.ts`): a colour block below 14 device px, then the 64 px mini
    (new server-made `minis/`), then the 512 px thumbnail, then the full image.
  - **Fetching and decoding:** pictures are fetched 6 at a time, newest first, decoded off the main thread
    (`createImageBitmap`), with memory budgets.
  - Lever 3 (caching frames as bitmaps) is not done.
- **The perf meter now drives the real Leafer canvas** (`?canvas=leafer&perf`, Run everything on `/perf.html`).

**Ported (all tested by hand on a copy of a project in the perf library).**
- **Marks** (1.5):
  - **Tools:** pen, highlighter (Shift+D), arrow, text, sticky note, rectangle, ellipse, eraser and hand.
  - **Tool strip and draw controls:** colour, size, fill and dash, applied to the selection and to the next mark.
  - **Drawing layers:** one per image version, swapped when the version changes; marks scale when the card is resized.
  - **Free shapes:** saved on the board.
  - **Dragging marks:** a mark dragged onto a card joins its layer, and dragged off it leaves.
  - **Apply marks:** the text from text marks and notes becomes instructions, loose marks are pinned to the card, and the
    image is flattened at full size (drawn marks only, as with tldraw).
- **Conversion** (1.6, `leafer/convert.ts`):
  - Layers and free shapes saved by tldraw (draw, highlight, line, arrow, text, note, geo) are converted when loaded,
    and written in Leafer format once edited.
  - The server keeps the tldraw copy: the `marks_tldraw` table and `canvas_extra_tldraw`.
- **Undo/redo** (`leafer/history.ts`):
  - **Steps covered:** move, resize, delete and restore of cards (the server unhides them), frames (draw, rename,
    delete), every mark change, typed text, styles, nudges and pastes.
  - **Keys:** Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y.
- **Frames:** the frame tool (drag, or click for 800×600); cards whose centre is inside join the frame.
  Titles are drawn over the board: click selects the frame, double-click renames it.
- **Crop editor:** double-click an asset card (`leafer/CropEditor.tsx`, the same editor as before).
- **Keys:**
  - Tool keys V H D A T N R O E, Esc.
  - Delete, Ctrl+A, arrows (Shift: 10), Ctrl+D (marks are copied, cards branched).
  - Ctrl+C/Ctrl+V for marks; cards still copy as images and paste as a branch.
  - Shift+1 (fit), Shift+2 (selection), Ctrl+= / Ctrl+- and Shift+0 (100 %).
- **Cards:** the 3D model status badge, and the note's copy and Stop buttons.
- **Right-click menu** (`leafer/ContextMenu.tsx`, with the commands shared with the keyboard in `leafer/actions.ts`):
  - **Empty board:** paste, select all, undo, redo, zoom to fit.
  - **A selection:** cut, copy, paste, duplicate, copy as PNG, arrange (front, forward, backward, back), align and
    distribute (2+ / 3+ selected), zoom to selection, delete.
  - **A frame:** also fit the frame to its contents, and remove the frame while keeping its cards.

**Not ported (tldraw extras that weren't part of the studio's flows):**
- Snapping and alignment guides, grouping (Ctrl+G), arrows bound to shapes (an arrow keeps its ends where they were),
  labels inside shapes and arrows, and Alt+drag to duplicate.
- Free shapes are on the board, not inside frames, so moving a frame doesn't carry them.

**1.8 (2026-10-21): tldraw is removed.** Leafer is the only canvas. Deleted: `apps/web/src/canvas/` (tldraw shape, sync,
marks, `tldrawView.ts`), `perf/TldrawPerf.tsx`, the `?canvas=tldraw` switch and its per-window memory, and the `tldraw` and
`@tldraw/tlschema` dependencies. `CardActions.tsx` and `PromptBar.tsx` moved to `studio/`, `SourceCrop` to
`components/CardParts.tsx`. **Kept on purpose:** `leafer/convert.ts` (it now decodes tldraw's packed points itself) and the
server's `marks_tldraw` / `canvas_extra_tldraw` copies. Marks are converted when a layer is first opened, so a project nobody
has opened since the switch may still hold tldraw records, and there is no way to check every project from here. Delete the
converter and the backups once every project in use has been opened on Leafer.

## What moves

tldraw is used in 8 web files (about 1,700 lines) and in 6 places outside the canvas folder. The server never draws with
tldraw, but it **stores tldraw records**: marks layers (`marks` table, `records`) and free shapes (`canvas_extra`). The home-grid
preview (`preview.ts`) and frame layout (`layout.ts`) only use board data, so they don't change.

| Today (tldraw) | File | Leafer replacement |
|---|---|---|
| `Tldraw` component, tool strip, camera save/restore, drop and paste of images | `canvas/Canvas.tsx` | `App` with `tree: { type: 'design' }` and `editor`. The tool strip stays React. Camera = `tree.x/y/scale`. Drop and paste go through DOM events on the view |
| Card shape: image, label, version stepper, busy overlay with Stop, note card, asset crop editor | `canvas/StackShape.tsx` | A custom `StackCard` element (`registerUI`) drawn on canvas, plus a React **overlay layer** for live controls. The crop editor becomes an `InnerEditor` |
| Two-way server sync, per-version mark layers, pasted cards, multi-window stamps | `canvas/sync.ts` | `BoardSync` rewritten on Leafer events. The same patch API and the same debounce and "wait while dragging" rules |
| Marks found by overlap and flattened onto the image | `canvas/marks.ts` | The card's marks group, flattened with Leafer `export` at the image's full resolution |
| Colour, size, dash and fill for marks | `canvas/DrawControls.tsx` | The same React panel, writing Leafer styles |
| `studio.editor` used by panels | `EditPanel`, `Layers`, `copyImage`, `Shortcuts`, `update.ts` | A small `BoardView` interface (below), so panels stop touching the canvas library |
| Undo/redo (Ctrl+Z restores deleted cards, moves, marks) | built into tldraw | **Our own history.** Leafer has none. A command stack over board patches and mark-layer edits |

## Phase 0: performance gate with a real mouse (2–3 days)

The spike couldn't measure performance: the test browser was hidden, so frame timing was meaningless. Before porting
anything, prove Leafer holds up at studio scale **on a real machine, with a mouse or trackpad**, and compare it with
tldraw at the same scale.

**Harness.** Extend `spike.html` with:
- `?stress=N` copies the real project's cards into an N-card grid of mixed sizes, in frames of 40. Each card gets a real
  thumbnail and every 10th card gets 3 marks. `?paint=K` adds K paint layers.
- An on-screen HUD:
  - Frame time p50/p95/max over the last 2 s, using `requestAnimationFrame` deltas.
  - Long tasks over 50 ms, using a `PerformanceObserver`.
  - JS heap, visible card count and images decoded.
  - A **Record** button that runs a scripted sequence while you drive the mouse, then shows a results table to copy.
- **The same N on tldraw**: a test project seeded through the server API on the test server (port 5371). It must not
  touch the real projects.

**Scenarios.** Run each at N = 500, 2,000 and 5,000:

| # | What you do (real mouse) | Measures |
|---|---|---|
| 1 | Open the board | Time to first full render; time until all visible thumbnails are drawn |
| 2 | Pan quickly back and forth for 10 s at board-fit zoom (every card visible) | Frame p50/p95, long tasks |
| 3 | Ctrl+wheel zoom from fit down to one card and back, 5 times | Frame p95; time until full-res images replace thumbnails (LOD) |
| 4 | Drag one selected card across the board for 10 s | Frame p95 while dragging |
| 5 | Marquee-select 300 cards, then drag them | Selection time, drag frame p95 |
| 6 | Draw a 10 s pen mark on a card while zoomed in | Input-to-ink delay, frame p95 |
| 7 | Paint with a 300 px soft brush on a 2048² layer for 10 s | Frame p95, dropped dabs |
| 8 | Leave it idle for 60 s, then pan | Heap growth, GC pauses |

Run on a normal display (DPR 1.5) **in the installed Artex window**, not only in a browser tab.

**Pass bar.** All of these must hold to go ahead with phase 1:
- At 2,000 cards: pan, zoom and drag p95 ≤ 16.7 ms (60 fps), with no long task over 100 ms during interaction.
- At 5,000 cards: p95 ≤ 33 ms (30 fps), and the board is usable.
- First render at 2,000 cards under 1.5 s. Heap under 1 GB at 5,000.
- Leafer is at least as fast as tldraw at the same N in every scenario.

**If it fails:** first try the levers we control before giving up.
- Thumbnail LOD: draw the 256 px webp `thumb` below 50 % zoom.
- Leafer's partial render and `hittable`/`hitChildren` off for parts of cards you can't interact with.
- Cache card bitmaps, using `Leafer({ type: 'draw' })` layers for static frames.
- Fewer elements per card.

If it still fails after those, we stop here, and tldraw stays.

Results are recorded in a table at the end of this file.

**Running it.**
```
pnpm perf:seed     # once: stress-500/2000/5000 in ~/AssetStudioPerf, from demo-project's images (read-only)
pnpm perf          # perf server on 5371 + Vite on 5173, opens an app window on the links page
```
- The links page (`/perf.html`) opens each project in the tldraw app (`/?perf#p=stress-N`) or on Leafer (`/spike.html?perf&p=stress-N`, with `&paint=20` for scenario 7).
- **Same data on both:** both canvases load the same seeded project from the same server.
- **Marks:** in the tldraw app, press **Seed marks** once per project. It puts 3 marks (squiggle, arrow, text) on every 10th card through tldraw's editor, and the app's sync saves them. The Leafer page adds the same 3 marks itself.
- **Card images:** both canvases use the same rule: the 512 px thumbnail until a card is over 600 device px wide.
- **The meter:** `apps/web/src/perf/` holds the same meter for both canvases. It shows:
  - frame p50/p95/max over the last 2 s, long tasks, heap, visible cards and how many are drawn
  - load milestones: board loaded, first render, visible images drawn
- **Recording:**
  - Pick a scenario, press **Record** or **F8**. A 3 s countdown starts, then a timed capture with an on-screen instruction; it stops by itself.
  - Each run also records input-to-frame delay p95 and heap before and after.
  - Results are kept in localStorage, shared by both pages; **Copy table** gives the markdown rows for the table below.
- The perf library is separate from `~/AssetStudio`; the seed script refuses to write there. Delete `~/AssetStudioPerf` when done.

## Phase 1: board parity (about 4–6 weeks)

Goal: the app works the same on Leafer, then tldraw is deleted. Development happens behind `?canvas=leafer` (and a
setting), so either canvas can be used until the switch.

**1.1 Seam first (on tldraw, before any Leafer code).** Add `studio/boardView.ts`:
```ts
interface BoardView {
  select(ids: string[]): void
  focus(ids: string[], opts?: { zoom?: boolean }): void
  isInteracting(): boolean      // replaces editor.isInAny('select.translating', …)
  isEditingText(): boolean      // replaces getEditingShapeId()
  marksOn(stack: string): MarkInfo[]
  flattenMarks(stack: string): Promise<string>
  pagePointAt(clientX: number, clientY: number): { x: number; y: number }
}
```
Move the 6 outside uses to it, with the tldraw implementation behind it. It's a small change that makes everything
after it parallel.

**1.2 Cards.**
- The `StackCard` element draws the image, with the thumbnail below 50 % zoom and the full image above.
- Asset crops of the source image, label, approved/rating badges, error state and the busy dim come from the spike.
- **Note cards:** title and wrapped text drawn in Leafer. When selected or zoomed in, a React `NoteText` overlay takes
  over for formatting, wheel scrolling, copy and text selection.
- **Overlay layer:** one React layer positioned from `worldBoxBounds`, shown only for selected, hovered or busy cards
  that are on screen. It holds the version stepper, Busy with Stop, and the agent's check line.
- **Crop editor:** an `InnerEditor` on asset cards that shows the source around the card, with a draggable box and handles.

**1.3 Frames.**
- Frame tool, rename by double-clicking the title, and a selectable frame title.
- **Frame membership on drop:** reparent into a frame when a card is dropped inside it, keeping its page position.
- `layout.ts` placement is unchanged.

**1.4 Sync.**
- `BoardSync` on Leafer: patch `x/y/w/h/frame` when moves, resizes and reparents end. `reconcile(board)` adds, updates
  and removes elements by id.
- Keep the 400 ms debounce, waiting while you drag, `keepalive` on close, pasted-card branching, and the per-window
  `stamp` so a window ignores its own echoes.

**1.5 Marks and free shapes.**
- **Tools:** pen and highlighter (`Pen`), arrow (`Arrow`), text, sticky note, rectangle, line, eraser.
- **Arrow binding** (arrows that stay attached to cards): our own small binding, re-anchored on move. `leafer-x-connector`
  is too young.
- Marks kept per version (as in the spike), with the scale-on-resize rule from `sync.ts`.
- `flattenMarks` uses `media.export('png', { pixelRatio: imageW / cardW })`.
- `DrawControls` is ported.

**1.6 Data migration.**
- Marks layers and `canvas_extra` gain a `format: 'tldraw' | 'leafer'` field. The server stores either (`board.ts`
  validation is relaxed for Leafer JSON).
- A one-time **converter** runs in the web app on first open: tldraw draw, highlight, arrow, text (rich text → plain),
  geo, note and line become Leafer JSON. The old records are kept in a `marks_tldraw` backup table until phase 1 is signed off.
- Test it on a copy of every real project, compare before/after flattened PNGs, and list anything lost.

**1.7 The rest.**
- **Interaction:** drop and paste images at the pointer, Ctrl+C/V of cards (the copy and branch flow), camera per
  project, fit and fly-to animation, every shortcut in `Shortcuts.tsx`.
- **Undo/redo:** a command stack covering move, resize, delete and restore, frame edits and mark edits. Ctrl+Z after
  Delete must restore cards like it does today.
- **Smaller pieces:** snapping and alignment guides (try `leafer-x-easy-snap`, else our own), marquee select, a context
  menu if wanted, and the Layers panel's fly-to.

**1.8 Switch.**
- Leafer becomes the default, then tldraw and `@tldraw/tlschema` are deleted (done 2026-10-21). The converter and
  `marks_tldraw` stay until every project's marks are known to be in Leafer format. This also ends the tldraw
  production-licence question.

**Exit checklist.** Everything in the README's *The window*, *Making things* and *3D assets* sections works on Leafer:
generate, variations, every edit kind including Apply marks and Repaint area, history and Compare, asset detect,
extract, solid, approve, recipes with Ask-me cards, and agent notes. `pnpm typecheck` passes, and the phase 0
scenarios still pass on the finished board.

## Phase 2: vector (about 6–9 weeks)

**Phase 2 is done (2026-10-18):** steps 1 to 11 are built.

Built on the spike's `vector.ts`. The goal is parity with Figma's vector tools (Design and Draw, as of Oct 2026).

**Decisions (2026-10-17).**
- **Leafer for good.** Vector work starts now, without waiting out the week in 1.8.
- **Paths, not vector networks.** Shapes are SVG-style paths (Leafer `Path`). Figma's vector networks let one point join
  three or more lines; we don't. The region tools (shape builder, paint bucket, cut, eraser) work out the regions where
  paths cross and write ordinary paths back. This keeps SVG export and the AI steps simple. Networks would need our own
  element and editor; revisit only if branching points turn out to matter.
- **Geometry engine: Paper.js**, behind one module (`leafer/vector/geometry.ts`: boolean, regions, outline stroke,
  offset, simplify, nearest point, split). Tools never call Paper.js directly, so an engine can be swapped or added for one
  operation without touching them. Why Paper.js: it's already in the app, plain JS (readable and patchable), and it
  covers node editing, the pen, the pencil (`simplify`), cut (`splitAt`), regions (`divide`) and booleans in one library.
- **Not planned:** several fills on one shape, dynamic (wiggly) strokes.

**Engine test (2026-10-17, `scripts/geometry-bench/`).** 328 cases × 4 booleans (1,312 operations): hard cases (shared
edges and arcs, touching corners, identical and nearly identical shapes, slivers, holes, self-crossing paths, far from
the origin, tiny, cusps, loops) plus 300 random pairs, scored against Clipper on finely sampled curves (0.2% tolerance).
- **Paper.js 0.12.18:** 1,309/1,312 right, ~1 ms per operation, 40 ms for 40×40 overlapping circles. Two bugs, both
  fixed on our side in `geometry.ts`:
  - Even-odd paths that cross themselves come out wrong unless they are first turned into non-zero ones
    (`resolveCrossings().reorient(false, true)`). The count above is with this fix.
  - The 3 misses are one case: two parts of one shape that overlap along a shared straight edge lose a part. Merging the
    parts one at a time first fixes it. The bench now uses the same preparation as `geometry.ts` (and closes open parts,
    as booleans do): 1,316/1,316 with a three-part collinear case added (`PREP=raw` for plain Paper.js: 3 misses). The
    merge costs time on the 40×40 circles: ~90 ms per operation instead of ~40.
- **Skia PathOps (`pathkit-wasm` 1.0.0, 324 KB wasm):** 1,310/1,312, about twice as fast. Its misses (0.3% of the area on
  one random pair) can't be fixed on our side, and the package hasn't been published since Feb 2022.
- **Outline stroke** (decided at step 8): `paperjs-offset` is 1–5% off on curves. PathKit's stroke is exact on simple
  curves, but it fills the inside of a stroke that loops over itself. Neither was used: `geometry.ts` has its own
  stroker on Paper.js (see step 8 below), checked by `scripts/geometry-bench/outline.ts`.
- **Not tested:** linesweeper and Graphite's path-bool (Rust, no toolchain here). The region tools didn't need them
  (see the region test below).

**Steps.** Steps 1 and 2 are built (2026-10-17, `apps/web/src/leafer/vector/`, server `vector.ts`): a version is an
image row (the PNG rendered from the SVG) whose params point at `images/<id>.leafer.json` and `images/<id>.svg`; Purge
removes those with it. Unsaved edits of an open card are kept in localStorage until it saves. Fill and stroke came
with step 6. The two gaps left are closed (2026-10-18, `vector/session.ts`): a new vector card (pen or pencil on the
empty board, the board menu's New vector card) is one undo step of its own (a custom step: undo closes the card if it
is open and takes it off the board as Delete does, hidden on the server; redo puts it back), so Ctrl+Z after drawing
in a new card undoes the paths first and then the card. Ctrl+C / Ctrl+X / Ctrl+V copy, cut and paste items inside
open cards (into the opened group the selection is in, or the doc; pasted into the card they were copied from they move
10 units, a cut comes back in place the first time; a mark or card copied later wins), and Ctrl+D duplicates them just
above themselves, moved 10 units. One undo step each.
Steps 3 and 4 are built (2026-10-17):
- **Shapes** (`vector/shapes.ts`) are Leafer paths with their parameters in `data.shape`, drawn again whenever a
  parameter changes; resizing one with the board's handles puts the new size into the parameters, so corners keep their
  radius. Editing points makes it an ordinary path. A rounded path keeps its sharp source (`data.src`) and a radius per
  point (`data.radii`), and `geometry.roundCorners` draws it; Leafer's own `PathCorner` has one radius for all corners
  and no smoothing, so it isn't used. Smoothing follows Figma's construction (the curve starts `(1 + s)` times further
  out and eases into a shorter arc). Caps are Leafer's `strokeCap`, `startArrow` and `endArrow`; the SVG has the
  arrowheads Leafer draws.
- **Boolean groups** (`vector/booleans.ts`) are Leafer groups holding the operands (drawn at opacity 0 but still hit,
  so they can be picked once the group is opened) and a result path worked out with `geometry.booleanAll`. The result
  is checked after every frame against a cheap key of its inputs, so moves, undo, nudges and deletes all keep it live.
  A new result starts with the bottom shape's fill and stroke and then has its own (step 6). Not yet: Figma's
  per-corner radius fields on a live rectangle (edit its points for that).

**Region test (2026-10-17, `scripts/geometry-bench/regions.ts`, `npx tsx regions.ts`).** 96 cases: shared and
partly shared edges, touching corners, identical shapes, tangent circles, nested holes (concentric circles, a donut
path, nested squares, an island in a ring), self-crossing paths (pentagram, figure eight, a looped cubic), open paths
(a # of lines, a line across a circle, lines with loose ends, a lens of two strokes, a pencil loop), slivers, far from
the origin, tiny, 20 overlapping circles and 60 random sets of blobs, boxes and open curves.
- **Paper.js `divide` is not enough.** Splitting piece by piece (each piece's intersection with the next shape and the
  difference, which is what `divide` does) matches Clipper on 54/56 closed cases, but it closes open paths (so lines
  can't close off an area), splits by fill (a self-crossing path stays one area; the figure eight and the looped
  cubic come out wrong), and `divide` itself returns all its pieces in one compound path, so a piece with a hole
  can't be told apart from two pieces.
- **The fix, in `geometry.ts` `regions()`:** the arrangement of the outlines. Every curve is cut where it meets
  another (Paper.js intersections, plus a check for nodes that only touch another outline, which Paper.js misses on
  tangent shapes), pieces that overlap become one edge, loose ends are dropped, and the closed areas are traced (at
  each vertex the sharpest turn). An area with other outlines inside it that don't touch it gets them as holes. Each
  area knows which shapes' fills cover it and which outlines bound it. Against Clipper (the holes of the thinly
  stroked outlines, grown back): 96/96, about 3 ms a case (37 ms for the 20 circles).

Step 5 is built (2026-10-17, `vector/regionTools.ts`, maths in `geometry.ts`: `regions`, `regionAt`, `knife`,
`splitAt`, `erase`). Shape builder (`Shift+S`) merges the areas a drag passes over into one path styled like the top
shape that covered them, and cuts that area out of the shapes it came from (`Alt` only cuts it out); it works on the
paths selected when it was picked, or all of them. Paint bucket (`Shift+B`) makes an area a filled path in the draw
colour, over the shapes it is inside of and under the outlines round it (an area that is a whole filled path
recolours it). Cut (`X`) cuts filled paths into pieces along the line and splits outlines into open pieces (each a
path of its own). The path eraser (`Shift+E`) subtracts the outline of its stroke from filled paths and trims
unfilled ones. Shift+E keeps its board meaning outside a card. Not yet: Alt+click on an outline in the
shape builder to delete that stretch (Figma), and changing boolean groups with these tools (they bound areas but
aren't changed; flatten first).

Step 6 is built (2026-10-17, `vector/paint.ts`, the Fill and Stroke rows of the panel in `VectorOverlay.tsx`). Paints
are Leafer's own paint objects; one fill and one stroke per path (several are not planned).
- **Fill:** solid, linear, radial and angular are Leafer's `solid`, `linear`, `radial` and `angular` paints (from/to as
  fractions of the box; the panel sets an angle, or a centre with a size or turn). **Leafer has no diamond gradient:**
  a diamond is an image paint (`mode: 'stretch'`) of the gradient drawn to a 256 px picture, with its stops kept on
  the paint (`diamond`) so it can be drawn again. An image fill is an image paint (Fill = `cover`, Fit, Stretch) of a
  picked file, scaled to at most 1024 px and kept in the doc as a data URL. A pattern is an image paint repeated
  (`mode: 'repeat'`, with a scale) of a drawn 32 px tile (dots, stripes, grid, checker in one colour; `pattern` keeps
  which) or of a picked image. Opacity is the paint's `opacity`; the blend mode is the fill paint's `blendMode`, and a
  doc that uses one is drawn on its own layer (`blendMode: 'normal'` on the doc group) so it blends with the doc's
  paths only, as the SVG does, not with the board.
- **Stroke:** solid, linear, radial or angular; width, `strokeAlign` (inside, centre, outside), ends, joins and dash
  (dash and gap). Leafer applies a gradient's box transform to fills only, so a radial stroke stays round.
- **Boolean groups:** the panel styles the result path, not the operands (they draw nothing of their own).
- **SVG:** gradients go in `<defs>`: linear and radial as `<linearGradient>`/`<radialGradient>` in user space with
  Leafer's own transform (`PaintGradient.getTransform`); SVG has no angular gradient, so an angular paint is drawn to a
  picture with the canvas's conic gradient and Leafer's transform and used as a `<pattern>`, as are diamonds, images
  (placed with Leafer's `PaintImage.getPatternData`) and repeats. SVG has no stroke alignment: inside is a double-width
  stroke clipped to the shape, outside one masked off it, as Leafer draws them. A blend mode is `mix-blend-mode` on the
  fill alone; even-odd paths get `fill-rule`. Checked against Leafer's own render of a card with every kind (and a
  boolean group with a diamond fill): mean difference 0.06 of 255 per channel, the same after saving and reloading.
- Undo: a style the path didn't have yet goes back to unset (the panel's snapshot lists the style keys).
- **Variable width strokes** (built 2026-10-18, `vector/widths.ts`, the stroker in `geometry.ts`). A path's width
  points are `data.widths`: each a place along a contour (a share of its length) and a width (a share of the stroke
  width); between points the width eases (smoothstep), past the first and last it stays; every contour of a path
  follows the same profile. `geometry.outlineStroke` takes them (`widths`): the step 8 stroker with a half-width that
  changes along the contour (offsets fitted with the handles along the offset's own direction at its ends, joins and
  caps at the local width, dashes by their place on the contour, inside and outside as before). Leafer draws such a
  stroke as that outline: Leafer already has the hook (a path's data with `__pathForStroke` has its stroke drawn by
  `Paint.fillStroke`, which it leaves empty); `widths.ts` fills it in (the stroke's own canvas style, so gradients stay
  where they were), gives Path data the flag and a `__maxStrokeWidth` as wide as the widest point, sets the stroke
  spread from the outline's bounds (Leafer's guess pads miter joins by ten half-widths, which grew the artboard on
  save) and hit tests the outline instead of a stroke. Arrowheads are left off a variable width stroke. toSVG writes the
  outline as a path filled with the stroke paint; Outline stroke (Ctrl+Alt+O) turns it into that path.
  - **Width tool** (Shift+W, in the card's toolbar): the stroke under the pointer shows its width points (a diamond on
    the path, a handle at each edge). Press on the stroke to add a point as wide as the stroke is there and drag its
    width (a path's first point also pins its ends at the stroke width, as in Illustrator); drag a handle to change the
    width, the diamond to slide it along; Alt+click or Delete removes it (the last one between even ends makes the
    stroke even again). One undo step per gesture; undo also brings the bounds back.
  - **Profiles** (the Stroke row's Profile): Uniform, Taper end, Taper start, Taper both, Bulge, Pinch, Brush and Leaf,
    and profiles saved here (Save… names the selection's points; kept in this browser's localStorage, × forgets one);
    the flip button runs a profile the other way. A path whose points match no profile shows Custom.
- **Not yet:** editing gradients with handles on the canvas (the panel has fields); image filters, crop and rotation;
  blend modes on strokes; patterns with gaps or offsets; width points on boolean results from the canvas (the panel's
  profiles work on them) and per-contour profiles; arrowheads on variable width strokes.

Step 7's effects are built (2026-10-17, `vector/effects.ts`, the Effects rows of the panel). Each path has any number
of drop and inner shadows and at most one of each other effect; each has an eye and ×.
- **Shadows** are Leafer's own `shadow` and `innerShadow` (x, y, blur, spread, colour, blend mode; a drop shadow can be
  cut out behind the shape, Leafer's `box`).
- **Leafer 2.3 draws no blur:** `blur` and `backgroundBlur` are declared, but the effect module's background blur is
  empty, nothing calls its blur, and the `filter` module is a stub that wants a plugin we don't have. So `effects.ts`
  fills in Leafer's `Filter` module, and the other effects are entries in the path's `filter` attribute (`type`).
  Leafer calls it after drawing the path (with its shadows) on a canvas of its own, over the canvas that has what is
  under it. In order: **noise** (grains of a size and density, mono, duo or multi colour, over the fill and stroke),
  **texture** (the layer's pixels moved by up to a radius, grain by grain, optionally clipped to the shape), **layer
  blur**, **progressive blur** (no blur to the blur along an angle, between a start and an end; eight blur levels faded
  into each other), and **background blur** (what is under the shape, blurred, inside it, under the layer). A blur is a
  radius, as for shadows (the deviation is half of it). Grains come from a seed kept on the effect and follow the path
  (they don't turn with it). A doc with a background blur, or a shadow with a blend mode, is drawn on its own layer.
- **SVG:** each effect is SVG filters and masks in `<defs>`, built to do what Leafer's canvas does: a drop shadow is the
  shape (Leafer's: fill and stroke in black, image paints as themselves) scaled about its stroke box's centre by the
  spread, through `feGaussianBlur`/`feOffset`/`feFlood`; an inner shadow is the colour masked by the shape in white with
  the moved, blurred, shrunk shape in black over it; noise and texture are the same random tiles as pictures (a
  `<pattern>`, and `feImage`/`feTile`/`feDisplacementMap`); a progressive blur is the layer eight times, each blurred
  more and masked by a gradient; a background blur is the items under it (`<use>`) blurred and masked by the shape.
  Leafer draws a see-through path with a fill and a stroke, or with effects, as one layer, so its opacity goes on the
  whole (step 6 put it on each part), and it draws an outside stroke under an opaque fill, unmasked, which the SVG now
  does too. Checked against Leafer's render (`syncExport`) of cards with every effect, rotated, scaled, see-through,
  with blend modes and a boolean group: mean difference 0.19–0.31 of 255 per channel at the PNG's 2× scale (texture's
  grain edges are the most, about 0.5), and 0.15 between a reloaded card and its saved PNG.
- **Not yet:** effects on groups (paths and boolean groups only); several blurs of one kind; texture that turns with
  the path; Figma's glass effect.

Step 7's structure is built too (2026-10-17, `vector/structure.ts`, `vector/snapping.ts`, the layers list and the
panel's arrange row in `VectorOverlay.tsx`).
- **Groups:** a plain group is a Leafer Group with `data.vector`; like a boolean group it is picked whole until opened
  (double-click or Enter; Esc goes back out). `Ctrl+G` groups siblings, `Ctrl+Shift+G` ungroups (boolean groups give
  their operands back). A plain group can be a boolean operand (its items' outlines together), and boolean groups
  inside groups stay live.
- **Masks** are Leafer's own `mask` (a child hides what is above it in its group): Alpha (`true`), Vector (`'path'`,
  the outline) and Luminance (`'grayscale'`). `Ctrl+Alt+M` (or Mask in the panel) groups the selection with the bottom
  item as the mask, as Figma does; on one item inside a group it turns that item into a mask or back. Ungrouping ends
  masks (at the top level they would hide everything above).
- **Layers list** (right of the board while a card is open): the doc's items top first, groups and boolean operands
  nested. Click selects (opening the groups on the way; Shift or Ctrl adds), double-click renames (Leafer `name`), the
  eye hides, the lock stops it being selected (on the board or in the list) until unlocked; drag a row above or below
  another, or into a group.
- **Arrange:** align left, centre, right, top, middle, bottom (one item: with the artboard), distribute across or down
  (three or more, equal gaps), Group, Ungroup, Mask (and its type), and opacity. Boxes are each item's box in the doc
  (a boolean group's result, a mask group's mask).
- **Rotation:** items in an open card can now be turned (the board turns rotation off for cards). A selected item
  shows its rotation origin; drag it (it sticks to the box's corners, edges' middles and centre) and Leafer's editor
  turns the item about it (`editConfig.rotateAround`, saved with the doc); double-click puts it back in the centre.
- **Snapping** (`snapping.ts`, three switches in the card's toolbar, kept in the browser): points (a dragged point, a
  pen click or a shape's corner goes onto a path point within 6 screen pixels, marked with a cross), smart guides
  (moved items line their edges and centres up with other items' and the artboard's, through the editor's `beforeMove`;
  the lines show in pink) and the pixel grid (moves and drawing land on whole doc units; off by default).
- **SVG:** toSVG walks groups: every path is written in doc units with its whole matrix (effects work there), a group
  with opacity or a blend mode is a `<g>` of its own, a Vector mask is a `<clipPath>`, an Alpha mask a `<mask
  mask-type="alpha">` of the mask item as drawn, and a Luminance mask the same through a filter that makes its alpha
  Leafer's (`0.299 r + 0.587 g + 0.114 b`, times alpha). Checked against Leafer's render of a doc with the three mask
  kinds, nested groups with opacity, a blend mode and a rotated group, a boolean of a group, and effects inside
  groups: mean difference 0.03–0.4 of 255 at 2×, 0.02 between a reloaded card and its saved PNG.
- **Undo** (`history.ts`): an attribute the item didn't have before (JSON leaves unset ones out) is now unset again on
  undo, so a first move, turn, hide or rename of a fresh path undoes; and a vector item moved among the same siblings
  goes back to its place. Undo still closes an opened group and clears the selection.
- **Not yet:** region tools see top-level paths only (ungroup first); effects on groups; Figma's frames and auto
  layout; snapping while resizing and to path outlines (only to points).

Step 8 is built (2026-10-18, `vector/outline.ts`, `vector/textPath.ts`, `vector/repeat.ts`, `vector/live.ts`, the
stroker in `geometry.ts`, panel rows in `VectorOverlay.tsx`).
- **Outline stroke** (`Ctrl+Alt+O`, Outline in the panel): `geometry.outlineStroke` sweeps each curve by its normals
  as canvas does. Curves are cut into pieces that turn less than 30°; each piece's two offsets are fitted with cubics
  (ends on the normals, handles along the end directions, lengths that put the middle on the true offset), checked
  both ways against the true offset and halved until within 0.005 units or 0.1% of the half-width. Runs between
  corners become bands (left offset forwards, right back, caps inline), all wound the same way; joins (miter up to the
  miter limit, round, bevel) are wedges of their own; a piece tighter than the half-width is a bow-tie of its own;
  near a cusp (radius under 0.15) a circle, as Skia draws cusps. Dashes are cut first with canvas's rules (the pattern
  restarts on each contour, odd patterns doubled, zero-length dashes draw their caps) on sampled arc lengths (Paper.js's
  curve length is off by up to a few tenths of a percent on sharp curves, which moved dashes). Inside and outside are
  the stroke at twice the width intersected with or cut from the fill (its crossings resolved first). Everything is
  united in pairs; Paper.js now and then traces a big union wrong where edges meet at a point, so those are checked
  at 160 points against the operands and done again with one moved by 10⁻⁴ units. Arrowheads are Leafer's own (the
  line pulled back, heads stroked and filled). The new path is filled with the stroke paint; a gradient keeps its
  place (`paint.strokeAsFill`: the box changes, and Leafer stretches fill gradients and turns angular ones, which
  strokes don't get). A path with a fill keeps it (and its effects) under the outline; a boolean group's stroke is its
  result's; groups are outlined item by item. One undo step.
- **Outline test** (`npx tsx outline.ts`): the truth is a 0.1-unit polyline swept rectangle by rectangle with pies at
  every vertex (both sides), canvas joins, half-disc round caps and dashes on true arc lengths, filled on a 0.2-unit
  grid against the outline; a case fails on any differing cell more than 0.4 units from the true edge. 37 drawn cases
  (caps, joins, miter limits, spikes, hairpins, loops wider than they are, cusps, figure eights, dashes and dots,
  inside and outside, far from the origin) pass with at most 0.05% of the area on the edge. Random paths (40 a seed,
  random width, join, cap, dash and alignment): 192 of 200 over five seeds; the 8 misses are slivers (0.04–8 square
  units, under 0.2% of the area) on dashed loops tighter than the half-width. In the app, Leafer's render of eight
  strokes (every cap, join and alignment, linear, radial and angular gradient strokes, arrowheads, dots) against its
  render of their outlines: mean difference 0.038 of 255 at 2×, edge antialiasing only.
- **Text on a path** (select a path, Text on path): a group holding the path (drawn invisibly, picked and edited once
  the group is opened; its outline shows dashed while the text is selected) and one Leafer Text per character. Each
  character stands on the path at the middle of its advance (canvas `measureText` of the text up to it, so kerning
  stays), turned to the path there; settings: text, font (system fonts: the PNG is drawn from the SVG with them),
  size, bold, italic, spacing, offset along the path with start, centre or end alignment, side (the other side runs
  the path backwards), baseline shift and colour. A closed path wraps the text round; characters past an open path's
  ends are left out. Laid out again when the path or settings change. Leafer has no text on a path (its `motionText`
  is a plugin we don't have), and SVG `<textPath>` lays text out its own way, so the SVG writes each glyph as a
  `<text>` with its matrix at the baseline Leafer draws it on (`textDrawData`). Against Leafer's render: 0.018 of 255
  at 2× (glyph edge antialiasing). Detach (`Ctrl+Shift+G`) gives the path back.
- **Repeats** (select an item, Repeat: Linear or Radial): a group holding the item (any path or group) and its copies
  (clones, placed by matrices: linear along a direction by the item's size plus a gap; radial round a centre a radius
  below the item, evenly round 360° or across a sweep, turning or not). Made again whenever the item or the settings
  change; picked whole until opened, then a click on a copy picks the item. The style panel styles the item. Flatten
  makes one path of them all, Ungroup separate items. A repeat can be a boolean operand. Against Leafer's render:
  0.011 of 255.
- **Live items** (`live.ts`): boolean results, repeats' copies and texts' glyphs are brought up to date together
  after every frame, inner items first.
- A card with all three, saved and reopened: the saved PNG against Leafer's render 0.027 of 255, the SVG 0.010.
- **Not yet:** gradients and strokes on text; a text cursor on the canvas (the panel edits the text). Text to outlines
  and repeats along a path came with step 11.
Step 9 is built (2026-10-18, `vector/svgImport.ts`, `vector/exporter.ts`, `geometry.importSVG`, the toolbar in
`VectorOverlay.tsx`, the board menu, drop and paste in `LeaferCanvas.tsx`).
- **Import:** an .svg file dropped on an open card goes into it, centred on the drop point (Import in the card's
  toolbar, or a paste while a card is open, puts it where it is in the SVG, so an exported card comes back on top of
  itself); dropped on the board, pasted with no card open, or picked with Import SVG… in the board's menu, it becomes a
  new vector card the SVG's size (icons under 128 units are scaled to 256), labelled with the file name. Several
  items come in as one group named after the file; one undo step.
- **How:** the SVG goes into the page out of sight (so `<style>`, inheritance and `currentColor` are computed;
  `currentColor` is black, as in a standalone SVG). `<use>` and symbols are expanded into copies first (they then
  inherit the use's styles, as SVG says), rects with only `rx` get `ry`, masks are turned into a group of their
  content (marked) and the masked element, and paint servers are taken out of Paper's sight (it throws on some
  gradients). Paper.js (`geometry.importSVG`, `applyMatrix: false`) gives the tree: shapes as paths, clip paths as a
  clip child of their group, each item with its own matrix; the viewBox clip is dropped. `svgImport.ts` builds plain
  groups (opacity, blend, name from the id, hidden), clip children as vector masks, mask content as luminance or
  alpha masks (an alpha mask whose content goes through a luminance colour matrix, as `toSVG` writes Leafer's
  luminance masks, is a luminance mask again), and paths: transforms baked into the points with strokes and dashes
  scaled, except a stroked path that is skewed or stretched unevenly, which keeps its matrix; stroke caps, joins,
  miter limit, dashes, fill rule, opacity. Fills and strokes come from the computed style: solid colours with their
  opacity, gradients read from their elements with the href chain (bounding-box or user units, percentages,
  gradientTransform): a linear gradient through any matrix becomes Leafer's from/to across the turned lines, a radial
  one the ellipse it becomes (axes from the eigenvectors of T·Tᵀ, `stretch` for the minor axis; a focal point is
  dropped; a stroke's radial is the circle of the same area, since Leafer doesn't stretch stroke gradients). A pattern
  holding one image, not turned (as `toSVG` writes angular and diamond gradients, image fills and pattern tiles),
  becomes a Leafer image paint: stretch, normal (offset and scale) or repeat. Embedded images become rectangles with
  an image fill (fit or stretch); a turned one keeps its matrix. Text, filters, other patterns and masks in
  bounding-box units are left out, and a notice says how many.
- **Export:** SVG (`toSVG`), PNG at 0.5–4× and PDF, from the card's right-click menu (Export) or the Export button in
  an open card's toolbar (format and scale). An open card exports its live doc, a closed one its saved SVG. The PDF
  (jsPDF 4.2.1 with svg2pdf.js 2.8.1, loaded on first use) is vector, one unit to the point; svg2pdf leaves out filters,
  blend modes, alpha masks, see-through gradient stops and one-tile image patterns, so a doc using any of them goes in
  as a 4× picture on a page of the same size.
- **Fixed on the way:** `toSVG` writes `stroke-miterlimit` (Leafer cuts miters at 10, SVG at 4).
- **Not yet:** text (as Leafer text or outlines), filters and effects, focal points, turned or general patterns,
  `<marker>`, nested `<svg>` viewports beyond Paper's own handling; PDF of effects as vector.

Step 10 is built (2026-10-18, server `vectorAI.ts`, web `panels/VectorizePanel.tsx`, the prompt bar's Vector chip, the
card menu's Vectorize, `docFromSVG` in `vector/session.ts`).
- **vtracer:** `@neplex/vectorizer` 0.1.0, a napi-rs build of vtracer with a prebuilt binary per platform (win32-x64
  among them). It is loaded like sharp: kept out of the esbuild bundle (`--external`) and resolved from
  `apps/server/node_modules`, so the installed app (running `apps/server/dist`) needs nothing else. A wasm build or a
  bundled vtracer.exe were the alternatives; the npm binding needs no child process and no files of our own, and its
  async call runs off the main thread.
- **Vectorize** (an image or asset card's right-click menu: Vectorize › Trace or Redraw flat, then trace; or the
  Inspector's Vectorize section, which traces the version shown): a new vector card beside the source (`origin` is
  the source), queued like other jobs. The picture is traced at 1024 on its long side: alpha cut at 50%, a median
  filter by detail (7 low, 5 medium, none high) so painted texture becomes areas rather than specks, colours reduced
  by libimagequant through sharp (2-64, no dithering; Auto lets vtracer cluster), then vtracer (colour, stacked,
  splines, speckle 40/16/6 px). vtracer fills each shape with the mean colour of what it merged in, so fills are
  snapped back to the palette (at most N colours). Options (colours, detail, the redraw switch) are remembered in the
  browser and shared by the menu and the Inspector. **Redraw** first asks the image model for the picture as flat,
  hard-edged colour art (same subject and framing, the palette size in the prompt, transparency kept), cropped back to
  the source's proportions.
- **Generate** (prompt bar, nothing selected: the Vector chip with Icon / logo or Illustration; count and aspect as
  usual; selected and pasted cards go along as references): an icon or logo is SVG written by the chat model (a
  viewBox of the aspect at 512, a fixed element list, no text, CSS, filters or images; it names the card). The SVG is
  cleaned (the `<svg>` element only; scripts, foreign content, event handlers and outside links removed) and drawn at
  512 on the long side when smaller. An illustration is drawn by the image model with a flat-art template, kept off
  the board as the traced version's parent, and traced (16 colours, medium).
- **Versions from the server** have the SVG but no Leafer document (that needs the browser's importer): params
  `{ svg }`, the PNG drawn from the SVG by sharp (about 1024 on the long side). Opening such a card builds the document
  from the SVG (`importSVG`, as Import SVG does); closing it after a change saves an ordinary version with its doc.
- **Vector as reference:** a vector version's file is already a raster (the PNG the web app drew from the SVG, or
  sharp's for server-made ones), so image steps take it as any picture; chat steps get its SVG source as well
  (`svgNotes`: "Image N is a vector drawing; its SVG source: ...", up to 24,000 characters): agent answers, the agent
  edit's plan, Explore, and SVG generation. Rasterizing again with sharp was left out: librsvg draws gradients a little
  differently from the browser (1.06/255 on a generated icon) and has no Leafer-only paints.
- The importer's sanitizer drops a script, `onload`/`onclick`, an outside link, an outside image href and
  foreignObject, and sizes a 24-unit icon to 512.
- **Not yet:** editing a vector card with the image model (the bar's edit) still makes a raster version in the card;
  tracing that result back would close the loop. vtracer's output is one path per region with no grouping by colour.

Step 11 is built (2026-10-18, `vector/brushes.ts`, `vector/textOutline.ts`, the path kind in `vector/repeat.ts`,
`geometry.spines`/`onSpine`/`flattenPath`/`nonZero`, server `fonts.ts` and `GET /api/font`, panel rows in
`VectorOverlay.tsx`).
- **Brushes** (the Stroke row's Brush): a path's stroke drawn as art along it, in the stroke's paint (a brush is one
  colour, like Illustrator's tinted brushes). The brush, its art included, is kept in the path (`data.brush`), so a doc
  draws the same anywhere. It goes through the same Leafer stroke hook as width points (`widths.ts`: `__pathForStroke`,
  bounds from the outline, hit tests against it), so toSVG writes the outline filled with the stroke paint and Outline
  stroke turns it into a path; dash, caps, joins and alignment don't apply.
  - **Stretch:** the art (fitted to x 0–1 along, y ±0.5 across) is bent along each contour: each contour is sampled at
    even lengths (points and left normals, at most a 1/8 stroke width apart), the art's curves are cut into straight
    pieces no longer than a sample (so they follow the bends) and every point moves to its length along and its offset
    across, the stroke width times the width profile there (width points work with brushes). Flip along and across.
  - **Scatter:** copies of the art (centred, longer side 1) along each contour, the stroke width times Size big,
    Spacing sizes apart (evenly end to end, or round a closed path), each made bigger or smaller (±), pushed off the
    path (Scatter) and turned (Turn ±) at random from a seed (Shuffle picks a new one), turned with the path or not.
    The art is made non-zero first, so overlapping copies don't cancel.
  - **Built in:** stretch Ink, Brush pen, Charcoal, Dry brush, Rails, Arrow; scatter Dots, Stars, Sparkles, Leaves,
    Confetti, Snowflakes. **Custom:** Brush… in the panel makes the selection's outline (its items together) a
    stretch or scatter brush under a name, kept in this browser (★ in the list; × forgets it, paths keep theirs).
- **Repeat along a path** (select an item and a path, Repeat along path): a repeat (step 8) that also holds the path
  (`data.repGuide`); the item and the path are drawn invisibly, like boolean operands, and are picked and edited once
  the repeat is opened (the path shows dashed while the repeat is selected). Every copy stands with its centre on the
  path, turned with it or not; Fit spreads Count copies evenly from end to end (round a closed path), otherwise they
  are the item's width plus Gap apart until the path ends; Offset moves the first along, Shift moves them all off the
  path. The path is the plain path of the two; with two paths, the one without a fill, or else the bigger one.
  Ungroup gives the path back and the copies as items; Flatten one path; it can be a boolean operand.
- **Text to outlines** (Outlines in the text row, Ctrl+Shift+O, or Flatten): a text on a path becomes one filled path
  of its letters in the text's colour, named after the text (the path it followed goes). The canvas can't give glyph
  outlines, so the server hands the page the system font file the canvas draws with (`fonts.ts`: the seven families
  of the font list, regular/bold/italic/bold italic, Windows, Mac and Linux core-font names) and opentype.js 1.3.4
  reads it; each glyph is placed at the baseline start Leafer draws that character on, by its matrix. A style the
  font has no file for is drawn as the canvas draws it: italic slanted by Skia's synthetic skew (1/4; Impact italic),
  bold left regular. A font the system lacks leaves the text as it is and says so. One undo step.
- **Not yet:** brushes in several colours (the art's own colours); pattern brushes (tiles for corners and sides); a
  stretched brush that keeps a corner sharp (art bends round corners as the path's normals turn); text that isn't on
  a path (there is none in vector cards yet).

1. **Vector cards.**
   - A `vector` stack kind whose version is a Leafer document (`.leafer.json`) plus a rendered PNG and SVG for previews,
     references.
   - Double-click enters the doc in place, and Esc saves a new version.
2. **Edit mode and drawing tools.**
   - The node editor from the spike, hardened: marquee and lasso (Q) selection of points, nudge with the arrow keys,
     handles on all selected points, a box around selected points to scale and rotate them, Tab between parts.
   - **Bend:** turn a corner into a curve, with the handle modes no mirroring, mirror angle, and mirror angle and length.
   - Join, split and close paths.
   - **Pen tool:** click for corners, drag for curves, close the path.
   - **Pencil:** freehand drawing that becomes a smooth path.
3. **Shapes.** Rectangle, ellipse (with arcs and donuts), polygon (side count), star (point count and inner ratio), and
   line and arrow (end caps). They turn into paths when edited. Corner radius per point (Leafer `PathCorner`), corner
   smoothing, and caps on open paths.
4. **Booleans.** Unite, subtract, intersect and exclude stay live as a boolean group, with flatten.
5. **Region tools** (built). Shape builder (Shift+S), paint bucket (Shift+B), cut (X) and eraser (Shift+E), all on
   `geometry.ts` regions.
6. **Style** (built).
   - Fill: solid, linear, radial, angular and diamond gradients, image and pattern fills, and a blend mode.
   - Stroke: width, alignment (inside, centre, outside), caps, joins and dash.
   - **Variable width strokes:** width points along a stroke, and saved width profiles.
7. **Effects and structure.**
   - Drop and inner shadows, layer and background blur, progressive blur, noise and texture (built).
   - A layers list inside the doc, groups, masks, align/distribute, a movable rotation origin, and snapping (points,
     smart guides, pixel grid) (built).
8. **Outline stroke, text on a path, and repeats** (linear and radial) (built). Figma ships these now, so they're parity, not later.
9. **Import and export** (built). SVG import (Paper.js `importSVG` → Leafer paths), and SVG, PNG and PDF export.
10. **AI** (built).
    - Vectorize: vtracer on the server, with an optional flat-colour redraw first.
    - Generate: the chat model writes SVG for icons and logos; for illustrations, the image model draws flat art and it is traced.
    - Vector as reference: rasterized with sharp, and the SVG source is given to chat steps.
11. **Brushes, repeat along a path, text to outlines** (built). Stretch and scatter brushes, custom brushes made from
    the selection.

## Phase 3: paint (about 3–5 weeks)

Built on the spike's `paint.ts`.

**Status (2026-10-18).** Steps 1 to 5 are built (phase 3 is done) (`apps/web/src/leafer/paint/`, server `paint.ts`).
- **Step 1 (paint layers).** A `paint_layers` table per image version (order, opacity, blend mode, visibility) and PNG
  files under `paint/` at the picture's size; a save writes a new file and removes the old one (a cached copy is never
  stale). On the board each layer is a Leafer `Canvas` element in a group over the picture (under the marks), so Leafer
  draws its opacity and blend mode. One WebGL2 context paints the layer being worked on (`gl.ts`): dabs go into a stroke
  buffer, and the layer is composed again from its state at the stroke's start, so a stroke's opacity caps it however
  often it crosses itself. Changed layers are sent 800 ms after the last stroke. **Apply** flattens on the server:
  sharp only decodes and encodes. libvips' blend modes differ from the canvas's by up to 64/255 on an opaque picture,
  so the layers are drawn with the W3C formulas the canvas uses, rounded as the canvas rounds (premultiplied 8-bit).
  Checked against the browser's own compositing: 16 modes on a grid of every base and layer alpha, mean ≈ 0.2/255 and at
  most 4/255 where alpha ≥ 64, except a few pixels where dodge, burn and hue are steep (up to 26).
- **Step 2 (brush engine, `brush.ts`).** Opacity and flow work as in Photoshop: each dab adds its flow to the stroke
  buffer and raises a ceiling buffer (`MAX` blending) to its own opacity, and the layer takes the smaller of the two.
  Checked: opacity 50% on a self-crossing stroke stays at 128/255; an airbrush pass (flow 6%) gives 118/255 and builds to
  247 over twelve passes in one stroke (153 at opacity 60%). Pen pressure scales size (widths 14/54/96 px at pressures
  0.19/0.55/0.95) and opacity (72/164/254). Dabs are spaced by a part of their own (pressure-scaled) size; jitter of
  size, angle, scatter and opacity is seeded per stroke; smoothing is a pulled string that catches up on release.
  Presets: soft, hard, airbrush (pressure on opacity), textured (a procedural chalk tip; a bristle tip too). Points that
  come before the layer has loaded (or the clone source is built) are queued and painted once it is ready.
- **Step 3 (undo, `undo.ts`).** `history.ts` takes custom steps that undo and redo themselves, so paint steps sit in the
  board's one stack with marks and moves. A stroke keeps the 256² tiles it touched, read from the GPU before (the
  stroke's start copy) and after; undo writes them back into the layer and saves it. Layer add, remove, reorder and
  property changes keep the card's layer list and properties (a removed layer's pixels live on in the step); a run of
  opacity changes within 1.5 s is one step. The oldest paint steps go past 512 MB of tiles, and a card's steps go when
  its layers are replaced (another version shown, or loaded from another window). Checked: two strokes undone and
  redone tile-exactly, the saved file after an undo matches, five opacity changes are one step, a deleted layer comes
  back with its pixels, and paint and mark steps undo in the order they were made.
- **Step 4 (tools).** Healing is clone plus colour match in the dab shader: the source pixel plus the difference between
  the mean colours around the destination and around the source (both from the mipmapped picture-and-layers texture,
  at a level that follows the brush size). Checked: copying a bright patch (188,193,234) onto a dark one (37,60,118),
  clone gives (180,191,238) and healing (31,54,112). Smudge samples the live layer over the picture and layers below at
  the previous dab's place, composing dab by dab. Fill is a scanline flood fill on the CPU over what the card shows
  (premultiplied, per-channel tolerance), painted as one stroke (so it undoes like one): the transparent background of
  a 1536×1024 card (1.03 M pixels) in 157 ms. The selection (`selection.ts`) is an alpha mask per card in this window,
  made with the lasso (a polygon filled on a canvas) or the mask brush (the brush's dabs), shown as a quick-mask tint,
  uploaded to the GPU when it changes and multiplied into every dab and fill; Fill, All, Invert and Clear in the
  Inspector. Selection changes are not undo steps.
- **Step 5 (AI).** The Inspector's paint panel opens Repaint area (`ImageEditor`, new `initialMask`) with the selection,
  or the union of the visible layers' coverage, as its mask (white where painted, at the picture's size, the format
  the inpaint edit already takes), still editable before sending. **AI cleanup** sends the picture with the visible
  layers composited as the board shows them, as a `marks` edit (the Apply marks path) with an optional description.
  Checked up to the request (the edit call was caught in the page, so no image was generated): the selection's mask
  is the lassoed 400×400 square exactly, the painted-area mask covers the strokes, the cleanup picture carries the
  paint at full size.

1. **Paint layers per card version.**
   - Stored as PNG layer files on the server, with opacity, blend mode, order and visibility.
   - A layers panel in the Inspector.
   - **Apply** flattens them into a new version (server side with sharp, so it matches what you see).
2. **Brush engine.**
   - Pen pressure on size and opacity, spacing, jitter and smoothing, and dabs queued while the layer is loading.
   - Brush presets: soft, hard, airbrush, textured (a dab texture).
3. **Undo.** Tile snapshots (256² tiles touched by a stroke), joined into the board's command stack.
4. **Tools.** Clone (done) and healing (clone plus colour match). Then smudge, a selection mask (lasso or the brush as
   a mask), and fill.
5. **AI.** A paint layer or selection becomes the mask for Repaint area. "Paint-over → AI cleanup" follows the same path as marks.

## Phase 4: UI cleanup

**Status (2026-10-18): Phase 4 is done.** All twelve items are built; what each did and how it
was checked is under **Done** below.

A walk through the finished app on a scratch project (server from source on 5371, Vite on 5173, a
1024 × 768 window), plus a read of the UI code for what a walk misses (keys, dialogs, error paths).

**Problems found.**
- **Layout at common window sizes.** The side panels are fixed (Layers 288 px, Inspector 380 px), so a 1024 px window
  leaves the canvas 356 px. In it the prompt bar (`px-16`) is 228 px wide and wraps to 376 px tall over the lower
  half; an open vector card's toolbar, selection panel and style panel stack into a 778 × 361 block centred over the
  canvas, spilling under both side panels (Done and Export out of reach); its layers list covers the right of the card.
  Meanwhile the Inspector says "Select a card" while a vector card is open and its items are selected.
- **Two tool rows in a vector card.** The board's tool strip stays on the left (draw, note, frame, paint: tools that
  don't work in a card) while the card's own 14 tools sit in the top toolbar.
- **Overlaps.** Most floating panels share `z-[300]`: the run decision card sits on the vector toolbar, the paint
  controls run into the prompt bar, the crop editor (`z-[200]`) is under the bar and the tool strip.
- **Keys reach the board through dialogs.** With the Shortcuts, Settings, preset or recipe dialog open, Delete still
  deletes the selected cards and letters still switch tools; several dialogs and popovers have no Esc (and Esc in an
  open Export popover leaves the vector card). Board letters (D, T, N, E, B…) switch to board tools inside a vector
  card.
- **The Shortcuts list is stale.** It still speaks of tldraw, lists about half of the keys (none for undo, zoom,
  nudge, booleans, flatten, outline, point editing, paint, crop), and shows Shift+B and Shift+E twice without saying
  which applies where.
- **Feedback.** Errors are a sticky red banner that pushes the canvas down; queued jobs (variations, re-run,
  Vectorize, Convert) give no confirmation; Jobs reads "No jobs yet" when the server is down.
- **Empty and error states.** Broken images show the browser's broken-image icon; with the server down Home shows
  "Failed to fetch" with no Retry; the empty board never mentions the prompt bar.
- **Consistency.** British and American spellings mixed (Centre/Center, Analyzing, Colours), two sets of align labels,
  "Del" vs "Delete", icon-only buttons without a name for screen readers or tooltips.
- **Discoverability.** A vector card opens only by double-click; Vectorize is only in a folded Inspector section and
  the right-click menu; the right-click menu only works with the Select tool; the Layers filter has no Vector kind.
- **Keyboard details.** Esc in a number field commits instead of reverting; Esc in the prompt bar leaves focus there,
  so board keys stay dead until a click.

**Plan.**
1. **Room for the card being edited.** An open vector card's selection, style and layers panels move into the
   Inspector (it shows the card being edited, with Done); the tool strip shows the card's tools instead of the board's
   while a card is open; the card's toolbar wraps inside the canvas; the prompt bar folds to a small button while a
   vector card is open or the paint tool is on (click or Ctrl+K unfolds it) and keeps narrow side padding on a narrow
   canvas.
2. **Collapsible side panels.** Buttons (and Ctrl+\ / Ctrl+.) hide the Layers sidebar and the Inspector, remembered
   per browser; under 1200 px the sidebar starts hidden.
3. **No overlaps.** One z-index scale for canvas overlays; the run decision card moves out of the vector toolbar's way;
   the crop editor sits above the bar and tool strip (the bar folds while cropping); the paint controls stop above the
   bar.
4. **Dialogs own the keyboard.** A shared modal frame (Esc closes, focus moves into it, `aria-modal`) for the
   Shortcuts, Settings, recipe and preset dialogs; board and studio keys do nothing while a modal is open; Compare,
   image and box editors close on Esc from anywhere.
5. **Popovers close on Esc and outside clicks.** One hook for Jobs, the card actions menu, styles, the
   vector Export and Make brush popovers; Esc closes the popover, not the card.
6. **Board keys stay out of a vector card.** Letters for board-only tools are ignored while a card is open.
7. **A complete Shortcuts list.** Grouped (Board, Cards, Vector card, Editing points, Paint, Crop), built from the
   same tool lists the strips use, so it can't drift; every key the code handles is listed.
8. **Feedback.** Errors and confirmations as toasts that fade (errors stay until closed if they need action); a
   confirmation when jobs are queued from keys and panels; Jobs shows "Couldn't load jobs" with Retry when the server
   can't be reached.
9. **Empty and error states.** Broken thumbnails fall back to a placeholder; Home and the project screen say the
   server can't be reached and offer Retry (and reload on reconnect); the empty board shows a hint pointing at the
   prompt bar and at dropping images.
10. **Words.** British spelling throughout, one set of align labels, "Delete" everywhere, sentence case for actions,
    and a name (`aria-label`) on every icon-only button.
11. **Finding things.** Open (edit) a vector card from the right-click menu; Vectorize in the bar's More menu for an
    image card; the right-click menu works with any tool; a Vector kind in the Layers filter.
12. **Keyboard details.** Esc in a number field puts the value back; Esc in the prompt bar hands the keys back to the
    canvas.

**Done.**
- **1:** the Inspector shows the vector card being edited (header with Done) and hosts its Selection, Style
  and Layers panels through a dock (`useVector.dock`); the tool strip swaps to the card's tools (`vector/cardTools.ts`);
  the card toolbar keeps hint, snapping, import, export and Done and wraps inside the canvas; the prompt bar folds to a
  Prompt bar button in a vector card or with the paint tool (Ctrl+K and Shift+E unfold it) and uses a container query
  for its padding. At 1024 px: toolbar 779 × 90 spilling under both panels → 332 × 70 inside the canvas; bar 228 → 332
  px wide.
- **2-3:** `usePanels` (studio/store.ts) with buttons at both ends of the top bar and Ctrl+\ / Ctrl+.;
  the sidebar starts hidden under 1200 px on a first visit; canvas 644 → 356 → 736 px as the panels toggle. The run
  decision card drops below an open card's toolbar; the crop editor sits above the strip and the bar.
- **4-6:** `useModal` (ten dialogs and full-screen editors: Esc from anywhere, focus, `aria-modal`, board and
  studio keys off while open) and `usePopover` (Jobs, card menus, styles, vector Export and Make brush: outside
  press or Esc closes, and the Esc stops there). Board-only tool letters are ignored in an open vector card. Checked:
  Delete behind the Shortcuts list leaves the card; Esc in Export keeps the card open; P picks the card's pen, D and N
  do nothing.
- **7:** the Shortcuts list in seven groups, 67 rows, tool rows built from `TOOLS` and `CARD_TOOLS`.
- **8-9:** errors float under the top bar (`role=alert`) instead of pushing the canvas down, "Failed to fetch"
  reads as the server being unreachable; `attempt(fn, done)` and `notify()` give short confirmations (approve,
  variations, re-run, Vectorize, Convert); Jobs, Home and the project screen offer Retry when the server is
  down; a picture that fails to load shows a placeholder; an empty board points at the prompt bar (checked on a new
  scratch project).
- **10-12:** one set of align words, Delete spelled out, British spelling and sentence case, names on the
  untitled icon buttons (buttons with a tooltip already take it as their name); the right-click menu works with any
  tool but the paint brush and offers Edit vector card; Vectorize in the bar's More menu; Vectors in the Layers filter;
  Esc in a number field restores the value; Esc in the prompt bar hands the keys back. Checked: right-click with the
  draw tool → Edit vector card opens it; Width 14 → 40 → Esc → 14.

**Considered, not planned:** folding the bar's mode chips into one segmented control and moving quality/model into a
popover (a redesign of the generate flow, not a cleanup; worth a pass of its own with the user), keyboard navigation of
the right-click menu, and one confirm pattern for every delete (the costly ones already undo).

## Order and risks

- **The order:** phase 0 gates phase 1. Phase 2 started on 2026-10-17 without waiting for tldraw to be deleted (Leafer
  is the canvas for good).
  Phases 2 and 3 are independent and can run in parallel in separate sessions.
- **Undo is the largest unknown in phase 1.** Design it in 1.1, not at the end.
- **Thin Leafer docs.** Budget time for reading `@leafer-in/editor` source, and pin exact Leafer versions; only
  upgrade on purpose.
- **Data loss in the converter.** Keep the backup table and the PNG comparison step, and convert lazily per project so
  a bad conversion only touches one.
- **The installed app runs from `dist`.** Run `pnpm build` after merges, as today.

## Phase 0 results

### First run (2026-10-17, Auto mode)

**How it was run.**
- Auto mode on both canvases with the same motion, in a desktop browser pane (875 × ~680 canvas, DPR 1.5).
  The side panels were hidden on both pages, and both used tldraw's zoom range (5–800 %), so "fit" shows the same cards.
- Input was driven through each canvas's camera and selection APIs, not a mouse, so input→frame isn't measured.
- Rows marked INVALID ran while the window was covered. Real-mouse runs in the installed window are still to do (scenario 6 isn't automated).

**What it shows.**
- **Leafer is 5–20× faster than tldraw everywhere.** At 2,000 cards, fast pan is p50 67 ms on Leafer against about 1,900 ms on tldraw,
  and select-and-drag 300 cards is p95 83 ms against 167 ms. tldraw needs 12 s (2,000) and 50 s (5,000) before the board
  first renders; Leafer needs 3 s and 8 s. Heap at 5,000: Leafer about 100 MB, tldraw up to 835 MB.
- **tldraw drops cards past 4,000 shapes per page** (`maxShapesPerPage`). The real app silently loses cards and marks on big
  boards today; the perf mode lifts it only to measure.
- **Leafer does not meet the pass bar yet.** At 2,000 cards, pan p95 is 117 ms and zoom p95 83 ms against the 16.7 ms bar;
  at 5,000, pan p95 is 167 ms against 33 ms. There is also a 2–3 s stall on the first pan after load, which looks like
  images decoding as they come into view. Dragging one card, painting, and idle all pass.
- **Where the time goes at "fit":** at 5 % zoom, about 1,000 cards are on screen, each drawing a 512 px thumbnail
  shrunk to about 16 px, every frame.

**Verdict:** the "no slower than tldraw" condition passes by a wide margin; the absolute frame-time bar fails for pan and zoom.
Per the plan, try the levers before deciding:
1. A smaller thumbnail (64 px) below about 25 % zoom, and a flat colour block below about 8 %.
2. Decode images off the main thread, before they're needed.
3. Cache frames as bitmaps while the view moves.

Then re-run Auto and do the real-mouse runs.

| Canvas | N | Scenario | Frame ms p50 / p95 / max | Input→frame p95 | Long tasks (max ms) | Heap MB start → end | Notes |
|---|---|---|---|---|---|---|---|
| tldraw | 500 | 1 Open board | – | – | – | – | board 514 ms · rendered 2545 ms · images 2659 ms |
| tldraw | 500 | 2 Fast pan | 116.7 / 200.0 / 666.6 | – | 29 (434) | 69 → 91 | |
| tldraw | 500 | 3 Zoom in/out ×5 | 16.7 / 133.4 / 1199.9 | – | 47 (1033) | 92 → 84 | |
| tldraw | 500 | 4 Drag one card | 83.3 / 100.0 / 183.4 | – | 1 (97) | 86 → 89 | |
| tldraw | 500 | 5 Marquee 300 + drag | 166.6 / 233.3 / 466.6 | – | 74 (293) | 82 → 109 | select 6 ms |
| tldraw | 500 | 8 Idle 60 s, then pan | 16.7 / 17.0 / 1383.1 | – | 37 (1147) | 77 → 74 | |
| Leafer | 500 | 1 Open board | – | – | – | – | board 250 ms · rendered 337 ms · images 3780 ms |
| Leafer | 500 | 2 Fast pan | 16.7 / 33.4 / 49.9 | – | 0 (0) | 46 → 49 | |
| Leafer | 500 | 3 Zoom in/out ×5 | 16.7 / 33.4 / 50.2 | – | 0 (0) | 38 → 36 | |
| Leafer | 500 | 4 Drag one card | 16.7 / 17.0 / 33.4 | – | 0 (0) | 39 → 65 | |
| Leafer | 500 | 5 Marquee 300 + drag | 16.8 / 33.4 / 50.2 | – | 0 (0) | 67 → 50 | select 4 ms |
| Leafer | 500 | 7 Paint 300px soft | 16.7 / 17.0 / 66.7 | – | 1 (89) | 53 → 44 | |
| Leafer | 500 | 8 Idle 60 s, then pan | 16.7 / 17.2 / 50.2 | – | 0 (0) | 44 → 49 | |
| tldraw | 2000 | 1 Open board | – | – | – | – | board 852 ms · rendered 12116 ms · images 16239 ms |
| tldraw | 2000 | 2 Fast pan | 466.7 / 4099.9 / 4099.9 | – | 6 (4152) | 174 → 136 | INVALID: window covered |
| tldraw | 2000 | 2 Fast pan (rerun) | 1883.5 / 3916.5 / 3916.5 | – | 6 (3862) | 130 → 146 | |
| tldraw | 2000 | 3 Zoom in/out ×5 | 33.3 / 550.1 / 2366.7 | – | 65 (2118) | 140 → 174 | INVALID: window covered |
| tldraw | 2000 | 3 Zoom in/out ×5 (rerun) | 83.2 / 1383.3 / 1966.5 | – | 63 (1481) | 149 → 170 | flagged INVALID, but the long tasks match: likely real |
| tldraw | 2000 | 4 Drag one card | 50.0 / 99.5 / 516.8 | – | 40 (787) | 150 → 327 | |
| tldraw | 2000 | 5 Marquee 300 + drag | 100.0 / 166.7 / 300.1 | – | 189 (198) | 341 → 167 | select 11 ms |
| tldraw | 2000 | 8 Idle 60 s, then pan | 16.7 / 17.0 / 3699.9 | – | 10 (3759) | 189 → 150 | |
| Leafer | 2000 | 1 Open board | – | – | – | – | board 2728 ms · rendered 2970 ms · images 14897 ms |
| Leafer | 2000 | 2 Fast pan | 66.7 / 116.7 / 1316.6 | – | 20 (1263) | 56 → 68 | |
| Leafer | 2000 | 3 Zoom in/out ×5 | 33.3 / 83.2 / 149.9 | – | 27 (104) | 72 → 85 | |
| Leafer | 2000 | 4 Drag one card | 16.7 / 33.4 / 133.3 | – | 0 (0) | 55 → 64 | |
| Leafer | 2000 | 5 Marquee 300 + drag | 16.8 / 83.3 / 183.5 | – | 32 (179) | 72 → 83 | select 3 ms |
| Leafer | 2000 | 7 Paint 300px soft | 16.7 / 17.0 / 83.3 | – | 1 (86) | 58 → 69 | |
| Leafer | 2000 | 8 Idle 60 s, then pan | 16.7 / 17.0 / 100.1 | – | 42 (71) | 74 → 62 | |
| tldraw | 5000 | 1 Open board | – | – | – | – | board 1545 ms · rendered 50491 ms · images 59810 ms |
| tldraw | 5000 | 2 Fast pan | 2749.9 / 3683.0 / 3683.0 | – | 5 (3330) | 326 → 350 | rerun: 3150 / 3533 |
| tldraw | 5000 | 3 Zoom in/out ×5 | 383.0 / 2983.3 / 3433.0 | – | 35 (3229) | 257 → 285 | |
| tldraw | 5000 | 4 Drag one card | 133.3 / 983.4 / 5099.8 | – | 30 (3114) | 318 → 399 | |
| tldraw | 5000 | 5 Marquee 300 + drag | 133.3 / 249.9 / 783.3 | – | 131 (574) | 437 → 807 | select 25 ms |
| tldraw | 5000 | 8 Idle 60 s, then pan | 16.7 / 17.0 / 4249.9 | – | 8 (4449) | 835 → 298 | |
| Leafer | 5000 | 1 Open board | – | – | – | – | board 7487 ms · rendered 7949 ms · images 26615 ms |
| Leafer | 5000 | 2 Fast pan | 183.3 / 3099.9 / 3099.9 | – | 16 (3043) | 87 → 83 | first pan after load |
| Leafer | 5000 | 2 Fast pan (rerun) | 100.0 / 166.7 / 466.7 | – | 80 (432) | 107 → 87 | second pan |
| Leafer | 5000 | 3 Zoom in/out ×5 | 50.0 / 99.8 / 133.4 | – | 44 (114) | 90 → 100 | |
| Leafer | 5000 | 4 Drag one card | 16.7 / 33.3 / 83.4 | – | 0 (0) | 107 → 101 | |
| Leafer | 5000 | 5 Marquee 300 + drag | 16.7 / 66.7 / 133.4 | – | 14 (76) | 90 → 95 | select 3 ms |
| Leafer | 5000 | 7 Paint 300px soft | 16.7 / 16.9 / 66.7 | – | 1 (79) | 108 → 109 | |
| Leafer | 5000 | 8 Idle 60 s, then pan | 16.7 / 17.1 / 249.9 | – | 51 (192) | 118 → 98 | |
