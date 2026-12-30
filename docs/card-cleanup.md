# One picture card: the card cleanup

Plan, 2026-10-18. The inventory behind it is [card-kinds.md](card-kinds.md). Goal: the asset card was built for
one job (a level concept turned into 3D models); Artex also does game UI and concept art, so the special kind,
its stages and its 3D-only fields go, and what was useful in them becomes general.

## Decisions (confirmed 2026-10-18)

- **One picture card.** Kind `asset` is gone; every picture card is an image card. Vector and note cards stay.
- **No stages.** The only status you set is **Final**: a badge on image and vector cards, used to pick cards for a
  batch export. It replaces Approve.
- **Where a picture came from is a link.** An extracted picture's first version links to the card it was cut from
  (its parent image is already recorded). Later versions don't need it.
- **AI check and Make solid become prompt presets** like the others. The check's result is a note beside the
  card, as any agent answer. Make solid is an edit that follows the latest check note on that card.
- **3D details are optional properties.** Polycount, size, category and any other you add; removable. A
  **3D metadata** preset asks the agent to fill them in.
- **Toolbar and menu offer the same actions** under the same rules.
- **Export is the master action**, with submenus: **Image** (plain files, with a format), **Vector** (SVG / PNG / PDF with scale and
  the other vector options).

## Steps

Each step builds, is checked on a scratch project, is committed, and leaves the app working.

### Step 1: one picture card, Final, no stages (data)

- **Core and server:** kind `asset` loads as `image` (card files, db rebuild, `insertStack` and the db default
  all become `image`). `p.stacks({kind:'asset'})` callers are rewritten for "has a source box" or removed.
- **The card's data shrinks** to what it uses, and is only stored when set (no defaults written into every
  card file, including notes and vectors):
  - `final` (true/false). Read from old `approved` or `stage === 'APPROVED'`.
  - `box`: the source box, `{ image, rect }` (old `sheet_image` + `bbox`, the concept when `sheet_image` was
    empty). Kept so Detect, Boxes, the not-yet-extracted card and Extract / Re-extract still work.
  - `props`: optional properties, e.g. `{ polycount: 1800, size_m: 0.6, category: 'prop' }`. Old asset cards
    keep their polycount, size and category; image cards drop the defaults.
  - Gone: `stage`, `keep` (a box you don't want is deleted), `is_new`, `split_image`, `instances` (moved into the
    description when above 1), `detail`, `note`, `analysis`, `fixes`, `analyzed_image`.
- **Stage logic removed** from `board.ts` (`setActive`, the approve patch), `edit.ts` `finish`, `sheet.ts`,
  `jobs.ts`.
- **The old pipeline API goes:** `GET /project`, `GET /versions`, `POST /patch` and the flat `Asset` type.
  Settings get their own route; box, props and final go through the board patch. The old `_pipeline`
  importer and its Import button go too.
- **Web, minimum to keep it working:** BoardStack gets `final`, `box`, `props`; the label badge and Layers show
  Final; the Layers kind filter loses Assets and the status filter becomes Any / Working / Failed / Final; the
  label icon is Image or Vector. The Inspector's Check tab goes; its picture-less box preview stays.
- **First-version link:** the version tree shows "from <card>" on a version whose parent image belongs to another
  card; clicking it selects and shows that card.

**Done (2026-10-18).** Card files from before are rewritten on open (`migrateCards` in project.ts; also after an
outside change loads the text). Until step 2: the AI check answers in a note beside the card (origin: the card), Make
solid runs its own fresh check, Extract / Redo / Make solid take the bar's text with the request (`text` on
`POST /run`), the *Make Solid until clean* recipe step is one Make Solid pass, *Approve* is *Mark final*, and the
"AI check every new image" setting is gone (nothing ran it any more). Settings: `GET` / `POST /api/p/:pid/settings`.

### Step 2: AI check, Make solid and 3D metadata as presets

- **A prompt preset gets a mode:** Edit (default, as now), Answer (always a note, never an edit) or Properties
  (the agent returns properties for the card). The Library's preset editor shows the mode.
- **Built-in presets:** *AI check* (Answer: what is wrong for the project's purpose, as a short list of fixes),
  *Make solid* (Edit: attaches the latest note whose origin is this card as the fixes to apply),
  *3D metadata* (Properties: polycount, size in metres, category).
- **Removed:** the `analyze`, `refine` and `solid` jobs, `auto_analyze`, the Refine / Make Solid model setting,
  the `action-refine`, `action-solid` and `action-analyze` Library actions and their V1 templates. Extract stays
  as the one built-in action.
- **Recipes:** `check` and `solid_until_clean` become one *Run preset* step (pick a preset, run it on each card);
  `approve` becomes *Mark final*. The built-in recipes are rewritten with them.

**Done (2026-10-19).** A text with an answer or properties preset chip in it runs that preset instead of an edit
(`runEdit` → presetRun.ts), so the bar, the card menu's *Presets* submenu and the *Run preset* recipe step share one
path. A preset with "add the card's latest note" (Make solid) appends the newest note whose origin is the card. Old
recipes are upgraded when read (`upgradeSteps`): `check` → Run preset (AI check), `solid_until_clean` → AI check then
Make solid, `approve` → Mark final; built-in recipes saved with old steps are rewritten. Queued `analyze` / `refine` /
`solid` jobs from before fail with a pointer to the presets. Edits and views use the Image model.

### Step 3: properties and purpose-neutral prompts

- **Inspector Details → Properties:** a list of name / value rows; Add (Polycount, Size (m), Category, or your own
  name), remove, and *Generate* (runs the 3D metadata preset).
- **Project brief replaces Level concept; Max polycount goes.** Detect, describe, plan, the sheet prompts, Extract
  and the agent read the brief and stop assuming a 3D level: Detect finds the distinct elements (props, UI
  pieces, icons, characters), not "every object to model".
- **Wording:** "asset", "buildable", "object to model" and the tags placeholder are replaced in the UI.

**Done (2026-10-19).** The brief is still stored as `concept_text` (only its label and use changed); an older
project's `max_polycount` is ignored. Detect, describe, plan and convert no longer ask for polycount or size: a box
card gets its category, and the 3D numbers come from the 3D metadata preset (Generate in Properties). The built-in
Extract template and recipe names still as shipped are upgraded; edited ones are kept.

### Step 4: one action list, Export, batch export

- **One list of card actions** (`cardActions`) with a flag for the few that are toolbar buttons; the toolbar's ⋯
  and the context menu show the same list, so availability is decided once.
- **Export** in that list, for one or many cards:
  - *Image*: PNG / WebP / JPG, current version or all versions, contact sheet.
  - *Vector* (vector cards): SVG, PNG and PDF with scale and the other options from the vector export.
- **Batch:** *Export finals* in the Project menu (the same submenus, on every Final card).

**Done (2026-10-19).** `cardActions` (canvas/CardActions.tsx) is the one list; the toolbar draws the entries flagged
`toolbar` (Variations and Make sheet keep their small panels there, by `id`). Vector cards get no picture edits (Edit,
Repaint, Adjust, presets, Detect): they are edited as paths. `exportAction` builds Export for cards and Export finals
for every final card in the Project menu; the vector export there uses the open card's live document
(`vectorSource.live`, set by the vector session). Image export in a format: `GET /download?…&format=png|webp|jpg`.

## Also decided

- **Old `_pipeline` import** (in the project picker): removed in step 1.
- **Detect objects, Boxes and asset sheets** stay, made purpose-neutral in step 3.
