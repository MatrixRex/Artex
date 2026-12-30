// Prompts for boxes, sheets and Extract. They read the project brief (what the project is for: a 3D level, game UI,
// concept art...) instead of assuming a 3D level.

export interface AssetText {
  id: string
  label: string
  description: string
  note?: string
}

const ITEM_FIELDS =
  '"label": "Display Name", "description": "precise visual description: shape, materials, colours, details", ' +
  '"category": "what kind of element it is, one or two words (e.g. prop, building, tile, plant, character, icon, button, panel)", ' +
  '"detail": "large" | "medium" | "small" (how big or detailed it is: large ones get more room on a sheet)'

/** The brief as a sentence, or the project context (several lines) as a quoted block ('' when there is none). */
const briefLine = (brief: string) => {
  const b = brief.trim()
  if (!b) return ''
  return b.includes('\n') ? `Project context (brief, art style, rules):\n"""\n${b}\n"""\n` : `Project brief: ${b.replace(/\.$/, '')}. `
}

/** An image made outside the studio (imported): name it, describe it, tag it; one element also gets its category. */
export function convertPrompt(brief: string) {
  return (
    'The attached image was made outside this game-art studio and has no information yet. Look at it and fill it in. ' +
    briefLine(brief) +
    'If it shows ONE element (an object, building, character, icon, UI piece...), set "single_object" true and give its ' +
    'category too. If it is a scene, a sheet of several things or a texture, set "single_object" false and leave category out. ' +
    'Return ONLY JSON: {"single_object": true|false, ' + ITEM_FIELDS + ', "tags": ["3-6 short lowercase tags"]}. ' +
    'label: a short display name in Title Case (2-4 words).'
  )
}

const ELEMENTS =
  'what matters for the project: in a level or scene the structures, tiles, props and decoration; in a UI mock-up the ' +
  'panels, buttons, icons and widgets; in a character or item sheet each character and item. Leave out what the brief ' +
  'says to leave out, and sky, fog, lighting and effects. '

/** Detect: the editable instructions (a system prompt, `template`) with the brief filled in, then the answer format. */
export function detectConceptPrompt(brief: string, template = ACTION_TEMPLATES.detect) {
  return (
    template.replace('{{brief}}', briefLine(brief)).trim() +
    ' Boxes must be tight around the element, as fractions 0-1 of the image width/height, origin top-left. Return ONLY ' +
    'JSON: {"assets": [{"id": "snake_case_unique_name", ' + ITEM_FIELDS +
    ', "bbox": [x0, y0, x1, y1], "instances": number of times it appears}]}. Order from biggest to smallest.'
  )
}

export function describePrompt(count: number, brief: string) {
  return (
    `The first ${count} attached image(s) are crops of elements an artist boxed in an image ` +
    '(the last image is the full image, for context). For each crop, in order, identify the main element inside it. ' +
    briefLine(brief) +
    'Return ONLY JSON: {"assets": [{"id": "snake_case_unique_name", ' + ITEM_FIELDS + '}]} ' +
    `with exactly ${count} entries, in crop order.`
  )
}

// ---------------------------------------------------------------------------
// System prompts: what the studio sends for its own operations, editable in Settings (stored as 'action' presets,
// id `action-<kind>`; Reset restores these). Extract's placeholders are filled by the server with whole sentences
// (including their spacing), or with nothing when they do not apply:
//   {{label}} {{description}} {{reference}} {{style}} {{note}}
// Detect's {{brief}} becomes the project brief. The others are followed by the artist's text and styles, if any.
// ---------------------------------------------------------------------------

export type ActionKind = 'extract' | 'detect' | 'restyle' | 'remove_bg' | 'seamless' | 'character' | 'character_body' | 'character_part'

/** Where Extract, the character body and the character parts stand their subject: a flat grey-scale backdrop. */
const BACKDROP =
  'Background: a plain, flat, opaque grey-scale colour filling the whole frame (not transparent, no gradient), chosen to ' +
  'contrast with the subject: pure white as a rule, but black when the subject itself is white or close to white; it ' +
  'stands on a soft, subtle contact shadow directly under it so the ground plane reads. No other shadows, no floor ' +
  'texture, no horizon.'

export const RESTYLE = 'Redraw the attached image in the art direction below. Keep the same subject, design, composition and view; change only the rendering style.'

export const ACTION_TEMPLATES: Record<ActionKind, string> = {
  detect:
    'You are breaking an image into its separate elements for a game-art studio, so each one can be drawn on its own. ' +
    '{{brief}}Find every UNIQUE element in the attached image, ' + ELEMENTS +
    'An element repeated many times is ONE (box its clearest, least hidden instance and give the repeat count). Add a ' +
    'variant only when it looks clearly different.',
  extract:
    'Recreate ONLY this one element as a standalone image: {{label}} - {{description}}. {{reference}}' +
    'Match the exact art style, colours, proportions and details, and its view (a 3/4 view for an object, front-on for a ' +
    'flat piece such as an icon or a UI panel). Centered, whole element visible with some margin, nothing else in frame, ' +
    'no glow, no background haze, no text or labels unless they are part of it. ' +
    'Background: a plain, flat, opaque grey-scale colour filling the whole frame (not transparent, no gradient), chosen to ' +
    'contrast with the element: pure white as a rule, but black when the element itself is white or close to white; an ' +
    'object stands on a soft, subtle contact shadow directly under it so the ground plane reads. No other shadows, no floor ' +
    'texture, no horizon.{{note}}{{style}}',
  restyle: RESTYLE,
  remove_bg: 'Remove the background completely. Keep the subject exactly as it is (shape, colours, details, lighting) on a fully transparent background, with no shadow or glow.',
  seamless:
    'This is a tiling texture, shifted by half a tile: the masked cross through the middle is where its tile edges meet. ' +
    'Repaint only that band so the texture runs straight across it with no visible line, step, change of scale, colour, ' +
    'brightness or lighting, and no new feature that stands out (no cracks, objects or patterns following the cross). Keep ' +
    'the pattern, scale, materials and style of everything else exactly as it is.',
  character:
    'You are preparing a character design for image-to-3D generation. A 3D generator gives clean results one piece at a ' +
    'time, so the character is split into a MAIN BODY (the figure itself: head, torso, arms, legs, hands, feet, skin, hair ' +
    'and the clothing worn close to the body) and SEPARATE PARTS: weapons, shields and held items, and any bulky or loose ' +
    'piece that is modelled on its own (helmets, capes, wings, tails, horns, a robotic arm, large armour plates, backpacks, ' +
    'quivers, floating accessories). {{brief}}Study the attached character image. {{marks}}',
  character_body:
    'Draw the MAIN BODY of this character as a standalone image for 3D generation. This is a new drawing made from scratch, ' +
    'not an edit of the attached image: do not copy its pose, framing or background. {{reference}}Character: {{label}} - ' +
    '{{description}}. Pose: a T-pose, standing straight and facing the camera in a flat front view, arms stretched straight ' +
    'out to the sides at shoulder height with open palms facing forward, legs straight and slightly apart, feet flat, head ' +
    'level, neutral expression, the whole figure from head to toe with some margin. Use an A-pose (arms about 45 degrees ' +
    'down from the body) instead only when a T-pose would distort the design. {{parts}}Keep the exact design, proportions, ' +
    'colours, materials and art style of the character, with a clean readable silhouette: limbs and fingers separated, no ' +
    'overlap. Nothing else in frame, no glow, no text or labels. ' + BACKDROP + '{{note}}{{style}}',
  character_part:
    'Draw ONLY this one separated piece of a character as a standalone image for 3D generation: {{label}} - {{description}}. ' +
    'This is a new drawing made from scratch, not an edit of the attached image. {{reference}}Match the exact art style, ' +
    'colours, proportions, materials and details of the character it belongs to. Keep its exact proportions: the same ' +
    'length to width ratio, thickness and silhouette as in the reference, never stretched, squashed or slimmed to fit the ' +
    'frame; the frame is shaped like the reference crop, so draw the piece at its true shape in the same orientation and ' +
    'leave the rest of the frame empty. Show the piece alone, complete and laid ' +
    'out clearly in one neutral view: a weapon or tool whole, in a 3/4 view; armour or clothing as if taken ' +
    'off the character, empty inside and facing the camera, with no body or mannequin; a wing, tail or limb on its own, ' +
    'spread out so its whole shape reads. Nothing of the character\'s body, hands or other pieces in frame, no glow, no ' +
    'text or labels, centered with some margin. ' + BACKDROP + '{{note}}{{style}}',
}

/** Templates shipped before: a stored preset still equal to one of them is upgraded to the current one. */
export const ACTION_TEMPLATES_OLD: Record<ActionKind, string[]> = {
  extract: [
    'Recreate ONLY this one element as a standalone image: {{label}} - {{description}}. {{reference}}' +
    'Match the exact art style, colours, proportions and details, and its view (a 3/4 view for an object, front-on for a ' +
    'flat piece such as an icon or a UI panel). Centered, whole element visible with some margin, nothing else in frame, ' +
    'no glow, no background haze, no text or labels unless they are part of it. ' +
    'Background: one flat solid colour filling the whole frame, pure white if the element is mostly dark or pure black if it is ' +
    'mostly light (whichever contrasts more with it); an object stands on a soft, subtle contact shadow directly under it so ' +
    'the ground plane reads. No other shadows, no floor texture, no horizon.{{note}}{{style}}',
    'Recreate ONLY this one game asset as a standalone image: {{label}} - {{description}}. {{reference}}' +
    'Match the exact art style, colours, proportions and details. Same 3/4 isometric view. Centered, ' +
    'whole object visible with some margin, nothing else in frame, no glow, no background haze, no text or labels. ' +
    'Background: one flat solid colour filling the whole frame, pure white if the object is mostly dark or pure black if it is ' +
    'mostly light (whichever contrasts more with it), with a soft, subtle contact shadow / ambient occlusion on the ground directly ' +
    'under the object so the ground plane reads. No other shadows, no floor texture, no horizon.{{note}}{{style}}',
    'Recreate ONLY this one game asset as a standalone image: {{label}} - {{description}}. {{reference}}' +
    'Match the exact art style, colours, proportions and details. Same 3/4 isometric view. Centered, ' +
    'whole object visible with some margin, nothing else in frame, no ground shadow, no glow, ' +
    'no background haze, no text or labels.{{note}}{{style}}',
  ],
  detect: [],
  restyle: [],
  remove_bg: [],
  seamless: [],
  character: [],
  character_body: [],
  // The first version: a square frame and no proportions rule (parts came out stretched).
  character_part: [
    'Draw ONLY this one separated piece of a character as a standalone image for 3D generation: {{label}} - {{description}}. ' +
    'This is a new drawing made from scratch, not an edit of the attached image. {{reference}}Match the exact art style, ' +
    'colours, proportions, materials and details of the character it belongs to. Show the piece alone, complete and laid ' +
    'out clearly in one neutral view: a weapon or tool upright or flat, whole, in a 3/4 view; armour or clothing as if taken ' +
    'off the character, empty inside and facing the camera, with no body or mannequin; a wing, tail or limb on its own, ' +
    'spread out so its whole shape reads. Nothing of the character\'s body, hands or other pieces in frame, no glow, no ' +
    'text or labels, centered with some margin. ' + BACKDROP + '{{note}}{{style}}',
  ],
}

export const ACTION_NAMES: Record<ActionKind, string> = {
  detect: 'Detect objects',
  extract: 'Extract',
  restyle: 'Restyle',
  remove_bg: 'Remove background',
  seamless: 'Make seamless',
  character: 'Split character',
  character_body: 'Character body',
  character_part: 'Character part',
}

/** Settings: what each system prompt is for, and its placeholders. */
export const ACTION_HELP: Record<ActionKind, string> = {
  detect: 'Finds the elements in a picture and boxes each one. {{brief}} becomes the project brief. The box and answer format is added after it.',
  extract:
    'Draws a boxed element on its own. {{label}} {{description}} {{reference}} {{style}} {{note}} each become a whole sentence, or nothing when it does not apply.',
  restyle: 'Redraws a picture in the styles turned on (Restyle in the bar, the Style sweep recipe). The styles are added after it.',
  remove_bg: 'Takes the background out of a picture. Text typed in the bar is added after it.',
  seamless: 'Repairs where the tile edges of a texture meet, so it repeats without a seam.',
  character:
    'Decides what to separate from a character for 3D generation (/character). {{brief}} becomes the project brief and {{marks}} the sentence about the artist\'s marks (or about choosing the parts itself). The answer format is added after it.',
  character_body:
    'Draws the main body of a split character in a T-pose, as a new image. {{label}} {{description}} {{reference}} {{parts}} {{style}} {{note}} each become a whole sentence, or nothing when it does not apply.',
  character_part:
    'Draws one separated part or weapon of a split character on its own, as a new image. {{label}} {{description}} {{reference}} {{style}} {{note}} each become a whole sentence, or nothing when it does not apply.',
}

/** Split character: the plan prompt. The marks sentence says which parts to separate: exactly the marked ones, or the
 *  agent's choice. The artist's words (`note`) steer either. */
export function characterPlanPrompt(brief: string, template = ACTION_TEMPLATES.character, o: { marked: boolean; note?: string } = { marked: false }) {
  const marks = o.marked
    ? 'The artist marked parts on the picture with drawn shapes, arrows and written notes; the second attached image is the ' +
      'same picture with those marks on it. Separate EXACTLY the parts they marked, one part for each marked area, naming ' +
      'it from the picture and from any note beside it, and do not add parts they did not mark. '
    : 'Nothing is marked, so you decide what a 3D modeller would model on its own: weapons and held items first, then ' +
      'detachable armour, headgear, capes, wings, tails and backpacks. Keep a piece on the body when it is thin, skin-tight ' +
      'or cannot be told apart from it (a belt, a shirt, boots); usually 2 to 8 parts. '
  const note = o.note?.trim() ? ` The artist's request, which comes first: ${o.note.trim()}.` : ''
  return (
    template.replace('{{brief}}', briefLine(brief)).replace('{{marks}}', marks).trim() + note +
    ' Give each part a name and a description precise enough to redraw it alone. Boxes are tight around the part, as ' +
    'fractions 0-1 of the first image width/height, origin top-left (both images are the same size). Return ONLY JSON: ' +
    '{"character": {"label": "Display Name (2-4 words)", "description": "the whole character: build, face, hair, outfit, colours, materials"}, ' +
    '"body": {"description": "the main body as it must be drawn WITHOUT the separated parts: build, face, hair, skin, the clothing ' +
    'that stays on it, colours and materials, and what is bare or empty where a part was taken off (hands open and empty, head uncovered...)"}, ' +
    '"parts": [{"id": "snake_case_unique_name", "label": "Display Name", "description": "shape, materials, colours, details", ' +
    '"kind": "weapon" | "armor" | "accessory" | "body_part" | "other", "bbox": [x0, y0, x1, y1] or null when it is hidden}]}. ' +
    'Order the parts from biggest to smallest.'
  )
}

/** The sentences the placeholders of the character body and part prompts become. */
export function characterVars(
  role: 'body' | 'part',
  a: AssetText,
  o: { crop: boolean; parts?: string[]; style?: string; note?: string },
) {
  const v: Record<string, string> = { label: a.label, description: a.description, reference: '', parts: '', style: '', note: '' }
  v.reference =
    role === 'body'
      ? 'The attached image shows the character: match its design exactly. '
      : o.crop
      ? 'The first attached image is a close-up crop of the piece from the character image. It may include bits of the body, ' +
        'neighbouring pieces or background: ignore those. The piece may be partly hidden, cut off or seen in perspective ' +
        'there: reconstruct the complete piece as it would logically look. The second image is the full character, for ' +
        'style and context. '
      : 'The attached image shows the character the piece belongs to; find the piece on it. '
  if (role === 'body' && o.parts?.length)
    v.parts =
      `Leave these out completely, they are modelled separately: ${o.parts.join(', ')}. Draw the body as it looks without ` +
      'them: hands open and empty, and clean surfaces where a piece was attached or worn. '
  if (o.note?.trim()) v.note = ` Artist's change request: ${o.note.trim()}.`
  if (o.style) v.style = ` Style notes: ${o.style}.`
  return v
}

/** The sentence each placeholder becomes for Extract, given the card and the request. */
export function actionVars(_kind: ActionKind, a: AssetText, o: { style?: string; fromCrop?: boolean; note?: string }) {
  const note = (o.note ?? a.note ?? '').trim()
  const v: Record<string, string> = { label: a.label, description: a.description, reference: '', style: '', note: '' }
  v.reference = o.fromCrop
    ? 'The first attached image is a close-up crop of it from the reference image (concept art, a mock-up or ' +
      'a sheet). It may include bits of neighbouring elements, labels or background: ignore those. ' +
      'In the reference it may be partly hidden, cut off or seen in perspective: reconstruct the ' +
      'complete element as it would logically look. The second image is the full reference, for style ' +
      'and context. '
    : 'The attached sheet shows the art style to match; this item is new and not on the sheet. '
  if (note) v.note = ` Artist's change request: ${note}.`
  if (o.style) v.style = ` Style notes: ${o.style}.`
  return v
}

export function renderTemplate(template: string, vars: Record<string, string>) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '')
}

// ---------------------------------------------------------------------------
// Recipes: scoring, planning an asset list, asset sheets
// ---------------------------------------------------------------------------

export function scorePrompt(criteria: string, n: number) {
  return (
    `You are an art director judging ${n} candidate images (attached, in order). Criteria: ${criteria || 'overall quality and appeal'}. ` +
    'Score each from 0 to 10 for how well it meets the criteria (be decisive, use the full range) and give a few words why. ' +
    `Return ONLY JSON: {"scores": [{"index": 1, "score": 7.5, "why": "..."}]} with exactly ${n} entries, index starting at 1.`
  )
}

export interface PlannedItem {
  id: string
  label: string
  description: string
  category?: string
  detail?: 'large' | 'medium' | 'small'
}

export function planPrompt(brief: string, style: string, hasImage: boolean) {
  return (
    'You are planning the separate pieces of art a game project needs, each to be drawn on its own. ' +
    (hasImage ? 'Study the attached reference image. ' : '') +
    (brief ? `The brief: ${brief}. ` : '') +
    (style ? `Art style: ${style}. ` : '') +
    'List every UNIQUE piece needed, ' + ELEMENTS +
    'Each piece once: one repeated many times is ONE piece; add a variant only when it looks clearly different. Order ' +
    'from biggest / most important to smallest. Return ONLY JSON: {"assets": [{"id": "snake_case_unique_name", ' + ITEM_FIELDS + '}], ' +
    '"reasoning": "one sentence on how you sized the list"}.'
  )
}

/** Items per sheet by detail size: big items get fewer per sheet, so more pixels each. */
export const PAGE_CAPACITY = { large: 6, medium: 12, small: 20 } as const

/** Group items into sheet pages by detail size, balancing page sizes. */
export function planPages<T extends { detail?: string }>(items: T[]): { detail: keyof typeof PAGE_CAPACITY; items: T[] }[] {
  const pages: { detail: keyof typeof PAGE_CAPACITY; items: T[] }[] = []
  for (const detail of ['large', 'medium', 'small'] as const) {
    const group = items.filter((d) => (d.detail ?? 'medium') === detail || (detail === 'medium' && !(d.detail && d.detail in PAGE_CAPACITY)))
    if (!group.length) continue
    const cap = PAGE_CAPACITY[detail]
    const nPages = Math.ceil(group.length / cap)
    const per = Math.ceil(group.length / nPages)
    for (let i = 0; i < group.length; i += per) pages.push({ detail, items: group.slice(i, i + per) })
  }
  return pages
}

export function sheetPrompt(items: { label: string; description: string }[], brief: string, style: string, hasConcept: boolean, detail = 'medium', styleRef = false) {
  const listing = items.map((a) => `- ${a.label}: ${a.description}`).join('\n')
  let p =
    'Create a game art sheet' + (brief ? ` for: ${brief}` : '') +
    `. Show exactly these ${items.length} items, in this order, each once:\n${listing}\n` +
    `These are the project's ${detail} items: draw each one as large as the grid allows so all of its ` +
    'detail stays readable. Lay them out in a clean grid on a plain light background, each fully ' +
    'visible and well separated, not overlapping, one consistent view (3/4 for objects, front-on for flat pieces such as ' +
    'icons or UI) and one consistent art style, each with its name as a short text label underneath.'
  const refs: string[] = []
  if (hasConcept) refs.push('the reference image (match its look)')
  if (styleRef) refs.push('another sheet of this project (match its art style, rendering and colours exactly)')
  if (refs.length) p += ' Attached, in order: ' + refs.join('; ') + '.'
  if (style) p += ` Art style: ${style}.`
  return p
}

export function locatePrompt(items: { id: string; label: string }[]) {
  return (
    'This is a game art sheet. Find each of these items on it:\n' + JSON.stringify(items.map((a) => ({ id: a.id, label: a.label })), null, 1) + '\n' +
    'Return ONLY JSON: {"boxes": {"<id>": [x0, y0, x1, y1] or null}} where the box covers the item ' +
    'WITHOUT its text label, as fractions 0-1 of the sheet width/height, origin top-left. Use null when ' +
    'an item is not on the sheet.'
  )
}

/** A sheet drawn from cards: every attached image is one item, redrawn side by side so they match. */
export function cardSheetPrompt(items: { label: string; description: string }[], unify: boolean, style: string, extra: string) {
  const listing = items.map((a, i) => `${i + 1}. ${a.label}${a.description ? `: ${a.description}` : ''} (attached image ${i + 1})`).join('\n')
  return (
    `Create a game art sheet with exactly these ${items.length} items, each drawn once, in this order, laid out in a clean grid:\n${listing}\n` +
    'Redraw each item faithfully from its attached reference image: the same design, parts, proportions and condition. Whole item ' +
    'visible, the same view for all, well separated, not overlapping, each with its name as a short text label underneath. ' +
    (unify
      ? 'These are variants of ONE family: give them one shared set of materials, colours, wear, proportions, rendering and ' +
        "lighting, so they clearly belong together; keep each item's own differences (for example intact vs broken). "
      : 'Use one consistent art style, rendering and lighting for all of them. ') +
    'Background: one flat solid colour behind everything (pure white if the items are mostly dark, pure black if mostly light), ' +
    'with a soft contact shadow under each item. No other scenery.' +
    (style ? ` Art style: ${style}.` : '') +
    (extra.trim() ? ` ${extra.trim()}` : '')
  )
}
