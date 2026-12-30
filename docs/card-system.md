# One card system: kinds that hold anything

Plan, 2026-10-19. Goal: a card is a general container. What it holds (an image, a vector document, an animation, a
video, a 3D model, a chat with the agent, or nothing yet) is its **kind**, and the kind decides how the card draws,
what controls it shows on the board, what double-click opens, which tools and actions apply, what the Inspector
shows and how it exports. Adding a kind is one definition in core and one in the web app, not edits across 20 files.

Today (see [card-kinds.md](card-kinds.md) and [card-cleanup.md](card-cleanup.md)) a card is one flat `BoardStack`
with `kind: 'image' | 'note' | 'vector'`, and about 50 inline `s.kind === …` checks decide everything: `card.ts`
draws all kinds in one `__draw`, `LeaferCanvas.tsx:191` dispatches double-click (vector, else crop),
`Controls.tsx` picks the tool strip from paint / vector state, `cardActions` filters by kind and `Inspector.tsx`
branches on it. Versions must be rasters (`addImage` runs sharp); a vector version is a PNG with `params.doc` /
`params.svg` beside it. Agent answers are `note` cards with one stateless question and answer.

---

## 1. The model

### 1.1 The card (every kind)

What every card has, unchanged from today: id, **kind**, label, description, x / y / w / h, frame, hidden, origin,
created, sort, and the data fields final, tags, rating, props, box. The board, frames, selection, Layers, Final,
tags, export finals, undo and the text card files work on this alone, whatever the kind.

Kinds that hold versions (image, vector, animation, video, model) keep the version history as now: branch, rerun,
set active, compare, "from <card>". A chat card holds a thread instead.

### 1.2 Every version has a poster

A version is **a poster plus, for some kinds, its media**:

| Kind | Media (the source) | Poster (a raster, the `file` of the version) |
|---|---|---|
| image | none: the picture is the version | the picture |
| vector | `.leafer.json` doc + `.svg` | the rendered PNG (as now) |
| animation | the sprite sheet PNG + grid (cols, rows, count, fps, loop); an imported GIF is kept as its source | the sheet |
| video | `.mp4` / `.webm` + duration, fps | a frame (picked; the first by default) |
| model | `.glb` + the default camera | a render from that camera |

- The **poster** is what the rest of the app already uses: thumbs and minis, the picture tiers on the board, marks,
  references for AI edits, contact sheets, the Concept. So everything that needs "a
  picture" keeps working for every kind without knowing about it.
- **Media** goes into one field on the version, `media: { type, files, meta }` (a column on `images`, a key in the
  card file), replacing `params.doc` / `params.svg`. Old vector versions are rewritten on open (as `migrateCards`
  does today). Media files are write-once in `images/` like everything else; `.gitattributes` gets `.glb`, `.mp4`,
  `.webm` and `.gif` for LFS.
- **No ffmpeg or 3D on the server.** The browser makes video posters and frames (`<video>` + canvas) and model
  posters (three.js) and uploads them with the version. GIFs are read with sharp (it decodes frames).

### 1.3 Changing kind

A kind is fixed once a card has content, with one exception: an **empty** card becomes whatever is put into it.
Anything that turns content into another kind makes a new card linked to its source ("from <card>"), as Vectorize
does today: Render (model → image), Extract frame (video → image), Extract frames (video → animation), Make sheet,
Trace.

---

## 2. The kind definition

### 2.1 Core (`packages/core/src/kinds.ts`), shared by server and web

```ts
interface KindSpec {
  id: CardKind                  // 'empty' | 'image' | 'vector' | 'animation' | 'video' | 'model' | 'chat'
  label: string                 // "Image", "3D model"…
  versions: boolean             // has a version history (chat and empty don't)
  poster: boolean               // its versions have a poster (→ picture actions, marks, references)
  caps: {
    paint?: boolean             // paint layers
    pictureEdits?: boolean      // AI edits that make a new picture (Edit, Repaint, Adjust, presets, Detect)
    crop?: boolean
    lockRatio?: boolean
    play?: boolean              // has time: in-card play / pause
  }
  imports: string[]             // file types it takes (drop, Import): image/png, image/svg+xml, model/gltf-binary…
  exports: ExportGroup[]        // the Export submenus it offers (Image, Vector, Animation, Video, Model)
}
export const KINDS: Record<CardKind, KindSpec>
```

Shared code asks the spec (`KINDS[s.kind].caps.paint`, `hasPoster(s)`) instead of comparing kind names. Unknown
kinds (a newer file opened in an older Artex) load as empty-with-content-kept, never as image.

### 2.2 Server (`apps/server/src/kinds/<kind>.ts`)

- **import(file)**: make a version from an uploaded file (what `importImages` does for images, generalised; the
  drop and Import routes pick the kind from the file type).
- **addVersion(media, poster)**: write the media and poster files, the `media` field, thumbs from the poster.
- **export(format)**: the files for its Export submenu.
- **AI text for the agent**: what the agent is told about the card (`svgNotes` today for vectors; a grid for an
  animation; a model's size and polycount).

### 2.3 Web (`apps/web/src/kinds/<kind>.tsx`)

```ts
interface KindView {
  icon: LucideIcon                                // label row, Layers, Inspector header
  draw?(card, ctx, tier): void                    // on the board; default: the poster as now
  live?: LiveDraw                                 // drawn every frame while playing (animation, video)
  controls?: FC<{ card }>                         // in-card DOM controls: play / pause, scrubber, frame
  open?: OpenView                                 // what double-click opens (below)
  boardTools?: Partial<Record<Tool, ToolUse>>     // what a board tool does when used on this card closed
  actions?(cards): CardAction[]                   // its own entries for cardActions (toolbar flag as now)
  inspector?: FC<{ stack }>[]                     // its sections in the Inspector's Details tab
}

interface OpenView {                              // a mode, as vector edit is today
  enter(card): void; exit(): void
  overlay?: FC                                    // DOM over the card (crop handles, 3D viewport, timeline)
  tools?: ToolDef[]                               // the tool strip while open
  bar?: FC                                        // the context bar while open
  inspector?: FC; layers?: FC                     // the Inspector and Layers panels while open
  onKey?(e): boolean
}
```

- `card.ts` keeps one `CardElement`, which draws the shared parts (busy, error, selection, block tier, marks clip)
  and calls the kind's `draw` for the content.
- **One open view at a time.** `LeaferCanvas`'s double-click asks the card's kind for `open`; Escape and clicking
  out exit. `Controls.tsx`, `BarContent`, the Inspector and the sidebar ask the open view for their content instead
  of checking paint / vector state. Paint mode, crop and vector edit become open views.
- **Live drawing has a budget.** The board shows posters. An animation plays when it is selected or hovered, or for
  every visible card with *Play all* on (View menu), at most 12 at a time, paused off screen and when the window is
  hidden. A video plays only after its Play button. A model is a poster until opened.
- `cardActions` asks each selected card's kind for its entries, then adds the shared ones (Final, Export,
  Variations for anything with a poster, Delete…). Export collects the `exports` groups the selection has in common.

---

## 3. The kinds

| Kind | Board | In-card controls | Double-click opens | Tools there | Own actions |
|---|---|---|---|---|---|
| **Empty** | a dashed frame with its size (e.g. 1024 × 1024) | – | a picker: Paint, Draw vector, Import… | – | Generate into it, set size / aspect |
| **Image** | the picture | – | Image edit: crop / extend handles and the paint tools | Paint brushes, eraser, fill, layers; Crop | Edit, Repaint, Adjust, Presets, Detect, Boxes, Vectorize, Make animation |
| **Vector** | the rendered artboard | – | Vector edit (as now) | Pen, shapes, text, nodes (as now) | Edit vector card, Export Vector |
| **Animation** | plays the frames | play / pause, frame n / N | Animation edit: grid (cols, rows, offset), fps, loop / ping-pong, timeline scrubber | Paint on the current frame (later) | Make frames consistent, Edit one frame, Export: sheet + JSON, GIF, WebP, frames zip |
| **Video** | the poster; plays after Play | play / pause, scrubber, time | Video view: scrubber, in / out | – | Extract frame (→ image), Extract frames (→ animation), Set poster |
| **3D model** | the poster | – | 3D view: orbit, pan, zoom, reset, lighting presets | – | Render (→ image card from the current camera), Render views (→ 4 image cards), Set poster, Export glb |
| **Chat** | the thread (latest messages) | reply box when selected | the full thread, input focused | – | Ask again, Run the plan it proposes |

### 3.1 Empty card

- **Make one:** a *Card* board tool (drag a rectangle) and *New card* in the board menu, with size presets
  (1:1, 4:3, 16:9, 9:16, and pixels). The card stores its pixel size; resizing keeps it in step.
- **Paint into it:** a paint tool on an empty card makes it an image card with a transparent picture of that size
  (first version op `paint`) and enters Image edit.
- **Draw into it:** the pen or a shape makes it a vector card with an artboard of that size and enters Vector edit.
- **Generate into it:** with an empty card selected, Generate uses its aspect and size and the result fills that
  card (an image, a vector or an animation, by what was asked) instead of a new placeholder. Several empty cards
  selected: one result each.
- **Drop into it:** a file dropped on it becomes its content (the kind from the file type).

### 3.2 Image card

Double-click opens **Image edit**, one mode for what are two today: crop / extend handles on the card and the paint
tools in the strip. Paint layers stay per version as now. Picking a paint tool on a closed image card still enters it.

### 3.3 Vector card

No change in behaviour: its definition wraps the current vector session (`vector/session.ts`) as its open view and
its tools (`cardTools.ts`).

### 3.4 Animation card (sprite sheets and GIFs)

- **Make one:** generate (the image model draws a sheet; the prompt fixes the grid: "4 × 2 equal cells, same
  subject, frames in reading order, transparent background"), *Make animation* on an image card (the card as the
  reference), import a GIF (frames packed into a sheet; the GIF kept as the source) or a sheet PNG (then set the
  grid).
- The grid is per version, so a regenerated or edited sheet can have a different layout. *Detect grid* guesses it
  from the gaps between cells.
- AI edits work on the whole sheet. *Make frames consistent* re-aligns the subject across cells; *Edit one frame*
  edits a cell and puts it back.
- **Export:** sheet PNG + JSON (frame rects, fps; Unity / Godot / Phaser), GIF, animated WebP, frames as PNGs.

### 3.5 Video card

- **Make one:** import `.mp4` / `.webm` (no video model is connected yet; generation comes when one is).
- On the board it is its poster; Play plays it in the card (drawn into the card from a `<video>` element, so it stays
  in the board's order and zoom).
- **Extract frame** makes an image card from the current frame (from <card>, at the video's size). **Extract
  frames** takes the in / out range at a frame rate into an animation card.

### 3.6 3D model card

- **Make one:** import `.glb` / `.gltf`, or **Make 3D model** on an image card (a 3D provider), which lands as a 3D
  model card next to it (from <card>).
- **3D view** (three.js, loaded only when a model is opened): orbit, pan, zoom, reset, a few lighting presets and a
  background (transparent, grey, the project colour).
- **Render** makes an image card from the current camera at the card's size (or a size you pick). **Render views**
  makes the 4-view turnaround as image cards. **Set poster** makes the current view the board picture.
- Properties: polycount, size and materials read from the file.

### 3.7 Chat card (replaces the note card)

- A chat card holds a **thread**: messages `{ role: 'you' | 'agent', text, cards: ids, plan?, created }`. Stored
  in the card file like versions.
- Agent answers go into a chat: an answer preset (AI check) or the agent's answer to a single-card ask adds to the
  chat linked to that card (origin), making one beside it the first time. *Make solid*'s "the card's latest note"
  becomes the latest agent message in that card's chat.
- **Reply** from the box in the card when it is selected, or from the prompt bar with the chat selected: the agent
  gets the thread so far (follow-ups work, which they don't today).
- When the agent proposes a run plan, the message shows it with a Run button.
- A run started from the chat's plan reports back into the thread when it is done: an agent message (`run`: its name)
  whose `cards` are what it made, so the chat is linked to them. A reply shows the agent the card the chat was made
  beside and the latest linked cards (6 pictures in all), and the next run from the chat starts with those same cards:
  keep talking in the same chat about what was just made.
- A message keeps the version each of its cards showed (`images`), and the board sends it with `refs` (that picture, and
  whether the card is still on the canvas). Your message shows them as thumbnails above the bubble; a run's result
  under its line. Click: the card on the canvas; a deleted card's picture full screen with **Put back on the canvas**
  (the card comes back, or, deleted for good, a new card with that picture beside the chat, linked in its place); a
  picture cleared from the project (Free up space): an error.
- **Attachments** on a reply, as in a chat app (`kinds/chatAttach.tsx`): the paperclip in the reply box or the prompt
  bar opens a picker of the board's cards with a picture and its other chats, and cards selected with the chat (select
  it, then Shift-click; with several chats selected the first is replied in) go too. They show as chips over the field
  (× takes one off) and go with the next reply only: its `cards`. The agent sees the attached pictures first (then the
  linked cards, 6 in all), so the chat is linked to them from then on, and reads each attached chat's thread as text
  (the latest 4 attached anywhere in the thread, the end of each, 6000 characters). The thread it reads says what each
  message carried. A sent chat attachment shows as a tile with its title and latest answer (click: the chat; deleted:
  put back).
- A chat's plan can change the cards being talked about: the **Edit** step (prompt, `cards`: ids, empty for the whole
  set, quality) makes a new version of each, not a new card, and the set goes on with the edited cards. The agent is
  told each attached picture's card id and to use Edit when the artist wants that card changed (generate only for
  new, separate pictures).
- **Branch from here** on an agent message: a new chat beside this one with the thread up to that message (same
  links), to take the talk another way and keep this one.
- Old note cards become chat cards with one agent message (title → label).

---

### 3.8 Slide card

- A deck of 16:9 slides the agent writes as a spec from five layouts (cover, hero, grid, variations, versions); Artex
  renders it as one self-contained HTML page. Its poster is slide 1, drawn by sharp from the same layout. See
  [review-pages.md](review-pages.md).
- **Make one:** select picture cards, then *Make slides…* (card menu), the ▾ menu's Make slides, `/slides`, or Agent mode
  (the `make_slides` step). Their variations come along.
- **Change it:** the prompt bar edits the page on show (Slides view, or the page playing in the card) or the whole deck;
  Slides view moves, duplicates and deletes pages and sets the theme and prompts without the AI. Every change is a version.
- **Export → Slides → HTML file** opens in any browser, offline.

## 4. Steps

Each step builds, is checked on a scratch project, is committed and leaves the app working.

### Step 1: the kind registry (no visible change)

- `KINDS` in core and `KindView`s for image, vector and note. Every inline kind check in web and server goes
  through them (`hasPoster`, `caps.*`, the view's `icon`, `draw`, `actions`, `inspector`).
- `card.ts` draws through the kind's `draw`; `cardActions` asks the kinds.
- The version `media` field; vector `params.doc` / `params.svg` move into it (migration on open).

**Done (2026-10-19).** `packages/core/src/kinds.ts` has `CardKind` ('image' | 'vector' | 'note'), `KINDS`, `kindSpec`
(an unknown kind gets `UNKNOWN_KIND` with its own id: no poster, no caps, kept as it is on the server and in card files,
drawn as a plain card with a ? icon), `hasPoster`, `caps`, `kindsWith` and `VersionMedia`. Beyond the plan's fields a
spec has `strip` (the 30-unit label strip in stored heights: `cardH` / `storedH`), `media` (the media type its versions
hold: 'vector' for vector cards, used where code asked "is it a vector card") and the caps `trace` (Vectorize) and
`answers` (holds the agent's answers: presetRun's latest note queries `kindsWith('answers')`). `apps/web/src/kinds/`
has a `KindView` per kind (plus `unknown.tsx`): `icon` / `iconClass`, `look` (frame fill, outline, block colour),
`labelRow`, `draw` (poster kinds draw clipped under the busy dim and error strip; a kind without a poster draws all of
itself), `overlay` (replaces the label row / Busy overlay: the note's text), `actions(s)` → `{ ai, tools }` whose
entries carry `order` to sit among the shared ones (Apply marks 10, Extract 20, Variations 40), `inspector` sections
(top of Details: image's Convert) and `panel` (a whole Inspector: the note's). `cardActions` asks the kind only for
one card; several cards still go by the specs (`hasPoster`, `caps.trace`). Not done here, for step 2: double-click,
the tool strip and the bar still check paint / vector state (`LeaferCanvas`, `Controls.tsx`); "Edit vector card" in the
toolbar and menu asks `VectorController.opens(card)`. Versions have `media` (a column on `images`, a key in the card
file, `addImage({ media })`); `migrateMedia` (project.ts) moves `params.doc` / `params.svg` into
`{ type: 'vector', files: { doc?, svg } }` on open and after outside text changes; `BoardImage` still has `doc` / `svg`
(from media) and now `media`; purge deletes every media file. Branching a vector version still makes an image card
without the media.

### Step 2: open views and tools from the kind

- Double-click, the tool strip, the context bar, the Inspector and Layers come from the open view. Vector edit,
  crop and paint mode become open views; crop and paint merge into **Image edit**.
- The in-card `controls` slot and the live-draw budget (used first in step 5).

**Done (2026-10-19).** `OpenView` (kinds/types.ts) is a kind's double-click: `label` / `hint` / `icon` / `toolbar` (its
entry in the card menu, and the toolbar's when set: "Edit vector card"; Image edit's is "Crop and paint", menu only),
`useCard` / `card` (the card open in it, from the view's own store), `opens`, `enter`, `exit`, `strip` (all its tools for
keys, `useSlots`, `useTool`, `pick`), `bar`, `inspector`, `layers` ({ shown }), `overlay` and `doubleTap` (a double-click
while open; true when used). They act on the board through `BoardCtx` (leafer/boardCtx.ts: app, sync, tools, vector,
paint; `mountedLeafer` is now one). `leafer/openViews.ts` has `OPEN_VIEWS` (from kinds/index), `openView()`,
`useOpenView()` and `openCard(b, card)` (closes another view first). LeaferCanvas's double-click asks the open view, then
the card's kind; the tool strip (Controls.tsx `ToolStrip`, keyed by `strip.id` so each strip remembers its slots), the
context bar, the Inspector, the left sidebar's Layers tab, the selection toolbar (hidden while a view is open), Runs and
tool letters all ask the open view. **Image edit** (kinds/imageEdit.tsx) is Paint mode plus Crop: its state stays
`usePaint.card`, with a new paint sub-tool `crop` (key C) that shows the crop editor over the card (moved out of
LeaferCanvas); double-click opens it on Crop, Paint / B / a press on a picture opens it on the brush, Crop is refused
while the version has paint layers (as before), a box not drawn yet opens with Crop and Hand only, and Done, Esc or a
click off any picture closes it (`PaintController.editable` / `croppable`, `enter(stack, tool)`). **Vector edit**
(kinds/vectorEdit.tsx) wraps the vector session unchanged; VectorInspector and VectorLayers moved there. Not done:
`boardTools` (a board tool used on a closed card still goes through the paint / vector controllers' own checks).
`KindView.controls` (in-card DOM controls, drawn by overlay.tsx for cards big enough and not busy) and `KindView.live`
(`{ auto, plays? }`) exist with no user yet. `leafer/live.ts` is the live-draw budget: `LiveDriver` (made by
LeaferCanvas) runs a rAF loop only while the board has a live kind's card, plays auto kinds when selected, hovered or
with Play all on (card menu on the empty board, shown only when the board has a live card; kept in localStorage), and
non-auto ones after `togglePlay(id, true)`; at most `MAX_LIVE` (12), selected first, none off screen or while the window
is hidden. A playing card has `card.live = { since, now }` (ms) and is re-rendered each frame; its kind's `draw` reads
it. `usePlaying.live` lists the playing ids (`useIsPlaying(id)` for controls). Found on the way (not fixed): a project
whose `.artex/project.db` is gone but whose `.artex/state.json` still matches the text writes the new empty db over the
card files on open (store.ts `TextSync.open`); delete `state.json` too when making a scratch copy.

### Step 3: empty card

The Card tool, New card, paint / draw / drop / generate into it.

**Done (2026-10-19).** Core kind `empty` (no versions, no poster, no label strip; imports images and SVG). Its pixel size
is `data.size` on the server (`StackData.size`) and `BoardStack.size` on the board; `BoardPatch.stacks[].size` sets it
(the card keeps its width and takes the aspect), and a resize patch moves it in step (same pixels per board unit).
Server `emptyCard.ts`: `newEmpty` (POST `/cards/empty`, label 'Card' by default), `fillKind(p, s, kind)` (the in-place
kind change: adds the 30-unit strip back for strip kinds and drops `size`; later kinds filled from an empty card use it),
`paintBlank` (POST `/cards/:id/paint-blank`: a transparent PNG of the size, op 'paint'). `saveVector` accepts an empty
card (it becomes a vector card), `importImages(..., into)` puts the first file into an empty card (named after the file
while the card is still called 'Card'), and `GenerateRequest.into` fills empty cards in place, one result each at the
`ASPECTS` entry nearest each card's size (plain and vector modes; Explore ignores it). Web `kinds/empty.tsx`: the
dashed card with its size, its open view is a picker (Paint, Draw vector, Import file…, Generate…; Esc or a click out
closes; `OpenView.onKey` added for it), toolbar Generate into it / Paint / Draw vector, menu Import file… and Size, and a
whole-Inspector `panel` (W × H, sizes, the four fills). `fillPaint` / `fillVector` / `fillImport` / `fillFile` are
exported for later kinds' pickers. Board: the Card tool (C, in the Frame slot: drag for a card of that shape at 1024 px
on its long side, click for 1024²), New card › sizes in the empty-board menu, the paint tool pressed on an empty card or
B with one selected paints into it, pen / pencil / shapes pressed on one draw into it (`VectorController.fillEmpty`, also
used for an SVG file), a file dropped on one goes into it, and the prompt bar's Generate says "into N cards" with empty
cards selected. `sync.reconcile` updates a card's lock-ratio when its kind changes. Not done: an empty card is not made
undoable (the server makes it), and the Card tool shows no rubber band while dragging (as the Frame tool).

### Step 4: chat card

Threads, reply in the card and from the bar, answers and answer presets add to the linked chat, note cards migrate.

**Done (2026-10-19).** Core kind `chat` replaces `note` (`CardKind` no longer has 'note'); `ChatMessage` { role 'you' |
'agent', text, cards?, plan?, created } and `ChatPlan` { name, steps, maxImages, explanation } in board.ts;
`BoardStack.thread` (chat cards only). The thread is `data.thread` in the card file; the card's `description` stays the
latest agent message, so search and presetRun's `latestNote` / `withNoteText` (Make solid: "Fixes to make (from the chat
…)") keep working through `kindsWith('answers')`. Server `chat.ts` replaces answer.ts: `startAnswer` (same signature)
appends the question and answers in `chatOf(p, anchor)` when the ask is about exactly that one card (AI check, edit-agent
answers, Agent mode about one card), else a new chat beside the anchor / at the view centre; the first answer names the
chat and fits its height (as notes did), later ones don't resize it (it scrolls). `replyInChat` (POST `/cards/:id/reply`)
gives the agent the last 20 messages and the pictures of the cards the chat is linked to (`chatLinks`: its origin and every
card a message was about, up to 6) and lets it return a run plan (`planCatalog()` and `cleanPlan()` now exported from
recipes.ts and used by planFromGoal too). A chat's plan runs on those cards (`startRun({ chat })`, not the board
selection) with the artist's request as input, and the agent is told to render ideas from the chat as one generate step
each, written as changes to the reference; generate steps in a row share the first one's references and the run keeps
all their results. `Project.migrateChats` turns kind 'note' rows
into chats with one agent message, on open and after outside text changes (store.ts load). Web `kinds/chat.tsx` replaces
note.tsx: title bar (Copy latest / Stop), the thread (yours right, the agent's formatted; scrolls when selected), a reply
box at the bottom when selected (Enter sends), a "Run plan: …" chip on a message with a plan (opens the recipe editor via
`useChatPlan`, which the prompt bar watches), double-click (its title bar) selects it and focuses the reply box (an
OpenView whose `card()` is always null), and a whole-Inspector panel with the thread, Copy / Insert and a reply box.
With a chat selected the prompt bar replies in it ("Reply to …", Reply button, per-chat draft). Wording: presets'
Answer mode and run_preset say "in its chat". Left as is: a failed reply keeps your message in the thread (sending it
again repeats it).

### Step 5: animation card

Generate a sheet, Make animation, import GIF / sheet, grid editor, play in card, the edits, exports.

**Done (2026-10-19).** Core kind `animation` (versions, poster = the sheet, strip, media 'animation', caps pictureEdits +
play, imports image/gif, exports image + the new ExportGroup 'animation'). Core `animation.ts`: `AnimGrid` { cols, rows,
count, fps, loop 'loop' | 'pingpong', mx / my margins and gx / gy gaps as fractions of the sheet's width / height, so a
re-sized sheet keeps its grid }, `cleanGrid`, `gridOf(media)`, `frameRect`, `cellSize`, `frameAt(grid, ms)` and
`animMedia(grid, source?)` → `{ type: 'animation', files: { source?: GIF }, meta: grid }`. Server `animation.ts`: GIF
drop (`isAnimatedGif` / `importGif`, also into an empty card; frames packed √n wide, fps from the delays, the GIF kept as
`files.source`), `detectGrid` (runs of non-empty columns / rows split by empty lines → cols, rows and the last filled
cell; equal cells, margins and gaps cleared; it cannot find cells in packed opaque frames such as a GIF's sheet),
`setGrid` (POST `/cards/:id/grid`: changes the version's media meta in place via the new `Project.setMedia`; a setting of
the version, like its crop) and `redetectGrid` (`/detect-grid`), `useAsSheet` (`/as-sheet`: a new animation card from an
image card's picture, sharing its file), the `animation_generate` job (GenerateRequest `animation: { cols, rows }`, also
into empty cards; `sheetPrompt` fixes the grid; `makeAnimation` = `/make-animation` from an image card, with it as the
reference), the `animation_edit` job (`/animation-edit`: 'consistent' redraws the sheet, 'frame' edits one cell and
composites it back) and `exportAnimation` (GET `/animation-export?stacks=&format=sheet|gif|webp|frames`: sheet PNG + JSON
of frame rects / fps / loop, GIF and animated WebP via sharp with ping-pong played out, frames as PNGs; one file alone,
several zipped). `Project.addImage` gives a new version of an animation card the grid of the parent version it was made
from when no media is passed, so every AI edit (edit.ts, presets…) keeps the grid. `layout.versionCardSize(img)` sizes a
card to one cell (used by stackCardSize and edit.ts; later kinds can extend it). The project's LFS patterns now include
images/**/*.gif, .mp4, .webm and .glb (only written when history is turned on). Web `kinds/animation.tsx`: draws the
current frame from the sheet (full picture while playing or when the cell needs it), `live: { auto: true }` (plays when
selected / hovered / Play all, within the step 2 budget), in-card controls (play / pause, frame n / N), the open view
Animation edit (toolbar entry; bar: play, scrubber, fps, loop / ping-pong, Done; Space, ← →, Esc; Inspector: the sheet
with clickable cells, cols / rows / frames / fps / margins / gaps, Detect grid), `useAnimFrame` (a frame shown by hand
while paused), actions Edit… (the prompt bar edits the whole sheet), Make frames consistent, Edit one frame… (a small
dialog, `FrameEditDialog` mounted by LeaferCanvas) and Detect grid, and a Details section with the grid. Image cards got
Make animation (4×1, 4×2, 3×3, 4×4) and Use as sprite sheet; the prompt bar's Output has Animation with those grids
("Generate animation"); Export has an Animation submenu. Not done: paint on a frame (the doc's "later"). Dev only:
`window.leafer.live` is the LiveDriver.

### Step 6: video card

Import, poster, play in card, Extract frame / frames.

**Done (2026-10-19).** Core kind `video` (versions, poster, strip, media 'video', caps play only, imports video/mp4 and
video/webm, exports image + the new ExportGroup 'video'); `VideoMeta` { duration, fps (a guess: 30, the browser does not
tell), w, h, poster?, in?, out? } and `videoMeta(media)` in kinds.ts; the media is `{ type: 'video', files: { video },
meta }`. The project file route now answers byte ranges (206, Accept-Ranges) so a <video> can seek, and knows .gif, .mp4,
.webm, .glb and .gltf types. Server `video.ts`: `importVideo` (POST `/videos`, multipart: file, poster, meta JSON, x / y,
into: an empty card is filled), `setVideoPoster` (POST `/cards/:id/poster`: a new version op 'poster' with the same video
and the new poster; the Inspector calls it "New poster"), `setVideoRange` (`/video-range`: in / out in the version's
media meta, in place), `extractVideoFrame` (`/extract-frame`: a new image card beside it, op 'extract', parent the video
version) and `extractVideoFrames` (`/extract-frames`: a new animation card from a sheet the browser packed), `videoFiles`
(GET `/video-export?stacks=`: the file as imported, several zipped). `runEdit` refuses a video card (its picture is only
the poster) and the prompt bar treats a selected video as a reference, not an edit target. Web `kinds/videoFrames.ts`
(the browser side: `loadVideo` (finds the length of recorded WebMs that have none in their header), `seek`, `frameCanvas`,
`probeVideo` (poster at 0.1 s and the meta), `framesSheet(src, from, to, fps)` (at most `MAX_FRAMES` 64, cells ≤ 384 px,
√n columns)) and `kinds/video.tsx`: one muted, looping <video> per card while it plays or is open (`players`), drawn into
the card each frame by the live budget (`live: { auto: false }`: only after its Play button), the poster otherwise; in-card
controls (play / pause, time); the open view Video view (toolbar entry; bar: play, scrubber, time, In / Out / Clear, Set
poster, Extract frame, 8 / 12 / 24 fps and Extract frames, Done; Space and Esc), the actions Extract frame, Extract frames
› fps and Set poster, a Details section (length, size, fps, poster, range) and Export › Video › Video file. Videos dropped
on the board (or into an empty card, or picked from its Import file…) become video cards. Not done: sound (cards play
muted), a measured frame rate, a video generator (none is connected).

### Step 7: 3D model card

Import glb / gltf, three.js view, Render / Render views / Set poster.

**Done (2026-10-19).** three@0.170.0 (and @types/three@0.170.0) in apps/web, only in the lazy `model3d` chunk. Core kind
`model` (label "3D model": versions, poster, strip, media 'model', no caps, imports model/gltf-binary and
model/gltf+json, exports image + the new ExportGroup 'model'); `ModelCamera` { position, target, fov } and
`ModelMeta` { polycount (triangles), meshes, materials, size [x, y, z], camera?, posterFromSource? } with `modelMeta(media)`
in kinds.ts; the media is `{ type: 'model', files: { model }, meta }`. Server `model.ts`: `importModel` (POST `/models`,
multipart like videos; also into an empty card; the card's properties get polycount, size_m (longest side) and materials
unless already set), `setModelPoster` (`/cards/:id/model-poster`: a new 'poster' version, same model, camera and stats
kept), `renderModelCards` (`/cards/:id/render`: one image card per render, op 'render', from the model card; Render views
sends four labelled front / left / back / right), `modelFiles` (GET `/model-export`). `runEdit`
refuses model cards and the prompt bar edits only kinds with `caps.pictureEdits` or vector media. Web `kinds/model3d.ts` (`loadModel` with stats, `frameCamera` (a 3/4 view fitted to the bounds),
`renderPng` off screen, `sideCameras`, `Viewer` with OrbitControls, Studio / Soft / Dramatic lighting, Lit / Shaded (grey clay) /
Unlit shading, None / Grey / Dark backdrops and a faint floor grid through the pivot, left out of renders) and `kinds/model.tsx`: drop (or Import into an empty card) renders a 1024² poster here and uploads; the
open view 3D view (toolbar entry) puts a WebGL viewport over the card (drag orbits, right-drag pans, wheel zooms, R
resets to the saved camera; it opens where it was last left on that card, kept per machine in localStorage; it opens with the lighting, shading and backdrop its poster was rendered with (`look` in the version meta), and leaving it looking otherwise (camera or any of those) makes that view the poster as on screen without the grid, a new version named View, so the card keeps what you left
`studio.modelView.<card>`) with a bar (Reset, shading, lighting, backdrop, 1K / 2K, Render, Render views, Set poster, Done) and the file's facts in
the Inspector; the menu has Render › 1024 / 2048 and Render views (from the saved camera); Export › Model › Model file.
A card whose poster is still the source picture gets a rendered one (a 'poster' version) the first time it is on screen
large enough (`ModelControls`, once per version per session). A .gltf must be self-contained (embedded buffers and
textures). Not done: .fbx / .obj (the plan's "later").

---

## 5. Decisions (confirmed 2026-10-19)

- **GIFs and sprite sheets are one kind**, Animation: both are frame sequences.
- **Note cards become chat cards.** No plain text card; the board's sticky notes cover your own notes.
- **Image double-click opens Image edit** (crop / extend and paint together).
- **3D formats:** `.glb` / `.gltf` first; `.fbx` / `.obj` later.
