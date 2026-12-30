# Leafer spike

Could LeaferJS replace tldraw as the canvas, so Artex can grow Figma-style vector tools and Photoshop-style painting?
This branch (`spike/leafer`) answers that with a throwaway page next to the real app. Nothing in the app was changed.

Run: `cd apps/web && npx vite` (proxies `/api` to the running studio on 5360), open `http://localhost:5173/spike.html`
(`?p=<project>` picks a project; the default is `demo-project`). The page only reads the board, never writes.

Code: `apps/web/src/spike/` — `board.ts` (cards, frames), `marks.ts`, `vector.ts` (shapes, booleans, node editor),
`paint.ts` (WebGL brush engine), `main.tsx` (React shell and card overlay). About 880 lines.

## What worked

| Area | Result |
|---|---|
| Board | A board of a few dozen cards loads into Leafer in about 20 ms: images, asset crops of the source image, labels, frames, cards inside frames. Select, drag, Shift+select, Ctrl+wheel zoom and Space-pan come from Leafer's editor and `design` viewport. |
| React overlays | Card controls (version arrows, busy toggle, marks count, blend mode) are a React div that follows the selected card through pan, zoom and drag. It re-renders on Leafer's render event. This is how the real card controls would work. |
| Versions | Stepping versions swaps the image, from the real history API. |
| Marks | Pen and arrow marks are drawn into a group inside the card, so they move, scale and clip with it. Each version keeps its own marks layer, saved as Leafer JSON and swapped when the version changes. |
| Booleans | Unite, subtract, intersect and exclude on any selected shapes, using Paper.js as the geometry engine. The result is an ordinary Leafer `Path`. About 25 lines. |
| Node editing | A custom `InnerEditor` registered under Leafer's default `PathEditor` slot, so double-clicking any path opens it in place. It has anchors, bezier handles with mirrored angles, double-click the outline to add a point, Alt+click for corner/smooth, Delete and Esc. About 150 lines. |
| Painting | A WebGL2 brush engine (premultiplied framebuffer) behind a Leafer `Canvas` element inside the card. It has a soft-to-hard brush, eraser and aligned clone brush (Alt+click source; samples the picture and the layer together). The layer clips with the card and blends with the picture through Leafer's `blendMode` (multiply, luminosity, …). |

## What didn't, or needs care

- **The community path editor (`leafer-x-path-editor`) is Leafer 1.x only.** Its peer deps pin 1.1.0, and Leafer is at 2.3. The
  "Points/Shape editor" plugins in the changelog are not on npm. Plan on writing our own editors. The spike shows the
  InnerEditor API makes that reasonable.
- **An inner editor's own double-tap listener also receives the double-tap that opened it**, so it closed itself
  immediately. Fixed by ignoring double-taps in the first 100 ms. It's a small trap, but typical of thin docs.
- **Docs are thin and mostly Chinese.** Most answers came from reading `@leafer-in/editor`'s built source, which is
  readable and unminified. `getPathString(true)`, `syncEventer` / `rectThrough`, and how `openInner` decides were all
  found that way.
- **Paint layer at full image resolution.** The first pointer-down fetches the image and builds the layer, so moves
  during that fetch are lost. A real version would build the layer up front or queue the points. There is no undo for
  paint yet (it needs snapshot tiles).
- **Synthetic drags undershoot slightly** in node editing (the final pointer position is coalesced). With a real mouse this
  is invisible, but the end position should still be applied on drag end.
- **Not measured: performance at scale.** The browser pane was hidden during testing, so frame timings were not reliable.
  Leafer's own benchmark claims (1M shapes) are untested here.
- **Not tried:** text editing on the board, undo/redo across editors, multi-window sync, an export pipeline (Leafer Node
  build), the agent seeing and acting on the canvas.

## Verdict

Every item on the spike list worked on Leafer with modest code, and the extension points (custom elements, InnerEditor,
blend modes, a raster element in the scene) fit the plans for vector and photo tools better than tldraw's per-shape DOM.
The cost is the migration itself, plus writing editors ourselves because there is no ready-made plugin ecosystem for 2.x.
