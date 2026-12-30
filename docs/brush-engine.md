# Brush engine after Procreate

Image edit's brushes work the way Procreate's Brush Studio does, as far as its core goes: a brush is a **shape** (the
stamp) and a **grain** (the texture inside it), laid down along a **stroke path** that is stabilised, tapered and varied
by pen pressure, tilt and speed. Brushes live in a **library** of sets, each paint tool (brush, eraser, smudge, clone,
healing) keeps its own brush, and Procreate (`.brush`, `.brushset`) and Photoshop (`.abr`) brushes can be imported.
Procreate's rendering modes (glazes, wet edges), wet mix and colour dynamics are not part of it.

Opacity and flow (`gl.ts`): each dab adds its flow to the stroke buffer, so soft or textured stamps fill in where they
overlap (as in Procreate, where a dense ink of a rough stamp paints solid), and raises an opacity buffer to its opacity
over its whole footprint; the layer gets the stroke buffer times the opacity buffer. So a stroke never covers more than
its opacity however often it crosses itself. Moving grain goes into the stroke buffer (overlapping dabs fill it in);
texturised grain goes into the opacity buffer (it stays crisp, like paper).

## The brush (`leafer/paint/brush.ts`)

Settings, grouped as Brush Studio shows them:

| Section | Settings |
|---|---|
| Stroke path | Spacing (a part of the size), Jitter (dabs moved across the stroke), Fall off (the stroke fades over its length) |
| Stabilisation | StreamLine (the pulled string: the brush trails the pointer and catches up at the end), Stabilisation (an average of the last points, steadier the higher it is; 15 % on the built-in brushes and new ones, imported ones keep their own) |
| Taper | Start and end length, how thin the tips get (Size) and how faint (Opacity). The end taper is put on when the pen lifts: the stroke is stamped again with its tail thinned |
| Shape | The shape image (a round tip with hardness, built-in images, or an imported one), Roundness, Angle, Rotation (0 fixed, 100% follows the stroke, −100% against it), Scatter (random turn per dab), Count and count jitter (stamps per dab), Randomised (a random start angle per stroke), Azimuth (follows the pen's tilt direction), Flip X / Y (random flips) |
| Grain | The grain image (none, built-in, imported), Moving (rolls with the brush; Movement says how far) or Texturised (fixed to the picture), Scale, Rotation (moving: follows the stroke), Depth and depth jitter, Offset jitter, plus Brightness, Contrast and Invert of the image |
| Dynamics | Speed on size and opacity, size and opacity jitter |
| Pen | Pressure on size, opacity and flow; tilt on size and opacity |
| Properties | Default size, opacity, flow; the smallest size and opacity pressure goes to; hardness for the round shape |
| About | Name, set, where it came from, and what an import could not carry over |

Shapes and grains are alpha images: white is paint (a shape) or full depth (a grain). Built-in ones are made on the
page (`brushImages.ts`); imported ones are PNG files in the library folder.

## The library

The built-in brushes (in code, `brushLibrary.ts`) are in sets as Procreate's are: Basic (the old Soft, Hard, Airbrush
and Textured), Sketching, Inking, Painting, Airbrushing, Charcoal and Textures. Imported brushes, brushes made from
another and changed built-ins are kept by the server in `<library>/brushes/` (`brushes.json` and `files/<sha1>.png`),
so every window and both the test and installed app see the same library. A changed built-in can be reset.

The size and opacity in the bar belong to the brush (Procreate keeps them per brush), and the tool keeps which brush it
uses; both are kept in this browser.

## Import (`leafer/paint/import/`)

- **Procreate** `.brush` is a zip with `Brush.archive` (a binary plist written by NSKeyedArchiver), `Shape.png` and
  `Grain.png`; a `.brushset` holds several of those in folders with a `brushset.plist` naming the set. The zip is read
  with the browser's `DecompressionStream`, the plist by `bplist.ts`, and the archive's keys (`plotSpacing`,
  `plotSmoothing`, `shape*`, `texture*`, `grainDepth`, `dynamics*`, `pencilTaper*` …) are mapped onto the brush.
  Each brush is the archive at the top of its folder: a `Reset/` copy and a dual brush's second brush (`Sub01/`) are
  left out. Calibrated against the stroke thumbnails Procreate saves in each
  brush: size is max size × the slider (`maxSize` × `paintSize`, 1 = 100 %, up to 1600 %), count is a part of 16,
  grain scale is a multiple of the grain image's own size, and white is paint for both shape and grain. Most brushes
  use Procreate's bundled grains, which are not in the file: the nearest built-in (by the bundled file's name) stands
  in at a third of the depth and without its invert; a bundled shape gets the nearest built-in shape.
- **Photoshop** `.abr`: versions 1 and 2 (computed and sampled tips) and 6 to 10 (`8BIM` sections: `samp` sampled tips,
  `patt` patterns for the grain, `desc` the presets' descriptor with spacing, angle, roundness, size, scatter, count,
  jitter, pen pressure, texture and so on). A computed tip becomes the round shape with its hardness.

Settings with no counterpart (dual brush, colour dynamics, wet mix, rendering modes) are listed in About.

## UI (catalogue: Brush library, Brush Studio)

- The bar's brush button names the brush; it opens the **library** popover: sets at the left, the set's brushes with
  their strokes drawn, Import… for files, and per brush Edit, Duplicate, Reset or Delete.
- **Brush Studio** is a dialog: sections at the left, the section's settings in the middle, and a drawing pad at the
  right that paints with the brush as it is being changed. Done keeps the changes, Cancel drops them.

## Steps

1. Brush model, built-in shapes, grains and brushes.
2. Stroke engine: stabilisation, taper, dynamics, shape count and rotation, tilt and speed.
3. GPU: flipped shapes, grain in the dab shader, the end taper restamped on lift.
4. The server's brush library.
5. Import: Procreate and Photoshop.
6. Library popover, Brush Studio and the drawing pad; the catalogue entries.
