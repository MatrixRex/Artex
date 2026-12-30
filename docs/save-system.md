# Project save system: .artex files, projects anywhere, git history

Plan, 2026-10-18. Goal: a project you can copy, send and export as easily as a `.fig` or `.blend`, that can
live in any folder, and that works well in git (readable diffs, merges per card, history inside Artex).

---

## 1. Where we are today

- A project is `~/AssetStudio/projects/<id>/`, found only by scanning that folder (`Project.list`,
  `project.ts:194`). The id is the folder name.
- Everything about the board is in **`project.db`** (SQLite, WAL): `meta` (name, settings, concept, rev),
  `stacks` (cards), `images` (versions), `frames`, `marks`, `marks_tldraw`, `paint_layers`.
- Content files are **write-once with fresh random names**: `images/<id>.png`, vector docs
  `images/<id>.leafer.json` + `.svg`, paint layers `paint/<layer>-<stamp>.png`. An edit adds a file; a
  removal deletes one. Nothing is overwritten in place. Git handles this very well.
- Derived files: `thumbs/`, `minis/`, `preview.webp` (rebuilt on demand). `cover.webp` is chosen by you.
- There is no save step: every change writes to the db and bumps `meta.rev` (`touch()`, `project.ts:234`).
- No way to export or open a whole project. Copying the folder works only with Artex closed (WAL files).
- The problem for git: `project.db` is one binary file. No diffs, and any two edits conflict.

## 2. Decisions (confirmed 2026-10-18)

- **Projects live anywhere.** A project is a folder you pick. The library folder stays the default for new
  projects. Recents remember where each one is.
- **Git: history panel.** Artex saves versions (commits) with a message, lists them and restores one,
  using your installed git. Push / pull stay in your own git tool.
- **Images go through Git LFS**.

## 3. The format

### 3.1 The project folder (the source of truth)

```
Demo Project/
  project.artex          ← manifest; double-click opens the project
  board/
    frames.json          ← all frames, sorted by id
    cards/<stack>.json   ← one file per card: the card, its versions, paint layers and marks
  images/  paint/        ← content, write-once (unchanged)
  cover.webp
  context/               ← the project context (server context.ts): guide modules (.md), one per kind of picture
  .gitignore  .gitattributes   ← written when git is turned on
  .artex/                ← local cache, never shared (git-ignored)
    project.db  thumbs/  minis/  preview.webp  state.json  context/ (copies of linked pages, where.json)
```

- **`project.artex`** (JSON, pretty-printed): `format: 1`, `id`, `name`, `created`, `settings`, the concept
  pointers and the other shared `meta` keys (among them `memory`, the project memory's notes: server memory.ts). Not `rev` or `edited`: they change on every edit and would
  make every commit touch this file.
- **One file per card** means two people editing different cards never conflict, and a diff reads as
  "Watering Can: label, x, y changed; version 4 added". Keys sorted, 2-space indent, one version per
  block, so line diffs stay small.
- Left out of the text: the live fields `busy`, `status`, `error` (and a card's in-flight job state).
- **`project.db` becomes a cache.** Every server module keeps reading and writing SQLite exactly as now,
  so nothing outside the store changes. The text files are written from it and it can always be
  rebuilt from them.

### 3.2 Keeping text and db in step

- **Writing:** `touch()` schedules a flush (about 500 ms after the last change, and on close / quit). The
  flush renders each card's JSON and writes only the files whose content changed (atomic write: temp file
  + rename), deletes files of removed cards, and stores a hash of the whole text set in
  `.artex/state.json`.
- **Reading:** on open, and when the folder changes underneath us (a `git pull`, a restore, a copy over the
  top; watched with `fs.watch` on `board/` and `project.artex`), Artex hashes the text. If it differs from
  `state.json`, it rebuilds `project.db` from the text in one transaction, regenerates missing thumbs
  lazily as today, and sends the usual `project` event so open windows reload.
- Outside changes win: a flush first checks the text on disk (sizes and times, then content) and, if it
  changed, rebuilds instead of writing. At most the last half second of edits can be lost to a pull. Our
  own writes are recognised by hash so they don't trigger a rebuild.
- A card file that fails to parse (a merge conflict left in it) is reported in the History panel by name;
  the rest of the board still loads.

### 3.3 The `.artex` file (copy, send, export)

- A zip of the project folder **without** `.artex/` (cache) and `.git/`. Stored, not compressed, for the
  PNGs (they are already compressed); JSON compressed.
- **Export:** Project menu › Export… downloads `Demo Project.artex`. Option: "Current versions only" drops
  versions that aren't any card's active one and aren't an ancestor of one (for sending a small file).
- **Open:** Open… in the project picker accepts a `.artex` file (unpacks into a new folder in the library,
  or a folder you choose) or a project folder. Dropping a `.artex` on the picker does the same.
- **Double-click:** `scripts/install-shortcut.ps1` registers `.artex` for the current user (HKCU, no admin);
  the server gets the path and opens it. A double-clicked `project.artex` inside a folder opens that folder
  in place; a packed `.artex` is unpacked first.

### 3.4 Projects anywhere

- `library.db` gets `projects (id, folder, opened)`: the recents list and the id → folder map. The
  project picker lists these, plus anything still found in `~/AssetStudio/projects/`.
- Ids stay stable, so jobs, recipes and every URL (`/api/projects/<id>/…`) keep working.
- **Copies:** a copied folder carries the same id. If that id is already registered to a different folder
  that still exists, the copy gets a new id (written into its `project.artex`) and the picker says
  "Opened as a copy".
- A recent whose folder is gone shows "Missing" with Locate… and Remove from list.
- Folder picking: the server opens the Windows folder / file dialog (PowerShell
  `System.Windows.Forms`), since the app window can't. A path field stays as the fallback.
- New project: name plus location (default the library folder).
- **Move / Save as:** Project menu › Save a copy… (writes a folder or `.artex` elsewhere). Moving is done
  in Explorer and fixed with Locate….

### 3.5 Git and the History panel

- **Turn on version history** (Project menu, or the History panel's empty state): `git init` if the folder
  isn't already in a repo, `git lfs install --local`, writes `.gitignore` (`.artex/`) and `.gitattributes`
  (`images/** paint/** *.webp *.png` → LFS; `*.leafer.json`, `*.svg` as normal text), and makes the first
  commit "Start history". A project inside an existing repo (e.g. a game repo) uses that repo and only
  adds its own entries, scoped to the project folder.
- **History panel** (left sidebar tab):
  - "N changes since the last version" with the changed card names, and **Save version** (message field,
    Ctrl+S). It flushes, `git add` on the project folder only, commits as your git user.
  - The list of versions: message, date, author, and a small board thumbnail (`preview.webp` rendered
    for each saved version and kept in `.artex/history/` by commit).
  - **Restore**: brings the whole project back to that version as a new commit ("Restore to …"), so
    nothing is lost and there is no detached HEAD. Also **Open as copy** to look without restoring.
  - Per card in the Inspector: "History" lists the commits that touched that card's file.
  - Shows branch name and "ahead / behind" if there is an upstream, read-only.
- Missing git or git-lfs: the panel says so with the install link; the rest of the save system works
  without git.
- Uncommitted changes are just files, so a pull in another tool works as long as Artex rebuilds on change
  (3.2). If you pull while having unsaved changes in the same card, git stops as usual and the panel
  shows the conflict.

## 4. Order of work

1. **Text format and sync.** Card / frame / manifest serialisers, flush on `touch()`, rebuild from text,
   the `.artex/` cache folder, migrating existing projects on open (move `project.db`, `thumbs`, `minis`,
   `preview.webp` into `.artex/`, write the text). Round-trip test: export text → rebuild db → identical
   board on both test projects. Watcher for outside changes.
2. **Projects anywhere.** Registry in `library.db`, `Project.get` through it, new-project location,
   Open folder, copies, Missing / Locate, native dialogs.
3. **`.artex` file.** Export (with "Current versions only"), Open / drop, unpack, file association.
4. **Git.** Turn on history, Save version, the versions list with thumbnails, Restore, Open as copy,
   per-card history, status line, LFS checks.
5. **Check it end to end** on a copy of a project: export and reopen, copy a folder and open both,
   two branches editing different cards merged with no conflict, restore an old version, a pull while
   Artex is open.

## 5. Risks

- **Rebuild speed.** A small project should be instant; a stress project should rebuild in well under a
  second. Measure with `scripts/seed-stress.ts`.
- **Large mark layers** (tldraw records) can make a card file big. If one passes ~1 MB, marks move to
  their own `board/marks/<image>.json`.
- **Windows file locks** during a rebuild while git writes: retries, as `removeFolder` does.
- **LFS quota** on GitHub (1 GB free). "Current versions only" export and pruning old versions help;
  pruning git history itself is out of scope.

## 6. Progress

### Step 1: text format and sync (done 2026-10-18)

- `apps/server/src/store.ts`: `render` (db → `project.artex`, `board/frames.json`, `board/cards/<id>.json`,
  `board/loose.json`), `rebuild` (text → db in one transaction, live fields of cards kept), and `TextSync`:
  flush 500 ms after `touch()`, a 5 s check of `total_changes()` for writes that don't touch, a flush on
  quit, atomic writes of changed files only, `fs.watch` on the folder for outside changes, and broken
  files (conflict markers, a newer format) loaded as the db's own copy and never overwritten.
- `Project` opens `.artex/project.db`; `moveCache` moves `project.db*`, `thumbs/`, `minis/` and
  `preview.webp` of older projects into `.artex/` (hidden) on first open. `abs()` maps `thumbs/` and
  `minis/` there, so URLs and the web app are unchanged.

### Step 2: projects anywhere (done 2026-10-18)

- `library.db` has `projects (id, folder, name, opened)`. `Project.get` finds a project through it (else the
  library's `projects/<id>`); `list()` adds library folders it finds and lists missing folders as missing.
- `Project.create(name, location)` makes a folder named after the project in `location`;
  `openFolder` opens any project folder (or its `project.artex`), giving a copy of a listed project a new id
  (written into its manifest) and treating a listed project whose folder is gone as moved; `locate` and
  `forget` (Remove from list, folder kept).
- Windows keeps an open project's folder from being moved (the watcher and the db hold it), so projects
  opened only to be listed are closed again, and a project nobody has used for 10 minutes with no jobs,
  busy cards or running recipe is closed (`closeIdle`). The one in front of you stays locked, like any app.
- `dialog.ts`: folder / open / save dialogs through PowerShell's Windows Forms (a hidden topmost owner puts
  them in front), and Show in Explorer.
- Picker: Open… (folder dialog), a Location… row in New project (Artex library by default), Show in
  Explorer, Remove from list for projects outside the library, a "Folder not found" card with Locate…,
  the folder in the card's tooltip and its name after the card count, and the folder named in Delete.

### Step 3: the .artex file (done 2026-10-18)

- `zipfile.ts`: a zip written straight to disk (pictures stored, text deflated, `zlib.crc32`) and read back
  entry by entry with CRC checks; no zip64, so up to 4 GB.
- `artexfile.ts`: export of the shared files (`project.artex`, `board/`, `images/`, `paint/`, `cover.webp`, `context/`),
  or **current versions only** (each shown card's version on show plus what cards point at: concept, cover,
  asset sources, split / analysed pictures, views; parents trimmed to what's kept; deleted cards and loose
  history left out). `openPath` opens a folder, its `project.artex`, or a packed file (by its zip header),
  which is unpacked into the library (only the shared paths, nothing that climbs out) and opened with
  `openFolder`, so a project already in the list comes in as a copy with its own id (in the library the
  copy's folder name is its id).
- Project menu (top bar, archive icon): Export as .artex…, Export current versions only… (Windows save
  dialog, Documents suggested for library projects, next to the folder otherwise; a download when there's
  no dialog), Show in Explorer. The picker's Open… is now a file dialog for `.artex` (a packed file, or
  the `project.artex` in a folder), and an `.artex` dropped on the picker opens.
- Double-click: `pnpm shortcut` also registers `.artex` for the current user (HKCU, no admin) with
  `AssetStudio-open.vbs`, which starts the launcher with `--open <path>`; a running studio opens it and an
  open app window switches to it (`open` event), else a new window opens on it.

### Step 4: version history (done 2026-10-18)

- `git.ts`, run with your git in the project folder and the pathspec `.` (a project inside a game's repo
  only touches its own files): status (branch, upstream ahead / behind as last fetched, changes named by
  card, conflicted files, whether git knows your name), **Turn on version history** (`git init -b main`
  unless the folder is already in a repo, `git lfs install --local`, `.gitignore` for `.artex/` and
  `*.tmp`, `.gitattributes` with pictures in LFS and the board as LF text, a first version "Start history"),
  **Save version** (a message or a dated default; "Nothing changed" when there's nothing), the list of
  versions (whole project or one card's file) with the board picture kept per commit in
  `.artex/history/<sha>.webp`, **Restore** of the project or one card (a new commit, its pictures brought
  back if deleted since; unsaved changes saved first or discarded, never silently), and **Open as copy**
  (the version written through git's filters into a new library project "<name> @ <message>").
- History tab in the left sidebar (clock icon; Ctrl+S opens it with the cursor in the message field):
  Git / LFS missing, the off state, branch and ahead / behind, conflicted files, the changes, the message
  field and Save, versions with pictures, "Only <card>" when one card is selected, Restore (with a dialog
  for unsaved changes) and Open as copy on hover.
