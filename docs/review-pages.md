# Slide cards: ideation pages the agent makes

Plan, 2026-10-27. **Built 2026-10-27** (steps 1–4). Where the build differs from the plan:

- The page frame in Artex has no `sandbox` attribute: some embedded browsers refuse to load a frame with one. The
  server's `Content-Security-Policy: sandbox allow-scripts; default-src 'none'…` header sandboxes the page anyway (an
  opaque origin, no API, no network, no storage; checked).
- On a `versions` slide, ↑ / ↓ step through the versions (← / → stay for slides).
- A page the text names is found without an AI call ("page 2", "slide 3", "the cover", "the variations page", "the last
  page"). When the text names none, or more than one fits, the edit goes to the whole deck instead of asking; the
  deck path keeps every slide the model does not list as changed exactly as it was (`keepUntouched`), so pages it was
  not asked about cannot change either way. Asking to add, delete, move or duplicate pages always takes the deck path.
- Slides view zooms the board to the card and keeps the prompt bar (`OpenView.promptBar`).

You select some image cards and tell the agent "make me a slide of these". It makes a **slide card**: an interactive
landscape (16:9) page on the board that shows the images, their variations and versions, and (if asked) the prompts.
Further prompts with the card selected change it ("bigger title", "drop the third one", "add the prompts"), each a new
version. Right-click → Export saves it as one `.html` file the reviewer opens in any browser, offline.

Paths are under `apps/server/src`, `apps/web/src` and `packages/core/src`.

## 1. Scope of the first version

**Restricted on purpose, so it always works.** The AI never writes HTML. It writes a small JSON *slide spec* from a fixed
set of layouts; Artex checks it and renders it with one template it owns. Every page is therefore valid, looks like
Artex, fits 16:9 and exports the same way. More layouts, free-form pages and importing outside `.html` files come later
(§6).

In: 16:9 slides (one card holds one or more), the layouts in §2.2, images from the board (current version, chosen
versions, variation cards), optional prompts, edit by prompt, live preview in the card, export as HTML.

Out for now: other aspect ratios, video / 3D inside slides, importing `.html`, the reviewer sending feedback back.

## 2. The slide spec

### 2.1 Shape (`packages/core/src/slides.ts`)

```ts
interface SlideDeck {
  title: string
  theme: 'dark' | 'light'
  showPrompts: boolean          // the viewer's "Prompts" toggle starts on / off
  slides: Slide[]               // 1–12
}

interface Slide {
  id: string                    // stable across versions (s1, s2…): edits aim at it, the viewer's #slide= links use it
  layout: 'cover' | 'hero' | 'grid' | 'variations' | 'versions'
  title?: string                // ≤ 80 chars
  text?: string                 // ≤ 400 chars, plain text, short paragraphs / "- " bullets
  items: SlideItem[]            // per layout limits below
}

interface SlideItem {
  card: string                  // a stack id on this board
  version?: string              // an image id of that card; none: its current version
  caption?: string              // ≤ 120 chars; none: the card's label
}
```

`cleanDeck(raw, board)` drops unknown fields, clamps lengths and counts, and removes items whose card or version is gone
or has no picture. A spec that ends with no slides is an error shown to the user, not a broken card.

### 2.2 Layouts

| Layout | Items | Shows |
|---|---|---|
| `cover` | 0–1 | Big title and text, one image as the background (darkened) |
| `hero` | 1 | One image large on the left, title and notes on the right |
| `grid` | 2–8 | Images in an even grid with captions (2 → 2 × 1, 3 → 3 × 1, 4 → 2 × 2, 5–6 → 3 × 2, 7–8 → 4 × 2) |
| `variations` | 2–6 | The first item large as the *base*, the rest as a row of variations; click one to swap it into the large spot |
| `versions` | 1 card | One card's versions: large view with a version strip; ← / → steps, *Current* is marked |

### 2.3 What the viewer does (same in Artex and in the exported file)

- ← / → or the edge arrows move between slides; dots at the bottom; `F` full screen.
- Click an image: it opens large (lightbox), with its caption and, when prompts are on, its prompt.
- **Prompts** toggle (top right): shows each image's prompt under its caption.
- `variations` and `versions` layouts switch the large image in place.
- No network: pictures embedded as WebP data URLs (longest side 1600, quality 88), inline CSS and JS, no CDN, no web fonts.
  Tokens copied by value from `docs/design-system.md`.

## 3. How the agent makes and changes it

### 3.1 Make (`slides.ts` on the server)

1. **Gather** from the selection: each card's current version, label and prompt; with *variations* on, cards whose
   `origin` is a selected card; with *versions* on, each card's versions. Capped at 24 pictures.
2. **Ask** the chat model (`askJson`, the thumbnails attached, 256 px) with the user's text, the list of available
   pictures (`{ card, version, label, prompt, op, w, h }`) and the layout table. It returns a `SlideDeck`.
3. **Clean** it (`cleanDeck`), **render** the HTML (`renderDeck(p, deck)`), draw the **poster** (slide 1, §4.2), and add a
   version to a new slide card placed beside the selection.

Entry points:
- **Agent mode** in the prompt bar: a new recipe step `make_slides` in `recipes.ts` (`works_on: images`, params:
  `title`, `brief`, `variations`, `versions`, `prompts`), described to the planner so "make a slide / page / deck /
  presentation of these for review" plans it. Plans can put a `variations` step before it ("make 3 variations of each and
  put them on a slide").
- **Right-click a selection → Make slides…**: the prompt bar opens in Slides mode with the selection as references.

### 3.2 Change

With a slide card selected, the prompt bar's Edit sends the text to `POST /api/p/:pid/slides/edit`
(`{ stack, text, page?, refs }`). The model gets the current spec, the instruction and the same picture list (so "add
the blue one" can pick a board card). The result is cleaned, rendered and added as a new version (op `edit`, the
instruction as its prompt). Older versions stay; Set active goes back.

Cards selected together with the slide card are offered as new pictures ("add these").

### 3.3 Editing one page

An edit can aim at one page, and then only that page changes:

- **Which page**:
  - The page you are looking at: the one shown in Slides view or in the playing card. The prompt bar shows it as a chip
    ("Page 2 · variations", × to clear it, so the edit goes to the whole deck).
  - Or a page the text names: "on page 3…", "the variations page…", "the cover…". A cheap first call resolves it to a
    slide id. If more than one fits, the edit stops and asks which one, with the candidates as chips.
- **What the model returns**: for a page edit, one `Slide`, not the whole deck. The server swaps it in by id and keeps
  every other slide exactly as it was, so a page edit can never disturb the rest. Its `id` is forced back to the target's.
- **Deck-level page operations** use the whole-deck path but are checked: "add a page after 2 with…", "delete page 4",
  "move the cover to the end", "duplicate page 2 and make it light". Pages that aren't named must come back unchanged
  (compared by id). If they don't, the server keeps the old copies.
- The version's prompt records the target ("Page 2: bigger title"), and the version strip shows it.
- **Pages without the AI**, in Slides view: the slide thumbnail rail can drag to reorder, delete, and duplicate. Each is
  a new version.

## 4. The slide card (new kind `slides`)

### 4.1 Core (`kinds.ts`)

```ts
slides: {
  id: 'slides', label: 'Slides', versions: true, poster: true, strip: true, media: 'slides',
  caps: { play: true, lockRatio: true },
  imports: [],
  exports: ['image', 'slides'],
}
```

A version's media: `{ type: 'slides', files: { deck: 'slides/<id>.json', html: 'slides/<id>.html' }, meta: { slides, pictures } }`.
`ExportGroup` gains `'slides'`. The card is 16:9 (plus the label strip).

### 4.2 Server

- The poster is slide 1 drawn by sharp from the spec. The layouts are fixed, so the server knows where every picture and
  title goes. No browser is needed. Thumbs, the Layers list, contact sheets and references work as for any picture.
- `GET /api/p/:pid/slides/:image` serves the HTML with
  `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'`.
  The page can't reach the Artex API or navigate the app.
- Export: `GET /api/p/:pid/slides-export?stacks=…` gives the HTML (several cards: a zip), named after the card label.

### 4.3 Web (`kinds/slides.tsx`)

- **On the board**: the poster, like every card.
- **Play** (the card's play button, or `Space` with it selected): the card's `overlay` puts a live
  `<iframe sandbox="allow-scripts">` over it, scaled to the card, while it is selected and big enough on screen. Esc or a
  click on the board puts the poster back.
- **Double-click → Slides view**: the deck full-size with slide thumbnails down the side (reorder, delete, duplicate), and
  the prompt field for edits, aimed at the page on show (§3.3). The live page tells the card which slide it is on
  (`postMessage`, the only message it sends), so the playing card targets the right page too.
- **Card menu → Export → Slides → HTML file** (and *Image* still gives the poster PNG).
- **Inspector**: slide count, pictures used (click: fly to that card), theme and the Prompts default as quick toggles.
  These toggles change the spec directly, as a new version, with no AI call.

### 4.4 UI rules (CLAUDE.md)

The menu items, Slides mode chip in the prompt bar, Inspector toggles and Slides view use existing catalogue patterns
(menu items, `Segmented`, the video view's header and toolbar). Anything without a pattern (the slide thumbnail rail) is
added to `design/main.tsx` first. `lint:ui` must pass. The page template is not `apps/web` code; it copies the tokens.

## 5. Steps

1. **Spec, template and renderer**: `slides.ts` in core (types, `cleanDeck`), the HTML template with the five layouts and
   the viewer, `renderDeck`, the sharp poster. Done when hand-written specs from demo-project cards render, open
   offline in a browser and every layout works at 1280 × 720 and full screen.
2. **Slide card kind**: core spec, versions with deck + html, serving with the sandbox CSP, Export → Slides → HTML file.
3. **Agent make and edit**: the gather + ask + clean path, `make_slides` recipe step, Make slides… menu item, Edit on a
   slide card, page edits (§3.3). Done when "make a slide of these 4 with their variations and the prompts" and three
   follow-up edits each give a working version, and "on page 2, make the title bigger" changes page 2 only (every other
   slide identical to the version before).
4. **Live in the card and Slides view**: Play overlay, Slides view, Inspector toggles.

Each step is tested on a scratch project on port 5371, with the page opened in the browser pane.

## 6. Later

- More layouts (before / after wipe, mood board, text-only, 4:3 / portrait).
- Free-form pages: the AI writes the HTML itself, still in the sandbox.
- Import any `.html` as a card (the same kind with a `source: 'import'` version and a browser-taken poster).
- Reviewer feedback: stars or picks in the page that come back to Artex as a short text to paste.
- Video and 3D model items (embedded mp4; a bundled model viewer).
