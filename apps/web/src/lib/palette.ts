/** The design tokens' colours for code that draws on a canvas or in SVG and can't use classes (see index.css and
 *  docs/design-system.md). Keep these in step with @theme. */
export const SEL = '#0a84ff'
export const AI = '#ff9f0a'

/** The face canvas text is drawn in (loaded before the app renders, main.tsx). */
export const FONT = '"Inter Variable", Inter, ui-sans-serif, system-ui, "Segoe UI", sans-serif'

/** Named colours for drawing cards, marks and overlays on the board. */
export const CANVAS = {
  /** The board behind the cards. */
  board: '#161618',
  /** A card's body and its title bar's separator. */
  card: '#1e1e20',
  cardRaised: '#262628',
  cardLine: '#2c2c2e',
  cardEdge: 'rgba(255,255,255,0.12)',
  /** Placeholder blocks and lines standing in for content too small to show. */
  block: '#2c2c2e',
  blockLine: 'rgba(255,255,255,0.14)',
  /** Text, strongest to faintest. */
  fg: '#f5f5f7',
  fg2: 'rgba(255,255,255,0.85)',
  fgMuted: 'rgba(255,255,255,0.55)',
  fgFaint: 'rgba(255,255,255,0.4)',
  fgGhost: 'rgba(255,255,255,0.25)',
  ink: '#1d1d1f',
  /** Meaning. */
  sel: SEL,
  selSoft: 'rgba(10,132,255,0.25)',
  ai: AI,
  aiFg: '#ffb340',
  aiEdge: 'rgba(255,159,10,0.35)',
  aiSoft: 'rgba(255,159,10,0.3)',
  aiBlock: '#3a2c18',
  warn: '#ffd60a',
  danger: '#ff453a',
  success: '#30d158',
  ref: '#64d2ff',
  note: '#ff375f',
  /** A card's error strip (dark red) and its text. */
  dangerStrip: 'rgba(90,16,12,0.9)',
  dangerFg: '#ffb4ae',
  /** A frame (board group) and the board's line grid. */
  frame: 'rgba(255,255,255,0.025)',
  frameLine: 'rgba(255,255,255,0.09)',
  /** Collapsed picture folder icon on the board. */
  folderBack: '#c88d1d',
  folderFront: '#f2be49',
  folderHighlight: 'rgba(255,255,255,0.28)',
  folderDetail: 'rgba(29,29,31,0.45)',
  gridMinor: 'rgba(255,255,255,0.025)',
  gridMajor: 'rgba(255,255,255,0.05)',
  /** Vector and paint editing overlays: point and handle fill, marquee fill, region tools, eraser trail, smart guides,
   *  the paint selection's quick-mask tint. */
  handle: '#ffffff',
  selFaint: 'rgba(10,132,255,0.08)',
  dangerSoft: 'rgba(255,69,58,0.25)',
  warnSoft: 'rgba(255,214,10,0.25)',
  trail: 'rgba(255,255,255,0.35)',
  guide: '#ff375f',
  maskTint: 'rgba(255,69,58,0.32)',
  /** A card with a transparent or no picture yet (empty frame, vector artboard): a faint fill the board shows through. */
  cardGhost: 'rgba(255,255,255,0.02)',
  /** Behind a video frame (letterbox). */
  letterbox: '#000000',
  /** The image editor's brush mask, and the brush outline drawn dark and light so it shows on any picture. */
  mask: '#ff2d55',
  outlineDark: 'rgba(0,0,0,0.6)',
  outlineLight: '#ffffff',
  scrim: 'rgba(0,0,0,0.6)',
} as const
