# Image cards and asset cards

An inventory of the two picture card kinds as of 2026-10-18 (after Save system step 4), to decide what to merge or drop.
Note and vector cards are out of scope. Paths are under `apps/server/src`, `apps/web/src` and `packages/core/src`.

## What both kinds share

Everything a picture card does works the same on both, because the server gates it on "has an image", not on the kind:

- a version history (branch, rerun, set active, compare), label, description, tags, rating, Approve;
- Edit / Agent edit, Repaint, Variations, marks, Paint layers, Extend / crop, version crop;
- Remove background, Make seamless, Upscale, Vectorize, Make sheet;
- Views (the 4-view turnaround), `model_status`;
- Download, contact sheet, .artex export.

## What only asset cards have

| Feature | Fields | What it does today |
|---|---|---|
| **Source box** | `bbox`, `sheet_image` (falls back to the concept) | The card is a box on another image. With no picture yet (stage LISTED) the board draws the crop; double-click edits the box. Used as the reference for Extract, AI check, match colors and refs. |
| **Extract** | – | Redraw the boxed object as a standalone picture (first version, op `extract`). Re-extract from source later. |
| **Redo / Make solid** | `note`, `fixes` | Redo is a clean-up pass; Make solid redraws "buildable as a 3D model" with the ticked fixes. Marks on an asset go to Make solid instead of a marks edit. |
| **AI check** | `analysis`, `fixes[]`, `analyzed_image` | "Is it buildable as a 3D model": a verdict and up to 6 fixes, shown in the Inspector's Check tab and as the ⚒ count on the label. Runs automatically after every image job when `auto_analyze` is on. |
| **Stage** | `stage` LISTED → SPLIT → REFINED → APPROVED | Derived from the active version's op and Approve; `approved` already exists for every card and `stage === 'APPROVED'` is OR-ed into it. |
| **3D budget** | `polycount`, `size_m`, `detail`, `instances`, `category` | Size, instances and category are only shown. Detail only groups items on asset sheets. |
| **Keep** | `keep` | The Boxes editor's in/out tick; the detect recipe step skips unkept ones; the Layers list dims them. |
| `is_new` | – | Set by the old pipeline importer, read by nothing. |
| `split_image` | – | Remembered for the old pipeline view and the "current only" export. |

### How asset cards are made

1. **Detect objects** on an image card (AI boxes every unique object, "a level concept broken into 3D assets").
2. **Boxes…** editor: draw boxes, the AI names them (describe).
3. **Convert** on an imported image: if the AI says it is "one object modelled as a single 3D game asset", the card switches to kind asset with a polycount, height and category.
4. **Recipes**: Plan assets (an asset list with no pictures), Asset sheets (draw them on sheets, then box them).
5. **Old `_pipeline` import**.

Branching an asset version makes an image card and drops the asset fields.

## Where the 3D assumption is baked in

- **Prompts** (`prompts.ts`): detect, describe, convert, plan, sheet and card-sheet prompts all say "3D game asset" or "level", ask for polycount, height and category (prop / tile / structure / foliage / tool), and tell the AI to ignore UI and characters. Extract asks for a 3/4 isometric object on a flat background; Make solid and the AI check judge "buildable for image-to-3D". Views says "turnaround for 3D modelling".
- **Settings**: Level concept (text, helps detection), Max polycount, Extract model, Refine / Make Solid model, "AI check every new image automatically".
- **UI text**: Buildable, Polycount, Height (m), "object to model", "Same asset family (intact vs broken)", tags placeholder "prop, hero…".
- **Built-in recipes**: "Concept → 3D-ready assets", "Asset sheet → assets".

## Inconsistencies found

- The selection toolbar hides Edit, Repaint and Variations on asset cards, but the ⋯ menu offers them. Views is a toolbar button only on asset cards, but in the menu for every card.
- Every card of every kind stores the full asset defaults (`polycount: 2000`, `stage: 'LISTED'`, `keep`…) in its card file, and image jobs write `stage`, `fixes` and `analysis` onto image cards too.
- A stack created without a kind becomes an asset (the db default, `insertStack` and the text loader).
- The Layers "Has issues" filter counts fixes you turned off; the label badge doesn't.
- The old pipeline API (`GET /project`, `GET /versions`, `POST /patch` with the flat `Asset` type) is still how the web writes asset fields and settings.

## Bug found on the way

Two routes answer `GET /api/p/:pid/export` (`http.ts:252` for .artex, `http.ts:380` for images); the first wins, so the card menu's Download → Images / All versions / Contact sheet now returns the whole project as an .artex.

## Cleanup candidates

1. **One picture kind.** Drop `asset` as a kind; every picture card is an image card. Asset fields become optional and only stored when set.
2. **Source box as an optional property** of any card ("cut from another image"): keeps Detect, Boxes, the imageless placeholder, Extract and Re-extract, without a separate kind.
3. **Drop the stage.** It duplicates Approve plus "has a picture" plus the active version's op.
4. **Drop dead fields:** `is_new`, `split_image`, `instances` (or keep as a note in the description), `size_m` (nothing uses it).
5. **Make the AI check and Make solid purpose-based** instead of 3D-only: Check against what the project is for (3D model reference, game UI, concept art…), "Fix issues" applies the ticked fixes. It could run on any card, and stop running after every edit by default.
6. **3D budget only where 3D is the target:** polycount (and category) shown in a 3D section of the Inspector, used when making 3D models.
7. **Project purpose replaces "Level concept" and Max polycount:** a project brief plus a target (3D assets, 2D game art, UI, concept), which the prompts read instead of assuming a 3D level.
8. **Retire the old pipeline API and importer** once asset fields move to the board patch.
9. **Consistent actions:** one rule for which buttons a picture card gets, the same in the toolbar and the menu.
