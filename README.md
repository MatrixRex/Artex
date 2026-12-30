# Artex

A standalone app for concept art, reference images and 3D-ready asset images made with the AI providers you connect.
Images can be turned into 3D models through a connected 3D provider.

## Install

```
pnpm install
pnpm shortcut
```

This builds the app and puts **Artex** on the Desktop and in the Start menu. It is an Electron app (`apps/desktop`) run
straight from this repo, so `pnpm build` updates it.
- Clicking it starts the local server hidden and opens the studio in its own window, with native file and folder dialogs.
- Another click (or a double-clicked `.artex` file) opens a window on the running one.
- When the window is closed and no jobs are left, the server stops and the app quits.
- A new server build (`pnpm build`) restarts the server once no jobs are running; the window reconnects by itself.

Run `pnpm shortcut` again after pulling changes. If Electron's binary is missing after `pnpm install`, run
`node apps/desktop/node_modules/electron/install.js`.

### Share it

Installers for Windows (x64) and Mac (Apple silicon, see [docs/install-mac.md](docs/install-mac.md)) are published as
[releases of this repository](https://github.com/MatrixRex/Artex/releases/latest).

```
pnpm release          # next patch version: 1.2.3 -> 1.2.4
pnpm release minor    # 1.2.3 -> 1.3.0
pnpm release major    # 1.2.3 -> 2.0.0
pnpm release --required   # also makes this version required (see Updates)
pnpm package          # a local build of the current version, for testing
```

`pnpm release` runs on `main` with everything committed and the changes written under **Next** in
[RELEASE_NOTES.md](RELEASE_NOTES.md). It writes the new version everywhere, commits it ("Artex 1.2.4"), tags it
`v1.2.4` and pushes both; GitHub Actions builds the installers and publishes the release
(see [docs/deployment-plan.md](docs/deployment-plan.md)). `pnpm package` makes the installer for the platform it runs
on in `release/Artex-<version>/`, without bumping or tagging. An installer carries Electron, the server, the interface
and the native modules, so the people who use it need no Node, pnpm or git.

It is not code signed: Windows may warn once on the first install (More info → Run anyway). Installing
needs no admin rights. It puts the app in `%LOCALAPPDATA%\Programs\Artex`, adds the Desktop and Start menu shortcuts, opens
`.artex` files and appears in Settings → Apps. It replaces an install made by the earlier zip/PowerShell installer.
Projects stay in `%USERPROFILE%\AssetStudio`. Windows x64 only; recipients connect their own AI provider and need Git for
Windows with Git LFS for version history.

#### Updates

Release builds look for updates in this repository's newest release. They check on start and every four hours,
download the new version in the background and ask to restart once no jobs are running (or install it the next time
they quit). On Windows, updates are downloaded inside the app, so Windows doesn't warn about them.
- A release made with `--required` carries `min-version.json` (`{"min": "1.4.0"}`). An app older than that installs
  the update before it starts, and stops when the update cannot be downloaded. An app that cannot reach the feed starts
  as usual.
- A local build does not update itself unless `ARTEX_UPDATE_URL` (an http address) is set when it is packaged; then
  copy the files in `release/Artex-<version>/` (`latest.yml` last) to that address. Only use a place that only you can
  write to: the check is a hash from `latest.yml`, there is no signature.
- To try a packaged build on a development machine, set `ARTEX_UPDATE_DRY_RUN=1` (check and log, never install), and
  `ASSET_STUDIO_HOME` / `ASSET_STUDIO_PORT` to a scratch folder and port. An update that does install replaces the
  Desktop and Start menu shortcuts.

**AI providers:** Artex has no built-in AI. Open **Settings → AI providers** (or **Set up AI…** in the warning across the
top of the window) and, under **Connect**, press **Sign in with ChatGPT**, **Sign in to Claude Code**, **Sign in to
Antigravity** or **Connect OpenCode**, or paste an API key. Artex finds the tool (and offers to run the provider's installer
when it is missing), runs its own sign-in, checks the connection, turns it on and gives it the jobs nothing does yet. That
check calls no model: it looks at the sign-in and the model list. **Test responses** under the connection's **Edit…** is
optional: it makes small real calls (and a test picture), using your plan or credits, to see what answers. Switch account and Sign out are under the connection's **Edit…**, and sign that tool out everywhere on the
computer. OpenCode's own sign-in stays in a terminal (`opencode auth login`).

By hand: edit a connection, or **Add connection** for any OpenAI-compatible server, give it a key, **Save and test**, then
choose the model for Text, Vision, Image and Image editing. A server needs the
Responses API (`/responses`, with the `image_generation` tool for pictures; the Images API is used as a fallback).
Keys are encrypted in `secrets.json` under a key kept in the OS keychain, and are only sent to their own server;
without a keychain, name an environment variable instead.

Any other HTTP API can be a connection (**Add API**): the request, the polling and where the result is are settings, with
Anthropic, Gemini and Meshy presets. 3D models come from the Meshy connection (off until it has a key and passes its test)
or any connection set for the 3D model job. An MCP server, over stdio or HTTP, can be added or pasted from another app's
`mcpServers` settings (**Add MCP server**, **Paste MCP config**); pasted ones arrive off. Its tools can do the jobs above, and
chat can use them: each tool is Never (the default), Ask or Always. A stdio server or a command runs with your rights, so
read the command before you turn it on.

**Help with errors**: when a connection's call fails and a Text model is set up, Artex asks that model about the error by
itself (once per error, which uses your plan or credits) and shows what it says: what went wrong, other ways to solve it,
and, for an MCP server, a tool that would fix it. A tool runs only as its permission allows: **Ask** on your click,
**Always** by itself once per error, **Never** not at all until you allow it.

**Add from a link** sets an MCP server up from its GitHub repository or instruction page. Your Text model reads it and
writes a plan; Artex shows every command and runs nothing until you approve, installs into the library's `tools/` folder
without a shell, then shows which tool does which job before turning it on. The code it installs is somebody else's and
runs with your rights. A step only you can do, such as signing in, runs from Artex with a click (what it opens stays
open) or is copied as one command with full paths. **Copy prompt** gives the same job to an outside coding agent, which hands the result back with
`artex mcp add` or **Paste MCP config**.

A command-line tool can be a connection too: the Codex CLI, Claude Code, Antigravity and OpenCode presets use the sign-in
you already have (that provider's terms and plan limits apply), and **Add CLI** takes any other program. Artex runs it once
per request, without a shell, in an empty folder, without your other API keys.
Where a tool can't do a mask or a transparent background, Artex approximates it and marks the result **Approximate**.

## The window

| Area | What it does |
|---|---|
| **Canvas** (middle) | Endless board: pan, zoom, frames, drag-drop or paste images. Every card is a *stack* of versions. Draw on cards with the pen, arrow or text tools to annotate them. |
| **Layers / Library** (left) | **Layers:** frames and cards, with search over labels, prompts and tags, and kind/status filters; click to fly there. **Library:** styles, snippets, action prompts and recipes. |
| **Inspector** (right) | Whatever is selected: versions tree, edit tools, asset pipeline, variations, Make 3D model, download. With nothing selected: recipe runs. |
| **Prompt bar** (bottom) | Prompt with the selected cards as references, stacked styles, ×1–16, aspect, quality, model, transparent background. **Enhance** rewrites your prompt, **Explore** makes N *different* directions, **Agent** plans a whole run from a goal, **Variations** (the ▾ beside Edit or Generate, `Shift+G`) makes takes on the selected card(s) that change what you name (hint chips: different color, different pose…; blank: the AI picks). **Make animation** (an image card's *Make animation…*, the same ▾ menus, or type `/animate`) is a mode that stays on until you leave it: the text says what the selected image card does (walk cycle, attack…; hint chips offer moves) and each becomes a new animation card; with nothing selected it draws a new animation from the text. **Make slides** (a picture card's *Make slides…*, the ▾ menu, or `/slides`) makes a slide card: a 16:9 ideation page of the selected cards and their variations for review; the text says what it is for. With a slide card selected the bar edits it: the whole deck, or the page on show in Slides view (double-click). Export → Slides → HTML file gives one page that opens in any browser, offline. |

## Making things

- **Generate:** type a prompt and press `Ctrl+Enter`. Several images land in a new frame; placeholders fill in
  as they finish. Jobs run in parallel; the limit starts at 5 and rises while the provider keeps up.
- **Edit** (every result is a new version of the card; nothing is overwritten):
  - *Text edit:* select the card and type the instruction in the prompt bar.
  - *Marks:* draw or write on the card with the Annotate tools (the card you draw on gets selected), then Edit: the
    marks go with the edit and the AI follows them.
  - *Masked edit:* brush a region and say what it becomes. It's a native mask edit, pasted back so the rest
    stays pixel-identical.
  - *Extend:* outpaint new border.
  - *Crop.*
  - *Remove BG.*
  - *Upscale 2×:* a resample, not an AI upscale.
- **Vector cards:** draw with the **Pen** (`P`: click for corners, drag for curves, click the first point to close) or
  the **Pencil** (`Shift+P`: freehand, smoothed into curves). On the empty board the first path makes a new vector
  card; right-click the board for an empty one. Double-click a vector card to open it and add paths; double-click a
  path (or select it and press `Enter`) to edit its points: drag points and handles, marquee or lasso (`Q`) select,
  scale or rotate selected points with their box, `Ctrl`+drag to bend, double-click the outline to add a point, Join
  and Split, and handle mirroring (free, angle, angle and length). `Esc` closes the card and saves a new version (an
  SVG, the editable document, and a picture for references). Paths take the colour and thickness from the
  draw controls.
  - **Shapes** in an open card (its toolbar, or `R`, `O`, `L`, `Shift+L`): rectangle, ellipse, polygon, star, line and
    arrow. Drag to draw (`Shift` keeps the proportions, `Alt` draws from the centre; a click makes a 100 × 100 one).
    They stay shapes until you edit their points: the panel under the toolbar sets sides, points and inner ratio, the
    ellipse's start, sweep and hole (arcs and donuts), corner radius and corner smoothing, and the caps of lines and
    open paths (arrowheads). In point editing, **Radius** rounds just the selected corners.
  - **Fill and stroke:** the panel's Fill row sets solid, linear, radial, angular or diamond gradients (stops with
    colour, opacity and place; angle, centre, size or turn), an image (Fill, Fit or Stretch; picked from disk and kept
    in the card) or a pattern (dots, stripes, grid, checker in a colour, or an image tile, with a scale), plus opacity
    and a blend mode. The Stroke row sets solid or gradient strokes, width, inside, centre or outside, ends, joins and
    dashes. A boolean group has its own fill and stroke. Each change is one undo step; the saved SVG and picture match
    the card.
  - **Effects:** the panel's Effects row adds drop and inner shadows (x, y, blur, spread, colour, blend mode; a drop
    shadow can be cut out behind the shape), layer blur, background blur (what is under the shape, blurred), progressive
    blur (from sharp to blurred along an angle), noise (mono, duo or multi-colour grains) and texture (rough, grainy
    edges). Each has an eye to hide it and × to remove it; they show in the saved SVG and picture too.
  - **Layers and arranging:** while a card is open its layers show on the right (click to select, double-click to
    rename, eye to hide, lock, drag to reorder or into a group). `Ctrl+G` groups and `Ctrl+Shift+G` ungroups;
    `Ctrl+Alt+M` (or Mask in the panel) makes the bottom selected item a mask for the others (alpha, vector outline or
    luminance). The panel aligns (one item: to the artboard), distributes, and sets opacity. Items can be turned; drag
    the small cross to move the rotation origin (double-click centres it). The toolbar's snapping switches: snap to
    points, smart guides (pink lines) and the pixel grid.
  - **Booleans:** select two or more and pick Union, Subtract, Intersect or Exclude (`Ctrl+Alt+U/S/I/X`). The group
    stays live: double-click it to pick and move or edit its shapes, and the result follows. **Flatten** (`Ctrl+E`)
    makes one plain path, **Ungroup** (`Ctrl+Shift+G`) gives the shapes back.
  - **Region tools** work on the closed areas where outlines cross (open lines count too). **Shape builder**
    (`Shift+S`): drag across areas to merge them into one shape (the shapes they came from lose that part), or hold
    `Alt` to rub areas out; it works on the selected paths, or all of them. **Paint bucket** (`K` in the point editor): click a
    closed area to fill it with the draw colour. **Cut** (`X`): drag a line across paths; filled shapes fall into
    pieces, outlines are split (`Shift` keeps the line at 45° steps). **Path eraser** (`Shift+E`, size in the
    toolbar): rub out parts of paths. Each is one undo step.
  - **Outline stroke** (`Ctrl+Alt+O`, or Outline in the panel): a stroke becomes a filled shape of its own, with its
    joins, ends, dashes, inside or outside alignment and arrowheads, filled with the stroke's colour or gradient. A
    shape with a fill keeps it under the new outline.
  - **Import and export:** drop an .svg file on an open card to add its paths there (or use Import in the card's
    toolbar), or on the board to make a new vector card of it (right-click the board: Import SVG…). Fills, strokes,
    gradients, groups, transforms, clip paths and masks come in; text and filters don't yet (a notice says what was
    left out). Export a card as SVG, PNG (0.5–4×) or PDF from its right-click menu or the Export button in its toolbar;
    the PDF is vector unless the card uses effects, blend modes, alpha masks or see-through gradients, then it's a
    picture.
  - **Text on a path:** select one path and pick **Text on path**. The panel sets the text, font, size, bold and
    italic, letter spacing, where it starts along the path (Offset, with Start, Centre or End alignment), which side
    it runs on, a baseline shift and its colour; edit the path's points (double-click into it) and the text follows.
    **Detach** gives the path back.
  - **Repeats:** select one item and pick a Repeat (Linear or Radial). Linear sets the count, the gap and the
    direction; radial the count, the radius, how far round they go and whether the copies turn. The copies follow the
    item (double-click into the repeat to edit it); **Flatten** makes one path of them all, **Ungroup** separate items.
- **Paint:** the **Paint** tool (`B`) paints straight onto a card's picture, on paint layers of the version it shows
  (a first layer is made when you start). Next to the tool strip: brush, eraser, clone and healing (`Alt`+click the
  source, then paint; the offset stays for the next strokes; healing matches what it copies to the colour around where
  it lands), smudge (flow is the strength), fill (the area of similar colour around the click, with a tolerance), and
  the lasso and mask brush, which make a selection that limits all the others (`Shift` adds, `Alt` takes away; the
  rest of the picture is tinted; the Inspector fills, inverts or clears it). Then the brush presets (soft, hard, airbrush, textured), colour,
  size (`[` `]`), hardness, opacity (a stroke never goes past it, however often it crosses itself) and flow (below
  100% a stroke builds up where it goes over itself, up to the opacity). A pen's pressure can drive the size and the
  opacity. *Brush shape* has the tip (round, chalk, bristle), spacing, smoothing (the brush trails the pointer and
  catches up when you let go), roundness, angle, and jitter for size, angle, scatter and opacity. The brush is
  remembered. The Inspector's **Paint layers** list adds, picks, hides, renames
  (double-click), reorders and deletes layers, with each layer's opacity and blend mode (multiply, screen, overlay,
  colour dodge, luminosity and the rest). Layers are saved as you go; another version of the card has its own.
  **Apply paint** flattens the visible layers into a new version that matches what the board shows (the layers stay
  on the version they were painted on). `Ctrl+Z` undoes strokes and layer changes along with the rest of the board (a
  dragged opacity slider is one step). With the AI: **Render paint with AI…** sends the picture with the visible paint on it (the way an
  edit with marks does), and the AI redraws the painted parts as finished art in the picture's style, keeping their
  shapes and colours. An optional note says what was painted. Unlike Masked edit, the rest of the picture is only asked
  to stay the same.
- **History:** the versions tree in the Inspector. Make any version current, **Compare** (slider or side by
  side), **Branch** (start a new card from a version) or **Run again** with the same prompt and settings.
- **Presets** (Library):
  - *Styles* are art direction, with an avoid list and defaults such as aspect and background. They stack on a
    prompt.
  - *Snippets* insert text (type `/` in the prompt).
  - *Actions* are the prompts behind Extract, Redo, Make Solid and the AI check. You can edit them, and Reset
    restores the original.

## 3D assets

1. Select an image (a concept, a sheet, any card), then **Break into assets → Detect objects**. Or use
   **Boxes…** to adjust boxes and draw ones the AI missed.
2. Asset cards appear in a "· assets" frame next to the source. Select one or several:
   - **Extract** isolates each asset. The AI check runs on each new image.
   - **Make Solid** applies the AI fixes, your instructions and your canvas marks. **Redo** is a clean-up pass.
3. **Mark final** (✓ or `Shift+A`), then export the pictures or pick **Make 3D model** (it needs a 3D connection).
   The model lands beside its image card.

## Automation

- **Recipes** (Library → Recipes) are chains of steps that run on their own, over a set of cards:
  - **Concept → 3D-ready assets:** detect, extract, Make Solid until clean, approve the clean ones.
  - **Explore a brief:** 8 directions, scored, the best 3 get variations, collected in a frame.
  - **Style sweep:** every selected image redrawn in every style.
  - **Asset sheet → assets:** plan the asset list, draw it on sheets, extract and check each asset.
  - **Re-render:** pictures that went soft over many edits are drawn fresh as a new version (the current picture
    for the design, the original for detail), checked against the picture they had, and redone if the design
    drifted. Also on a card's **Adjust › Re-render**, and in the menu of several selected cards.

  Edit steps or make your own; text settings can use `{{input}}`.
  - **Generate** can make new cards or **a new version of each card** in the set, with the set's pictures, the
    run's starting pictures or none as references, and optionally each card's original too.
  - **Check, redo the misses** checks each card against a goal and a reference (the picture before the last step,
    at the run's start, or the original). A miss is made again the way it was made, with what was wrong added, up
    to its retries; a card that never passes keeps its best try.
- **Every run has an image budget.** An **Ask me** step pauses the run with a pick-the-best card over the
  canvas. Runs, their logs and Stop are in the Inspector when nothing is selected.
- **Agent:** switch the prompt bar to *Agent*, describe a goal (for example "12 garden props for a cottage,
  3D-ready, under 3k tris"), and press **Plan**. Check or edit the steps, then **Run**, or save them as a recipe.

## From agents and the terminal

`pnpm shortcut` also installs the `artex` command and a skill that tells agents about it. It talks to the running
Artex, so what it adds shows up on the board.

```
artex projects                      # list projects
artex new <name>                    # make one
artex add <project> <file...>       # add images, one card each
artex cards <project> [--final]     # cards and their picture files; --final: the ones you marked final
artex mcp add <file.json | ->       # add MCP servers ({"mcpServers": …}), turned off until you check them
```

## Shortcuts

`?` shows them all. The main ones:

| Key | Action |
|---|---|
| `Ctrl+K` | Focus the prompt bar |
| `Ctrl+Enter` | Generate |
| `Shift+A` | Approve / unapprove |
| `Shift+E` | Focus the Edit box |
| `Shift+R` | Run again |
| `Shift+X` | Download as zip |

Canvas tools use the usual whiteboard keys (V, H, D, A, T, N, R, F, E; Shift+1 fits everything). B is the paint tool ([ and ] size the brush). P is the vector pen and Shift+P the pencil; in an open vector card R, O and A draw vector shapes, L a line and Shift+L an arrow, and Shift+S, X and E are the shape builder, cut and path eraser, and K in the point editor is the paint bucket; Ctrl+Alt+O outlines strokes.

## Where things are stored

`~/AssetStudio/` (set `ASSET_STUDIO_HOME` to move it):

| Path | What |
|---|---|
| `library.db` | Settings, AI connections and roles, presets, recipes and runs, the job queue, daily usage |
| `secrets.json` | API keys, encrypted (the key that opens them is in the OS keychain) |
| `tools/` | MCP servers added from a link, one folder each |
| `projects/<id>/project.db` | Cards, image history and frames of one project |
| `projects/<id>/images/`, `thumbs/` | Every image made or imported (never modified), and 512 px thumbnails |
| `projects/<id>/paint/` | Paint layers (PNG, at the picture's size), replaced as they are painted |
| `server.log` | Log of the server (and what it printed before it could open its log) |

- **Purge:** Settings → Storage frees images nothing uses any more. It asks first.

## Develop

```
pnpm dev         # server on :5360 (tsx watch) + Vite on :5173 (open this one)
pnpm build       # apps/web/dist + apps/server/dist/server.mjs
pnpm start       # the built app in Electron, as the shortcut runs it
pnpm typecheck
pnpm --filter @studio/server check:ai   # AI connections against local stub servers and a fake CLI
```

| Folder | What |
|---|---|
| `apps/web` | React 19 + LeaferJS UI: `leafer/` (canvas, sync, marks, vector tools), `panels/`, `studio/` (shell, store, runs, shortcuts, prompt bar, card actions), `components/` |
| `apps/server` | Hono API + WebSocket. `queue.ts` (persistent adaptive job queue), `jobs.ts` (asset pipeline), `gen.ts` (generate / explore / variations), `edit.ts`, `recipes.ts` (runner + agent planning), `layout.ts`, `export.ts`, `ai/` (connections, keys, roles, drivers) |
| `packages/core` | Shared types, prompt templates, presets, recipe steps |

The server listens on 127.0.0.1:5360 only. It rejects requests addressed to any other host name, and every
write needs an `X-Studio: 1` header, so other web pages can't drive it.

## License

Copyright (C) 2026 MatrixRex. Artex is free software under the GNU Affero General Public License, version 3
(AGPL-3.0-only). See [LICENSE](LICENSE).
