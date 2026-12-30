/** The design system's catalogue (docs/design-system.md): every token, control and composed pattern the app uses, built
 *  from the real index.css and components. Dev only: open /design.html under `pnpm dev`.
 *  Before building UI, find the pattern here and copy its markup; each spec names the classes and where the live one is.
 *  When a pattern changes in the app, change it here too. */
import { StrictMode, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AlertTriangle, ArrowLeftRight, ArrowUpRight, Ban, Bold, Bot, Check, ChevronDown, ChevronRight, Columns2, Copy, CornerDownLeft, Eraser, FileDown, FolderOpen, Frame, GitBranch, ImageIcon, ImageOff, ImagePlus, Images, Italic,
  Layers, Loader2, MessageSquare, MessageSquarePlus, MoreHorizontal, MousePointer2, Palette, Paperclip, PenTool, Pencil, Play, Plus, RefreshCw, RotateCcw, Send, SlidersHorizontal, Sparkles, Spline, Square,
  Shield, SquareDashed, Star, Swords, Trash2, Type, Wand2, X, ArrowUp, ArrowDown, ChevronLeft, ChevronsDown, ChevronsUp, Download, ExternalLink, Presentation, Grid3x3, Repeat,
} from 'lucide-react'
import '../index.css'
import { BusyFar, NoteText } from '../components/CardParts'
import { ContextLinkRow, FolderHeading, ModuleRow } from '../components/ContextDialog'
import { ProposalCard } from '../components/ContextProposal'
import { ArchiveTile } from '../components/ArchiveDialog'
import { MemoryNoteRow } from '../components/MemoryDialog'
import { CommandPreview, ConnectionRow, McpPreview, RoleRow, ToolRow } from '../components/AiProvidersDialog'
import { KeyForm, SignInButtons, SignInPane } from '../components/AiSignIn'
import { LinkForm, LinkPane } from '../components/AiLink'
import { Approximate, NoticeStrip, SetUpAi } from '../components/AiNotice'
import { HelpCard } from '../components/ErrorHelp'
import { AttachChip } from '../kinds/chatAttach'
import { ActionChips, PlanCard, ToolCallCard } from '../kinds/chat'
import clsx from 'clsx'
import type { AiState, ArchiveItem, LinkFlow, LinkPlan, SignInFlow } from '../lib/types'
import { CANVAS, SEL } from '../lib/palette'
import { IconButton, NumberField, PanelHeader, Section, Segmented, SliderField, Tabs, Toggle, ToolSlot } from '../components/ui'
import { DesignPanelDemo } from './DesignPanelDemo'
import { EditBarDemo } from './EditBarDemo'
import { BrushLibraryDemo, BrushStudioDemo } from './BrushDemo'
import { BarMenu, CardMenu, EditBar, EditHeader, EditLayers, LayerRow as EditLayerRow, type ExportSpec, type MenuItem } from '../components/EditMode'

// Literal class names so Tailwind generates them.
const SURFACES = [
  ['canvas', 'bg-canvas', 'The board'], ['panel', 'bg-panel', 'Sidebars, bars'], ['raised', 'bg-raised', 'Fields, popovers'],
  ['control', 'bg-control', 'Filled controls'], ['control-hover', 'bg-control-hover', 'Their hover'], ['control-on', 'bg-control-on', 'On / active'],
  ['hover', 'bg-hover', 'Plain hover'], ['press', 'bg-press', 'Plain press'], ['line', 'bg-line', 'Separators'], ['line-strong', 'bg-line-strong', 'Visible edges'],
]
const MEANING = [
  ['sel', 'bg-sel', 'Selection, focus, default button'], ['sel-fg', 'bg-sel-fg', 'Blue text'], ['ai', 'bg-ai', 'AI actions only'],
  ['ai-fg', 'bg-ai-fg', 'AI text'], ['warn', 'bg-warn', 'Warnings'], ['star', 'bg-star', 'Ratings'], ['danger', 'bg-danger', 'Errors, Delete'],
  ['success', 'bg-success', 'Done, final'], ['ref', 'bg-ref', 'References'], ['note', 'bg-note', 'Annotate'],
]
const TEXT = [['fg', 'text-fg', 'Titles, values'], ['fg-2', 'text-fg-2', 'Body'], ['fg-muted', 'text-fg-muted', 'Secondary, idle'], ['fg-faint', 'text-fg-faint', 'Hints'], ['fg-ghost', 'text-fg-ghost', 'Placeholders']]
const TYPE = [
  ['title1 22/28', 'text-title1 font-semibold', 'Rare display'], ['title2 17/22', 'text-title2 font-semibold', 'Page titles'],
  ['title3 15/20', 'text-title3 font-semibold', 'Dialog titles'], ['headline 13/20', 'text-body font-semibold', 'Panel titles'],
  ['body 13/20', 'text-body', 'Text people read, fields'], ['callout 12/16', 'text-callout', 'Controls, dense rows'], ['caption 11/14', 'text-caption', 'Labels, hints, counts'],
]
const RADII = [['xs 3', 'rounded-xs'], ['inner 4', 'rounded-inner'], ['field 6', 'rounded-field'], ['btn 6', 'rounded-btn'], ['pop 10', 'rounded-pop'], ['bar 14', 'rounded-bar'], ['sheet 14', 'rounded-sheet'], ['full', 'rounded-full']]
const SPACE = [['0.5 · 2', 'w-0.5'], ['1 · 4', 'w-1'], ['2 · 8', 'w-2'], ['3 · 12', 'w-3'], ['4 · 16', 'w-4'], ['5 · 20', 'w-5'], ['6 · 24', 'w-6'], ['8 · 32', 'w-8']]
const KINDS = ['btn', 'btn-primary', 'btn-ai', 'btn-danger', 'btn-ghost']
const DEMO_EXPORT: ExportSpec = { formats: [{ v: 'png', label: 'PNG', scaled: true }, { v: 'svg', label: 'SVG' }], format: 'png', scale: 2, scales: [1, 2, 4], title: 'Export the card', run: async () => {} }
const DEMO_SELECT: MenuItem[] = [{ label: 'Select all', keys: 'Ctrl+A', onClick: () => {} }, { label: 'Deselect', onClick: () => {} }, { label: 'Delete', keys: 'Del', sep: true, danger: true, onClick: () => {} }]

const NAV: [string, [string, string][]][] = [
  ['Foundations', [['colour', 'Colour'], ['type', 'Type'], ['spacing', 'Spacing'], ['radii', 'Radii'], ['materials', 'Materials']]],
  ['Controls', [['buttons', 'Buttons'], ['icon-buttons', 'Icon buttons'], ['chips', 'Chips and bar buttons'], ['fields', 'Fields'], ['choices', 'Choices'], ['numbers', 'Numbers']]],
  ['Patterns', [
    ['panel', 'Panel'], ['rows', 'List rows'], ['empty', 'Empty state'], ['context-bar', 'Context bar'], ['edit-mode', 'Edit mode'], ['edit-bar', 'Edit bar'], ['design-panel', 'Design panel'], ['prompt-bar', 'Prompt bar'],
    ['selection-toolbar', 'Selection toolbar'], ['shape-handles', 'Shape handles'], ['popover', 'Popover'], ['menu', 'Menu'], ['dialog', 'Dialog'], ['project-context', 'Project context'], ['project-memory', 'Project memory'], ['ai-providers', 'AI providers'], ['archive', 'Archive'], ['full-screen', 'Full-screen view'], ['feedback', 'Toasts and errors'], ['agent', 'Agent card'],
  ]],
]

/** One entry: a title, when to use it, the classes to copy and where the live one is, then the example. */
const SIGN_IN_PRESETS: AiState['presets'] = [
  { id: 'codex', name: 'Codex CLI', driver: 'cli', button: 'Sign in with ChatGPT' },
  { id: 'claude', name: 'Claude Code', driver: 'cli', button: 'Sign in to Claude Code' },
  { id: 'openai', name: 'OpenAI', driver: 'openai', keyPage: 'https://platform.openai.com/api-keys' },
]

const flowExample = (id: string, flow: Partial<SignInFlow>): SignInFlow => ({ id, name: 'Codex CLI', step: 'waiting', detail: '', ways: ['In the browser', 'With a code (another device)'], way: 0, since: 0, ...flow })

const SIGN_IN_EXAMPLES: SignInFlow[] = [
  flowExample('missing', { step: 'missing', detail: '"codex" is not installed', install: { page: 'https://example.com', script: 'https://example.com/install.ps1', run: 'powershell.exe -File {script}' } }),
  flowExample('waiting', { way: 1, url: 'https://example.com/device', code: 'ABCD-12345', paste: true }),
  flowExample('testing', { step: 'testing', account: 'someone@example.com' }),
  flowExample('done', { step: 'done', detail: 'Connected', assigned: ['text', 'image'] }),
  flowExample('failed', { step: 'failed', detail: 'Nobody signed in in time.', manual: 'codex login' }),
]

const LINK_PLAN: LinkPlan = {
  name: 'Picture server', summary: 'Makes pictures from a description.', source: { url: 'https://github.com/someone/picture-mcp', commit: '0123abc000000000000000000000000000000000' }, folder: 'C:\\Users\\you\\AssetStudio\\tools\\picture-server-1a2b3c',
  needs: [{ name: 'npm', found: true }, { name: 'uv', found: false, page: 'https://docs.astral.sh/uv/' }], steps: [{ argv: ['npm', 'install'], why: 'Its libraries' }, { argv: ['npm', 'run', 'build'], why: '' }],
  server: { transport: 'stdio', command: 'node', args: ['dist/index.js'], env: { API_KEY: '{secret}' } }, secrets: [{ where: 'env', name: 'API_KEY', label: 'Key of the picture service', optional: true }],
  manual: [{ text: 'Sign in to the service in the window it opens.', argv: ['npm', 'run', 'login'], command: 'npm.cmd --prefix C:/Users/you/AssetStudio/tools/pictures run login', signIn: true }], warnings: ['Automated use may be against the service’s terms.'],
}

const linkExample = (id: string, flow: Partial<LinkFlow>): LinkFlow => ({ id, link: LINK_PLAN.source.url, name: LINK_PLAN.name, step: 'review', detail: '', since: Date.now(), plan: LINK_PLAN, ...flow })

const LINK_EXAMPLES: LinkFlow[] = [
  linkExample('installing', { step: 'installing', detail: 'Step 1 of 2: npm install', log: 'added 104 packages' }),
  linkExample('review', {}),
  linkExample('manual', { step: 'manual', runs: { 0: { state: 'done', log: 'Sign in in the window that opened.' } } }),
  linkExample('confirm', { step: 'confirm', config: { transport: 'stdio', command: 'node', folder: 'C:\\Users\\you\\pictures', image: [{ tool: 'generate_image', args: { prompt: '{prompt}' }, output: [{ path: 'json.files.*', as: 'file' }] }] } }),
  linkExample('done', { step: 'done', detail: 'Connected: 3 tools', assigned: ['image'] }),
]

function Spec({ id, title, use, classes, source, children }: { id: string; title: string; use: string; classes?: string; source?: string; children: ReactNode }) {
  return (
    <section id={id} className="flex scroll-mt-6 flex-col gap-3 border-b border-line py-8">
      <h2 className="text-title2 font-semibold text-fg">{title}</h2>
      <p className="t-secondary max-w-2xl">{use}</p>
      {(classes || source) && (
        <div className="flex flex-col gap-1 rounded-pop bg-panel px-3 py-2">
          {classes && <code className="font-mono text-caption whitespace-pre-wrap text-fg-2">{classes}</code>}
          {source && <span className="text-caption text-fg-faint">Live: {source}</span>}
        </div>
      )}
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  )
}

/** A captioned example inside a spec. */
const Ex = ({ label, children, className }: { label?: string; children: ReactNode; className?: string }) => (
  <div className="flex flex-col gap-2">
    {label && <span className="t-hint">{label}</span>}
    <div className={className ?? 'flex flex-wrap items-center gap-2'}>{children}</div>
  </div>
)

const Swatch = ({ name, cls, note }: { name: string; cls: string; note: string }) => (
  <div className="flex w-28 flex-col gap-1">
    <div className={`h-12 rounded-field border border-line ${cls}`} />
    <span className="text-caption text-fg-2">{name}</span>
    <span className="text-caption text-fg-faint">{note}</span>
  </div>
)

/** A board-coloured backdrop, for what floats over the board. */
const Board = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={`relative overflow-hidden rounded-pop border border-line bg-canvas p-6 ${className ?? ''}`}>{children}</div>
)

function Foundations() {
  return (
    <>
      <Spec id="colour" title="Colour" use="Only token names, never raw Tailwind colours, white/black or hex. Chrome is neutral grey; an active tool is a grey fill; blue is selection, focus, the default button and the highlighted menu item; orange is only for what the AI does." classes="bg-panel · bg-control hover:bg-control-hover · text-fg-muted · border-line · bg-sel/15 (selected row) · bg-scrim/60 (over pictures)">
        <Ex label="Surfaces and fills"><div className="flex flex-wrap gap-3">{SURFACES.map(([n, c, u]) => <Swatch key={n} name={n} cls={c} note={u} />)}</div></Ex>
        <Ex label="Meaning"><div className="flex flex-wrap gap-3">{MEANING.map(([n, c, u]) => <Swatch key={n} name={n} cls={c} note={u} />)}</div></Ex>
        <Ex label="Text levels" className="flex flex-wrap gap-6 rounded-pop bg-panel p-4">
          {TEXT.map(([n, c, u]) => (
            <span key={n} className="flex flex-col">
              <span className={`text-body ${c}`}>{n}</span>
              <span className="text-caption text-fg-faint">{u}</span>
            </span>
          ))}
        </Ex>
      </Spec>
      <Spec id="type" title="Type" use="Inter, on the macOS scale. Weights: normal for text, medium for controls and emphasis, semibold for titles. Numbers that change use tabular-nums; shortcuts use .kbd." classes=".t-title (body semibold fg) · .t-secondary (callout fg-muted) · .t-hint (caption fg-faint) · .kbd">
        <div className="flex flex-col gap-2">
          {TYPE.map(([n, c, u]) => (
            <div key={n} className="flex items-baseline gap-4">
              <span className="w-28 shrink-0 text-caption text-fg-faint">{n}</span>
              <span className={`flex-1 ${c}`}>The quick brown fox jumps over the lazy dog</span>
              <span className="w-40 shrink-0 text-caption text-fg-faint">{u}</span>
            </div>
          ))}
        </div>
        <Ex>
          <span className="t-title">t-title</span>
          <span className="t-secondary">t-secondary</span>
          <span className="t-hint">t-hint</span>
          <span className="kbd">Ctrl+Enter</span>
          <span className="text-callout tabular-nums text-fg-2">1,024 × 768</span>
        </Ex>
      </Spec>
      <Spec id="spacing" title="Spacing and size" use="A 4 px grid: steps 0.5 (hairline only), 1, 2, 3, 4, 5, 6, 8. gap-1.5 (6 px) only between an icon and its label inside a control. Panel inset 12, popover 12, menu 4, text in a filled shape px-3 py-2. Controls 24 / 28 / 32 tall; icons 12 / 14 / 16." classes="px-3 (panel inset) · p-3 (popover) · p-1 (menu) · px-3 py-2 (bubble, toast) · gap-1 / gap-2 / gap-3 · h-6 / h-7 / h-8 · size-3 / size-3.5 / size-4">
        <div className="flex flex-wrap items-end gap-4">
          {SPACE.map(([n, c]) => (
            <div key={n} className="flex flex-col items-start gap-1">
              <div className={`h-8 bg-sel ${c}`} />
              <span className="text-caption text-fg-muted">{n}</span>
            </div>
          ))}
        </div>
        <Ex label="Control heights 24 · 28 · 32">
          <button className="btn btn-sm">24 small</button>
          <button className="btn">28 regular</button>
          <button className="btn btn-lg">32 large</button>
        </Ex>
      </Spec>
      <Spec id="radii" title="Radii" use="By role: xs for swatches and thumbnails in rows, inner for a fill inside a control (segment, menu item), field/btn for controls, pop for popovers, menus and cards in panels, bar for floating bars, sheet for dialogs. A shape inside another uses the outer radius minus the inset.">
        <div className="flex flex-wrap gap-4">
          {RADII.map(([n, c]) => (
            <div key={n} className="flex flex-col items-center gap-1">
              <div className={`size-14 border border-line-strong bg-control ${c}`} />
              <span className="text-caption text-fg-muted">{n}</span>
            </div>
          ))}
        </div>
      </Spec>
      <Spec id="materials" title="Materials and elevation" use="What floats over the board is translucent and blurred with a hairline and a shadow; dialogs are opaque. Nothing else casts a shadow." classes=".material-bar (floating bars) · .material-pop / .popover / .menu (popovers, menus, toasts) · .material-sheet (dialogs) · shadow-bar / shadow-pop / shadow-sheet">
        <Board className="checker flex flex-wrap items-start gap-6">
          <div className="material-bar flex h-11 items-center gap-1 px-2"><span className="px-2 text-callout text-fg-2">material-bar</span></div>
          <div className="material-pop px-3 py-2 text-callout text-fg-2">material-pop</div>
          <div className="material-sheet px-4 py-3 text-callout text-fg-2">material-sheet</div>
        </Board>
      </Spec>
    </>
  )
}

function Controls() {
  const [seg, setSeg] = useState<'fill' | 'stroke' | 'both'>('fill')
  const [on, setOn] = useState(true)
  const [num, setNum] = useState(24)
  const [slide, setSlide] = useState(60)
  const [opacity, setOpacity] = useState(0.8)
  return (
    <>
      <Spec id="buttons" title="Buttons" use="One shape, five kinds, three sizes; the states come with the class, never add your own. btn-primary is the default action of a dialog or bar (right-most); btn-ai only when the AI carries it out; btn-ghost for rows and bars. Never pad a button class in place: pick a size." classes="btn | btn-primary | btn-ai | btn-danger | btn-ghost  +  btn-sm | btn-lg  +  btn-icon (square)">
        {['btn-sm', '', 'btn-lg'].map((size) => (
          <Ex key={size} label={size || 'regular (28)'}>
            {KINDS.map((k) => (
              <button key={k} className={`${k} ${size}`}>
                <Copy className={size === 'btn-sm' ? 'size-3' : 'size-3.5'} />
                {k.replace('btn-', '').replace('btn', 'secondary')}
              </button>
            ))}
            <button className={`btn-ghost btn-icon ${size}`} title="Icon only">
              <Trash2 className={size === 'btn-sm' ? 'size-3' : 'size-4'} />
            </button>
          </Ex>
        ))}
        <Ex label="disabled">
          {KINDS.map((k) => (
            <button key={k} className={k} disabled>
              {k.replace('btn-', '').replace('btn', 'secondary')}
            </button>
          ))}
        </Ex>
        <Ex label="Split button (the prompt bar's Generate)">
          <div className="flex">
            <button className="btn-ai btn-lg rounded-r-none pr-3"><Sparkles className="size-4" /> Generate</button>
            <button className="btn-ai btn-lg btn-icon rounded-l-none border-l border-ink/20" aria-label="Choose"><ChevronDown className="size-4" /></button>
          </div>
        </Ex>
      </Spec>
      <Spec id="icon-buttons" title="Icon buttons" use="Square buttons with a tooltip label: tool 32 (tool strip), md 28 (panels, bars), sm 24 (rows). An on button is a grey fill." classes={'<IconButton icon={X} label="Close" size="tool | md | sm" on />'} source="components/ui/buttons.tsx">
        <Ex>
          <IconButton icon={MousePointer2} label="Select (tool, on)" size="tool" on />
          <IconButton icon={PenTool} label="Pen (tool)" size="tool" />
          <IconButton icon={Square} label="Shape (md)" />
          <IconButton icon={Wand2} label="Magic (sm)" size="sm" />
          <IconButton icon={Trash2} label="Disabled" disabled />
        </Ex>
      </Spec>
      <Spec id="tool-strip" title="Tool strip" use="Floats at the canvas's left, a column of 32 px tool buttons. The board's: Select (on by default) and Frame, a hairline, then New chat, New image and New vector card (one click makes the card in the middle of the view), then Notes (a hairline and its heading in note colour: Marker and Arrow mark in one slot, Text, Eraser) only while an image or vector card is selected. The other board tools (Hand, Card, the shapes, Pen, Pencil, Paint) have keys and no button. A slot with more than one tool has a corner triangle and a flyout. An open card has its own strip." classes={'material-bar flex flex-col gap-0.5 p-1 · <ToolSlot tools shown on tone onPick /> · divider: mx-1 my-0.5 h-px bg-line · heading: text-center text-caption font-medium text-note'} source="leafer/Controls.tsx (TOOLS, NEW, ToolStrip), components/ui/ToolSlot.tsx">
        <Ex>
          <div className="material-bar flex flex-col gap-0.5 p-1">
            <ToolSlot tools={[{ id: 'select', icon: MousePointer2, name: 'Select', keys: 'V' }]} shown="select" on onPick={() => {}} />
            <ToolSlot tools={[{ id: 'frame', icon: Frame, name: 'Frame', keys: 'Shift+F' }]} shown="frame" on={false} onPick={() => {}} />
            <div className="mx-1 my-0.5 h-px bg-line" />
            <ToolSlot tools={[{ id: 'chat', icon: MessageSquarePlus, name: 'New chat' }]} shown="chat" on={false} onPick={() => {}} />
            <ToolSlot tools={[{ id: 'image', icon: ImagePlus, name: 'New image' }]} shown="image" on={false} onPick={() => {}} />
            <ToolSlot tools={[{ id: 'vector', icon: Spline, name: 'New vector card' }]} shown="vector" on={false} onPick={() => {}} />
            <div className="mx-1 my-0.5 h-px bg-line" />
            <div className="cursor-default select-none text-center text-caption font-medium text-note">Notes</div>
            <ToolSlot label="Annotate" tools={[{ id: 'draw', icon: Pencil, name: 'Marker', keys: 'D' }, { id: 'markArrow', icon: ArrowUpRight, name: 'Arrow mark', keys: 'A' }]} shown="draw" on={false} tone="text-note" onPick={() => {}} />
            <ToolSlot tools={[{ id: 'text', icon: Type, name: 'Text', keys: 'T' }]} shown="text" on={false} tone="text-note" onPick={() => {}} />
            <ToolSlot tools={[{ id: 'eraser', icon: Eraser, name: 'Eraser', keys: 'E' }]} shown="eraser" on={false} tone="text-note" onPick={() => {}} />
          </div>
        </Ex>
      </Spec>
      <Spec id="chips" title="Chips and bar buttons" use="Chips are small filled toggles and tags (hints, presets, sizes). Bar buttons are borderless buttons in floating bars and toolbars. In the 32 px context bar use the small height." classes="chip (+ chip-on | chip-ai) · bar-btn (+ bar-btn-on) · bar-btn h-6 (context bar) · chip-select (a select styled as a chip)">
        <Ex>
          <button className="chip">Chip</button>
          <button className="chip chip-on">Chip on</button>
          <button className="chip chip-ai"><Play className="size-3.5" /> Run plan: Herb garden · 1 step</button>
          <select className="chip-select"><option>gpt-image</option></select>
        </Ex>
        <Ex>
          <button className="bar-btn"><Palette className="size-3.5" /> Style</button>
          <button className="bar-btn bar-btn-on"><SlidersHorizontal className="size-3.5" /> ×1 · 16:9 · Med</button>
          <button className="bar-btn btn-icon justify-center" aria-label="Enhance"><Wand2 className="size-4" /></button>
          <button className="bar-btn" disabled>Disabled</button>
        </Ex>
      </Spec>
      <Spec id="fields" title="Fields" use="28 px, raised, with the accent ring on focus. Label above in caption (.lbl). A search box is a field-shaped label with an icon. Small fields in rows: field h-6 py-0 text-callout." classes={'<label className="lbl">Name<input className="field" /></label> · select.field · textarea.field · field h-6 py-0 text-callout'} source="panels/Assets.tsx (search), components/SettingsDialog.tsx">
        <div className="grid max-w-2xl grid-cols-2 gap-4">
          <label className="lbl">Name<input className="field" placeholder="Card name" /></label>
          <label className="lbl">Mode<select className="field"><option>Normal</option><option>Multiply</option></select></label>
          <label className="lbl col-span-2">Prompt<textarea className="field h-20" placeholder="Describe the picture…" /></label>
          <label className="flex h-7 items-center gap-2 rounded-field border border-line bg-raised px-2 transition focus-within:border-sel/70 focus-within:ring-3 focus-within:ring-sel/30">
            <Type className="size-3.5 text-fg-faint" />
            <input className="w-full bg-transparent text-body text-fg outline-none placeholder:text-fg-ghost" placeholder="Search labels, prompts, tags" />
          </label>
          <input className="field h-6 py-0 text-callout" placeholder="Small field in a row" />
          <label className="flex items-center gap-2 text-callout text-fg-2"><input type="checkbox" defaultChecked /> Checkbox</label>
          <input className="field" disabled value="Disabled" readOnly />
        </div>
      </Spec>
      <Spec id="choices" title="Choices" use="One of a few: Segmented (24 or 28). An on/off option: Toggle. Tabs only switch a panel's view." classes={'<Segmented options value onChange size="sm | md" /> · <Toggle on onChange> · <Tabs tabs value onChange />'} source="components/ui/buttons.tsx, Tabs.tsx">
        <div className="grid max-w-2xl grid-cols-2 gap-4">
          <Segmented value={seg} onChange={setSeg} size="md" options={[{ value: 'fill', label: 'Fill' }, { value: 'stroke', label: 'Stroke' }, { value: 'both', label: 'Both' }]} />
          <Segmented value={seg} onChange={setSeg} options={[{ value: 'fill', icon: Bold, title: 'Fill' }, { value: 'stroke', icon: Italic, title: 'Stroke' }, { value: 'both', label: 'Both' }]} />
          <div className="flex gap-1">
            <Toggle on={on} onChange={setOn}>Pressure</Toggle>
            <Toggle on={!on} onChange={(v) => setOn(!v)}>Smooth</Toggle>
          </div>
        </div>
      </Spec>
      <Spec id="numbers" title="Numbers" use="Every number in a panel, bar or dialog is a NumberField. At rest it is plain text with a dotted underline, no box. Press and drag sideways to scrub it like an invisible slider. A press without a drag turns it into a box to type in, with a slider under it when it has a range. While the box is active: ↑ ↓ step by 1, Shift by 0.1, Ctrl by 10 (scrubbing takes the same keys); Enter or a click elsewhere applies, Esc puts the value back. Label it only when the row doesn't already say what it is (a layer's opacity needs no label; put the name in the tooltip). SliderField is for panels with room for a full slider." classes={'<NumberField value onChange onDone /> · label="W" unit="px" · min max step (value units) · scale={100} unit="%" (a 0–1 value as %) · width="sm" · <SliderField label value min max format onChange />'} source="components/ui/fields.tsx; leafer/paint/PaintLayersPanel.tsx (opacity), leafer/paint/PaintControls.tsx (brush)">
        <div className="grid max-w-2xl grid-cols-2 gap-6">
          <Ex label="Labelled, in a bar or panel">
            <NumberField label="W" value={num} min={1} max={4096} onChange={(v) => setNum(Math.round(v))} unit="px" />
            <NumberField label="H" value={null} onChange={setNum} unit="px" />
            <NumberField label="Angle" value={0} onChange={() => {}} unit="°" disabled />
          </Ex>
          <Ex label="No label: a layer row (blend mode, opacity)">
            <div className="flex w-56 items-center gap-2 rounded-btn border border-sel/60 bg-control p-1">
              <select className="field h-6 w-auto min-w-0 py-0 text-callout"><option>Normal</option><option>Multiply</option></select>
              <NumberField className="ml-auto" title="Opacity" value={opacity} min={0} max={1} step={0.01} scale={100} unit="%" onChange={setOpacity} />
            </div>
          </Ex>
          <Ex label="In a dialog, under its label">
            <div className="lbl">Parallel jobs<NumberField value={num} min={1} max={64} onChange={(v) => setNum(Math.round(v))} /></div>
          </Ex>
          <SliderField label="Opacity" value={slide} min={0} max={100} format={(v) => `${v}%`} onChange={setSlide} />
        </div>
      </Spec>
    </>
  )
}

/** An asset row as in panels/Assets.tsx. */
const LayerRow = ({ name, selected, busy, error, final }: { name: string; selected?: boolean; busy?: boolean; error?: boolean; final?: boolean }) => (
  <button className={`flex w-full items-center gap-2 py-1 pr-3 pl-8 text-left text-callout transition ${selected ? 'bg-sel/15' : 'hover:bg-hover'}`}>
    <div className="checker grid size-7 shrink-0 place-items-center overflow-hidden rounded-xs"><Layers className="size-4 text-fg-faint" /></div>
    <span className="min-w-0 flex-1 truncate text-fg">{name}</span>
    {busy && <Loader2 className="size-3.5 shrink-0 animate-spin text-ai" />}
    {error && <AlertTriangle className="size-3.5 shrink-0 text-danger" />}
    {final && <Check className="size-3.5 shrink-0 text-success" />}
  </button>
)

function Patterns() {
  const [tab, setTab] = useState<'a' | 'b' | 'c'>('a')
  const [dialog, setDialog] = useState(false)
  return (
    <>
      <Spec id="panel" title="Panel" use="Sidebars: a 40 px PanelHeader (kind icon, name, buttons), Tabs when it has views, then folding Sections (32 px header, content at the 12 px inset)." classes={'<PanelHeader icon> · <Tabs> · <Section title id actions flush>'} source="components/ui/PanelHeader.tsx, fields.tsx (Section), panels/Inspector.tsx">
        <div className="flex w-72 flex-col overflow-hidden rounded-pop border border-line bg-panel">
          <PanelHeader icon={Square}>
            <span className="t-title flex-1">gen_12</span>
            <IconButton icon={Trash2} label="Delete" size="sm" />
          </PanelHeader>
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'a', label: 'Versions' }, { value: 'b', label: 'Details' }, { value: 'c', label: 'History' }]} />
          <Section title="Colour" actions={<IconButton icon={Pencil} label="Edit" size="sm" />}>
            <p className="t-secondary">Section content sits at the 12 px panel inset.</p>
          </Section>
          <Section title="Brush" defaultOpen={false}>
            <p className="t-secondary">Folded.</p>
          </Section>
        </div>
      </Spec>

      <Spec id="rows" title="List rows" use="Rows run edge to edge; text starts at the 12 px inset (nested rows indent to 32). Hover is bg-hover, the selected row bg-sel/15. Row actions are sm icon buttons that take no room until the row is hovered (hidden group-hover:flex). Status icons at the end: spinner ai, warning danger, check success." classes="group flex items-center gap-2 py-1 pr-2 pl-3 hover:bg-hover · selected: bg-sel/15 · thumbnails: checker rounded-xs · actions: hidden shrink-0 group-hover:flex" source="panels/Assets.tsx, panels/EditPanel.tsx, panels/Library.tsx, studio/Runs.tsx">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Ex label="Group header and asset rows (Assets)" className="flex w-full flex-col overflow-hidden rounded-pop border border-line bg-panel py-1">
            <div className="group flex h-7 items-center gap-1 px-3 text-callout text-fg-muted hover:bg-hover">
              <button className="grid size-4 place-items-center rounded-inner text-fg-faint transition hover:text-fg"><ChevronDown className="size-3" /></button>
              <span className="flex min-w-0 flex-1 items-center gap-1.5"><Frame className="size-3.5 shrink-0 text-fg-faint" /><span className="truncate font-medium">Canvas</span></span>
              <span className="text-caption tabular-nums text-fg-ghost">4</span>
            </div>
            <LayerRow name="Herb garden layout" selected />
            <LayerRow name="Hanging basket" busy />
            <LayerRow name="Watering can" error />
            <LayerRow name="Seed tray" final />
          </Ex>
          <Ex label="Version rows (Inspector)" className="flex w-full flex-col overflow-hidden rounded-pop border border-line bg-panel">
            <div className="flex h-8 items-center gap-1 px-3 text-caption font-medium text-fg-2">
              Versions <span className="font-normal text-fg-ghost">2</span>
              <button className="btn-ghost btn-sm ml-auto"><Columns2 className="size-3" /> Compare</button>
            </div>
            {[['v2', 'Edit', 'make it more stylized', true, ''], ['v1', 'Branched', '24/10/2026, 10:12:04', false, 'ref_bench_01']].map(([v, op, p, active, src]) => (
              <div key={String(v)} className={`group flex items-center gap-2 py-1 pr-2 pl-3 ${active ? 'bg-sel/15' : 'hover:bg-hover'}`}>
                <div className={`checker size-9 shrink-0 rounded-xs border ${active ? 'border-sel' : 'border-line'}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 whitespace-nowrap text-callout text-fg">{v} <span className="truncate text-fg-faint">{op}</span><Pencil className="size-3 shrink-0 text-fg-muted" /></div>
                  <div className="truncate text-caption text-fg-faint">{p}</div>
                </div>
                {src && <button className="max-w-[40%] shrink-0 truncate text-caption text-fg-faint group-hover:hidden hover:text-fg hover:underline">from {src}</button>}
                <div className="hidden shrink-0 group-hover:flex">
                  <IconButton size="sm" icon={RotateCcw} label="Restore" />
                  <IconButton size="sm" icon={Copy} label="Copy" />
                </div>
              </div>
            ))}
          </Ex>
          <Ex label="Two-line rows (Presets)" className="flex w-full flex-col overflow-hidden rounded-pop border border-line bg-panel py-1">
            {[['Hand-painted stylised', 'stylised hand-painted game art, soft painterly textures, chunky readable shapes', true, false], ['Top light', 'Re-light with soft, even light coming from directly above', false, true]].map(([n, d, active, fav]) => (
              <div key={String(n)} className={`group flex items-start gap-2 py-1 pr-2 pl-3 transition ${active ? 'bg-sel/15' : 'hover:bg-hover'}`}>
                <button className="min-w-0 flex-1 text-left">
                  <div className={`flex items-center gap-1.5 text-body ${active ? 'text-fg' : 'text-fg-2'}`}><Sparkles className="size-3.5 shrink-0" /><span className="truncate">{n}</span></div>
                  <div className="line-clamp-2 text-caption leading-snug text-fg-faint">{d}</div>
                </button>
                <button className={`btn-ghost btn-sm btn-icon ${fav ? '' : 'hidden group-hover:inline-flex'}`}><Star className={`size-3.5 ${fav ? 'fill-star text-star' : 'text-fg-faint'}`} /></button>
                <div className="hidden shrink-0 group-hover:flex">
                  <IconButton size="sm" icon={Pencil} label="Edit" />
                  <IconButton size="sm" icon={Trash2} label="Delete" />
                </div>
              </div>
            ))}
          </Ex>
          <Ex label="Run rows (Runs list)" className="flex w-full flex-col rounded-pop border border-line bg-panel px-3 py-2">
            <div className="mb-1 flex items-center">
              <span className="text-callout font-medium text-fg-muted">Runs</span>
              <button className="btn-ghost btn-sm ml-auto"><Ban className="size-3" /> Cancel all</button>
            </div>
            {[['Herb Garden Concept', 'done'], ['Animation', 'running'], ['Vectorize', 'failed']].map(([n, st]) => (
              <div key={n} className="border-b border-line py-2 last:border-b-0">
                <div className="flex items-center gap-2">
                  <ChevronRight className="size-3.5 text-fg-faint" />
                  {st === 'running' && <Loader2 className="size-3.5 animate-spin text-ai" />}
                  <span className="min-w-0 flex-1 truncate text-body text-fg">{n}</span>
                  {st === 'done' && <Check className="size-3.5 shrink-0 text-success" />}
                  {st === 'failed' && <span className="text-caption text-danger">Failed</span>}
                  {st === 'running' && <button className="btn-ghost btn-sm btn-icon"><Square className="size-3" /></button>}
                </div>
              </div>
            ))}
          </Ex>
        </div>
      </Spec>

      <Spec id="empty" title="Empty state" use="A panel with nothing to show: a title3 title, a caption-level summary, then one sentence on what to do. Lists with no results show one body line in fg-faint." classes="flex flex-col p-3 text-body text-fg-faint · title: mb-1 text-title3 font-semibold text-fg" source="panels/Inspector.tsx, panels/Assets.tsx">
        <div className="flex w-72 flex-col rounded-pop border border-line bg-panel p-3 text-body text-fg-faint">
          <div className="mb-1 text-title3 font-semibold text-fg">Demo Project</div>
          <div className="mb-4">24 cards · 1 frames</div>
          <p>Select a card to see its versions and actions. Drop or paste images on the canvas to add them.</p>
        </div>
      </Spec>

      <Spec id="context-bar" title="Context bar" use="The 32 px row under the top bar for the current tool or the open card. Small controls only (24 px); groups split by BarSep. For an open card it is the edit mode's bar (see Edit mode): the card and Selection menus at the left, the tool and its options, the hint, then Done (btn-primary btn-sm) at the right end; Esc does the same as Done." classes="flex h-8 items-center gap-2 border-b border-line bg-panel px-3 text-callout text-fg-muted · btn-ghost btn-sm · bar-btn h-6 · IconButton size=sm · BarSep · btn-primary btn-sm ml-auto" source="studio/contextBar.tsx, components/EditMode.tsx (EditBar), kinds/video.tsx">
        <div className="flex h-8 items-center gap-2 overflow-hidden rounded-pop border border-line bg-panel px-3 text-callout text-fg-muted">
          <span className="btn-group">
            <CardMenu icon={Pencil} name="gen_12 v1" exporter={DEMO_EXPORT} />
            <BarMenu label="Selection" icon={SquareDashed} items={DEMO_SELECT} />
          </span>
          <span className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
          <span className="text-fg-2">Brush</span>
          <button className="chip">Textured <ChevronDown className="size-3" /></button>
          <button className="bar-btn bar-btn-on h-6">Size</button>
          <button className="btn-ghost btn-sm"><SlidersHorizontal className="size-3" /> Brush settings</button>
          <span className="ml-auto" />
          <button className="btn-primary btn-sm">Done</button>
        </div>
      </Spec>

      <Spec id="edit-mode" title="Edit mode" use="An open card (Image edit, Vector edit) has one layout, so the modes read the same. Top: the context bar has the card menu (its name; Import…, Export…) and the Selection menu at the left, then the tool on, its options and its hint, snapping at the right and Done last. The tool strip floats at the canvas's left. Left sidebar: Layers, a header with the count and buttons for the selected layers (new, group, delete), then LayerRows (fold, name, double-click to rename, lock and eye on hover, drag to reorder). Right sidebar: EditHeader (card name, mode), then Sections for what is selected and what can be done to it. Tool settings never go in the sidebars (a popover from the bar: Brush settings). A hidden sidebar's panel floats over the canvas on its side (EditFloat)." classes={'<EditBar menus={<><CardMenu icon name items exporter /><BarMenu label=\"Selection\" items /></>} tool hint trailing done> options </EditBar> · <EditLayers count actions> <LayerRow name selected hidden locked open drop onRename onToggleHidden onToggleLock /> </EditLayers> · <EditHeader icon name mode /> + <Section> · <EditFloat side>'} source="components/EditMode.tsx; leafer/paint/PaintControls.tsx, PaintLayersPanel.tsx; leafer/vector/VectorOverlay.tsx; kinds/vectorEdit.tsx">
        <div className="flex flex-col overflow-hidden rounded-pop border border-line bg-canvas">
          <div className="flex h-8 items-center gap-2 border-b border-line bg-panel px-3 text-callout text-fg-muted">
            <EditBar
              menus={<><CardMenu icon={PenTool} name="Garden Sign" items={[{ label: 'Import SVG…', onClick: () => {} }]} exporter={DEMO_EXPORT} /><BarMenu label="Selection" icon={SquareDashed} items={DEMO_SELECT} /></>}
              tool="Rectangle"
              hint="Drag to draw · Shift for a square"
              trailing={<IconButton icon={MousePointer2} size="sm" label="Snapping" on />}
              done={{ title: 'Close the card', onClick: () => {} }}
            >
              <span className="text-fg-faint">Next shape</span>
            </EditBar>
          </div>
          <div className="flex h-72">
            <div className="flex w-56 shrink-0 flex-col border-r border-line bg-panel">
              <EditLayers count={3} actions={<><IconButton size="sm" icon={Layers} label="Group" /><IconButton size="sm" icon={Trash2} label="Delete" /></>}>
                <EditLayerRow name="Banner" open onToggleHidden={() => {}} onToggleLock={() => {}} onRename={() => {}} />
                <EditLayerRow name="Cloth" depth={1} selected onToggleHidden={() => {}} onToggleLock={() => {}} onRename={() => {}} />
                <EditLayerRow name="Pole" depth={1} locked onToggleHidden={() => {}} onToggleLock={() => {}} onRename={() => {}} />
                <EditLayerRow name="Shadow" hidden onToggleHidden={() => {}} onToggleLock={() => {}} onRename={() => {}} />
              </EditLayers>
            </div>
            <div className="relative min-w-0 flex-1">
              <div className="material-bar absolute left-3 top-1/2 flex -translate-y-1/2 flex-col gap-0.5 p-1">
                <IconButton icon={MousePointer2} size="tool" label="Select" />
                <IconButton icon={Square} size="tool" label="Rectangle" on />
                <IconButton icon={PenTool} size="tool" label="Pen" />
              </div>
            </div>
            <div className="flex w-64 shrink-0 flex-col border-l border-line bg-panel">
              <EditHeader icon={PenTool} name="Garden Sign" mode="Vector edit" />
              <Section title="Transform">
                <p className="t-secondary">What is selected: its fields.</p>
              </Section>
              <Section title="Path">
                <p className="t-secondary">What can be done to it.</p>
              </Section>
            </div>
          </div>
        </div>
      </Spec>

      <Spec id="edit-bar" title="Edit bar" use="The context bar of an open card (Image edit, Vector edit), with the Design panel's rules in its 32 px row. Every control is 24 px. Things that belong together share one box or one strip: the card and Selection menus; a brush's Size | Hardness and Opacity | Flow; the brush colour, the swap and the second colour; the next shape's Fill | Stroke | Width; the point tools; the handle modes; Join | Split; the snapping switches. Groups stand 8 px apart, with a hairline between the menus and the tool. A label for a strip sits just before it (Pressure, Handles); the tool's name comes first, its hint last in fg-faint. The one on in a strip is filled (control-on). Done stays btn-primary btn-sm at the right end." classes={'bar: flex h-8 items-center gap-2 px-3 · menus: <span className=\"btn-group\"> btn-ghost btn-sm rounded-none ×2 </span> · numbers: <Box className=\"w-auto shrink-0\"> <Num fixed label value /> … </Box> · colours: Box with ColorPicker inset · strips: btn-group of IconButton size sm or <StripButton on> (a .btn-group row is 24 px: its buttons fill it) · labels: <BarLabel> · one button: btn-outline btn-sm · Done: btn-primary btn-sm'} source="components/EditMode.tsx (EditBar joins CardMenu and BarMenu; StripButton, BarLabel), components/PropGrid.tsx (Box, Num), leafer/paint/PaintControls.tsx (PaintBar), leafer/vector/VectorOverlay.tsx (VectorEditBar, PointTools, VectorStyleBar, SnapToggles); the example: design/EditBarDemo.tsx">
        <EditBarDemo />
      </Spec>

      <Spec id="brush-library" title="Brush library" use="Image edit's brushes, after Procreate's library, from the bar's brush button (a select-box with the brush's name). A popover with the sets at the left (rows, the open one bg-sel/15) and Import… at their foot (Procreate .brush / .brushset and Photoshop .abr; files dropped on the popover import too), and the set's brushes at the right under a 40 px header with the set's name, New brush and, for a set of your own, Delete. A brush row is its stroke drawn by the engine (160 × 36), its name and where it came from (Changed, From Procreate, From Photoshop); on hover Edit (Brush Studio), Duplicate, Reset (a changed built-in) and Delete (yours). Click picks it for the current tool (each paint tool keeps its own brush); double-click edits it." classes={'popover fixed flex h-[420px] w-[520px] flex-row gap-0 p-0 · sets: w-36 border-r border-line, rows flex items-center gap-2 py-1 pr-2 pl-3 text-callout hover:bg-hover (open: bg-sel/15 text-fg) · import: border-t border-line p-1 + btn-ghost btn-sm · header: flex h-10 items-center gap-2 border-b border-line pr-2 pl-3 · brush row: group flex items-center gap-2 py-1 pr-2 pl-3 hover:bg-hover + <StrokeImage brush /> + actions hidden group-hover:flex IconButton size=sm'} source="leafer/paint/BrushPicker.tsx (BrushButton, Library, StrokeImage), leafer/paint/pad.ts (strokePreview); the example: design/BrushDemo.tsx">
        <BrushLibraryDemo />
      </Spec>

      <Spec id="brush-studio" title="Brush Studio" use="Every setting of a brush, after Procreate's Brush Studio, in a dialog (from the bar's Brush Studio button, or a library row's Edit). Three columns: the sections (Stroke path, Stabilisation, Taper, Shape, Grain, Dynamics, Pen, Properties, About) as rows, the open section's settings (SliderFields in captioned groups, Toggles side by side, a Segmented for a mode, image pickers as 40 px tiles with Import image…), and the drawing pad, which paints with the brush as it is (pen pressure and tilt too) on bg-canvas with the colour and Clear under it. Cancel and Done at the bottom right; Esc or a click outside cancels." classes={'material-sheet flex h-[640px] w-[980px] flex-col p-4 · body: flex min-h-0 flex-1 gap-4 · sections: w-36, rows rounded-inner px-3 py-1 text-callout (open: bg-sel/15 text-fg) · settings: w-72 flex-col gap-3, groups flex-col gap-2 under text-caption font-medium text-fg-2 · tiles: grid grid-cols-6 gap-1, size-10 rounded-xs bg-canvas ring-1 ring-line (picked: ring-2 ring-sel) · pad: flex-1 rounded-pop bg-canvas ring-1 ring-line · footer: mt-4 flex justify-end gap-2'} source="leafer/paint/BrushStudio.tsx; the example: design/BrushDemo.tsx">
        <BrushStudioDemo />
      </Spec>

      <Spec id="design-panel" title="Design panel" use="Vector edit's Inspector for the selection, after Figma. Sections in Figma's order: the align row, Position, the live shape's own (Star, Polygon, Ellipse), Appearance, Fill, Stroke, Effects, then Actions. Containers follow proximity: fields that belong together share one box split by hairlines (X | Y, W | H, Points | Ratio, Radius | Smooth, Blur | Spread, Dash | Gap, a paint's kind | opacity), the way the booleans share one strip; a field that stands alone has its own box (rotation, opacity, weight, a select). Buttons are bordered the same way: joined in one btn-group when they belong together (align, flips, eye and remove, booleans, the Actions list), alone when they don't (the ratio lock, the stroke's sliders, a section's +). Spaced by proximity: boxes 4 px apart both ways, groups in a section 8 px apart; a label outside a box takes a 48 px column so the boxes after it line up, and a paint's detail rows sit under its kind box. A swatch inside a box is inset (18 px, 2 px in, rounded-inner) (X Y W H, then rotation; offset and blur, then colour, blend and cut out); sections split by their 32 px headers and rules. A section that adds things (Fill, Stroke, Effects) has a + in its header. A paint is one row: swatch, kind and opacity, then eye and remove at the far end. The stroke's weight and position show; ends, joins, dashes, arrows, profile and brush open from its sliders button. An effect is one row the same way (fold, name, main value … eye, remove); open, its settings hang right under it on a hairline, and effects are 8 px apart." classes={'<Grid cols3? gap?> <Box wide> <Num label value /> <Num label value /> </Box> · <Box wide> <Pick label value options /> <Pick … /> </Box> · <Prop label | icon value unit onChange onDone /> (one Num in its own Box) <Choice label? value options /> (select-box) <PropRow label> … </PropRow> </Grid> · field-box · btn-outline btn-sm · <IconButton size=\"sm\" outline /> · <span className=\"btn-group\"> IconButtons size sm </span> · header add: <PlusMenu label items? onAdd /> · effect settings: ml-2 border-l border-line pl-3'} source="leafer/vector/DesignPanel.tsx; components/PropGrid.tsx (Grid, Box, Num, Pick, Prop, Choice, PropRow, ItemRow, PlusMenu), index.css (field-box, select-box, select-bare, btn-outline, btn-group); the example: design/DesignPanelDemo.tsx">
        <div className="flex flex-wrap items-start gap-6">
          <Ex label="One star selected (drop shadow open; the stroke's sliders show the rest)" className="flex">
            <DesignPanelDemo />
          </Ex>
          <Ex label="Two shapes selected (a gradient fill; booleans in Actions)" className="flex">
            <DesignPanelDemo multi />
          </Ex>
        </div>
      </Spec>

      <Spec id="prompt-bar" title="Prompt bar" use="The main floating bar: one material-bar, 720 px max, with its chips row, the text, and a toolbar row of bar buttons ending in the AI action (btn-ai btn-lg, split when it has modes). Rows share the 12 px inset. Each selected card is a chip: an edited card is a target chip (ai tint), a reference a neutral chip; ⇄ on either swaps its role (× on a reference's corner, on hover, leaves it out). The text stays as it is when the selection changes." classes="material-bar flex w-full max-w-[720px] flex-col · chips: flex flex-wrap gap-2 px-3 pt-3 · target chip: h-10 rounded-pop bg-ai/10 ring-1 ring-ai/35 · reference chip: group relative h-10 rounded-pop bg-control/60 pr-1 ring-1 ring-line-strong · ⇄: btn-ghost btn-sm btn-icon · toolbar: bar-btn … btn-ai btn-lg" source="studio/PromptBar.tsx">
        <Board className="flex justify-center">
          <div className="material-bar flex w-full max-w-[720px] flex-col">
            <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
              <span className="flex h-10 min-w-0 items-center gap-2 rounded-pop bg-ai/10 py-1 pr-1 pl-1 ring-1 ring-ai/35">
                <span className="checker size-8 rounded-btn" />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="text-caption text-ai-fg/80">Editing</span>
                  <span className="max-w-40 truncate text-callout font-medium text-fg">gen_12 v1</span>
                </span>
                <button className="btn-ghost btn-sm btn-icon ml-1" aria-label="Use as reference"><ArrowLeftRight className="size-3" /></button>
              </span>
              <span className="group relative flex h-10 items-center gap-2 rounded-pop bg-control/60 py-1 pr-1 pl-1 ring-1 ring-line-strong">
                <span className="checker size-8 rounded-btn" />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="text-caption text-fg-faint">Reference</span>
                  <span className="max-w-28 truncate text-callout text-fg-2">teapot</span>
                </span>
                <button className="btn-ghost btn-sm btn-icon" aria-label="Edit it instead"><ArrowLeftRight className="size-3" /></button>
              </span>
              <span className="chip"><Sparkles className="size-3" /> Hand-painted <X className="size-3" /></span>
            </div>
            <div className="px-3 py-3 text-body text-fg-ghost">Edit gen_12 v1 with the reference…</div>
            <div className="flex items-center gap-1 px-2 pb-2">
              <button className="bar-btn"><Palette className="size-3.5" /> Style <span className="text-fg-faint">1</span></button>
              <button className="bar-btn"><SlidersHorizontal className="size-3.5" /> Agent · Med</button>
              <button className="bar-btn btn-icon justify-center" aria-label="Enhance"><Wand2 className="size-4" /></button>
              <div className="ml-auto flex">
                <button className="btn-ai btn-lg rounded-r-none pr-3"><Palette className="size-4" /> Restyle</button>
                <button className="btn-ai btn-lg btn-icon rounded-l-none border-l border-ink/20" aria-label="Mode"><ChevronDown className="size-4" /></button>
              </div>
            </div>
          </div>
        </Board>
      </Spec>

      <Spec id="chat-mode" title="Chat mode" use="A mode of the prompt bar (the ▾ beside Generate: Generate, Explore, Chat, Agent) for talking before making. Whatever is selected is only talked about: the bar edits, makes and animates nothing, and the cards go along as what the chat is about. A banner row under the chips says so (an ai-tint pill with the MessageSquare icon, and × to go back to Generate); the action button is Chat (btn-ai btn-lg) and starts a briefing chat beside the selection, which is then selected, so the next message replies in it (the Replying in chip, then Reply). The agent summarizes the plan using sensible defaults and immediately proposes a one-click run plan (and/or next-step actions) in one response, updating it on every follow-up edit." classes="banner: flex h-8 min-w-0 flex-1 items-center gap-2 rounded-pop bg-ai/10 px-3 ring-1 ring-ai/35 text-callout text-ai-fg · leave: btn-ghost btn-sm btn-icon · action: btn-ai btn-lg (MessageSquare size-4, Chat)" source="studio/PromptBar.tsx (talk), server chat.ts (BRIEF_RULES), recipes.ts (planFromGoal chat)">
        <Board className="flex justify-center">
          <div className="material-bar flex w-full max-w-[720px] flex-col">
            <div className="flex items-center gap-2 px-3 pt-3">
              <span className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-pop bg-ai/10 px-3 ring-1 ring-ai/35 text-callout text-ai-fg">
                <MessageSquare className="size-4 shrink-0" />
                <span className="min-w-0 truncate">Chat mode: discuss edits and get an immediate run plan, without auto-running · 1 card along</span>
              </span>
              <button className="btn-ghost btn-sm btn-icon" aria-label="Leave Chat mode"><X className="size-3" /></button>
            </div>
            <div className="px-3 py-3 text-body text-fg-ghost">Tell the agent what you need, the selected cards included: it asks before it makes anything…</div>
            <div className="flex items-center gap-1 px-2 pb-2">
              <div className="ml-auto flex">
                <button className="btn-ai btn-lg rounded-r-none pr-3"><MessageSquare className="size-4" /> Chat</button>
                <button className="btn-ai btn-lg btn-icon rounded-l-none border-l border-ink/20" aria-label="Mode"><ChevronDown className="size-4" /></button>
              </div>
            </div>
          </div>
        </Board>
      </Spec>

      <Spec id="selection-toolbar" title="Selection toolbar" use="Floats under the selection: a material-bar of bar buttons, AI actions tinted orange, ⋯ for the same list as the right-click menu." classes="material-bar flex items-center gap-0.5 p-1 · bar-btn · AI: bar-btn bg-ai/15 text-ai-fg hover:bg-ai/25" source="leafer/SelectionToolbar.tsx">
        <Board className="flex justify-center">
          <div className="material-bar flex items-center gap-0.5 p-1">
            <button className="bar-btn bg-ai/15 text-ai-fg hover:bg-ai/25 hover:text-ai-fg"><Sparkles className="size-3.5" /> Edit</button>
            <button className="bar-btn text-fg-2"><Pencil className="size-3.5" /> Masked edit…</button>
            <IconButton icon={MoreHorizontal} label="More actions" />
          </div>
        </Board>
      </Spec>

      <Spec id="shape-handles" title="Shape handles" use="Dots drawn over a selected live shape in an open vector card (Select tool), to drag its settings as in Figma: a rectangle's corner radius (one dot inside each corner, at the centre of the corner's curve), a polygon's or star's radius (inside the top point), sides or points (on the next point: drag it round the centre), a star's ratio (on an inner point), an ellipse's arc end and start (on the rim) and its hole. They stay 12 px clear of the resize handles and hide on shapes under 40 px. While one is dragged its value shows by the pointer in a blue pill. Shift snaps angles to 15° and ratios to 5%. A drag is one undo step." classes="SVG over the board: circle r=4 fill CANVAS.handle stroke SEL 1.5, hit circle r=8 · readout: rounded-full bg-sel px-2 text-caption font-medium tabular-nums text-on-accent" source="leafer/vector/shapeHandles.ts, leafer/vector/VectorOverlay.tsx (ShapeHandles)">
        <Board className="flex justify-center gap-12">
          <div className="relative">
            <svg width="160" height="104" className="overflow-visible">
              <rect x="0" y="0" width="160" height="104" rx="20" fill={CANVAS.fgFaint} stroke={SEL} strokeWidth={1} />
              {[[20, 20], [140, 20], [140, 84], [20, 84]].map(([x, y]) => <circle key={x + ',' + y} cx={x} cy={y} r={4} fill={CANVAS.handle} stroke={SEL} strokeWidth={1.5} />)}
            </svg>
            <span className="absolute top-8 left-8 rounded-full bg-sel px-2 text-caption font-medium tabular-nums text-on-accent">Radius 20</span>
          </div>
          <svg width="104" height="104" viewBox="-52 -52 104 104" className="overflow-visible">
            <path d="M52 0 A52 52 0 1 1 0 -52 L0 -20 A20 20 0 1 0 20 0 Z" fill={CANVAS.fgFaint} stroke={SEL} strokeWidth={1} />
            {[[40, 0], [0, -40], [-25, 25]].map(([x, y]) => <circle key={x + ',' + y} cx={x} cy={y} r={4} fill={CANVAS.handle} stroke={SEL} strokeWidth={1.5} />)}
          </svg>
        </Board>
      </Spec>

      <Spec id="popover" title="Popover" use="Settings and small forms that open from a control: .popover (material, 12 px inset). Title in t-title, help in t-hint, the action as a full-width button." classes="popover absolute top-full mt-2 flex w-64 flex-col gap-2" source="leafer/SelectionToolbar.tsx (Pop)">
        <Board className="flex">
          <div className="popover flex w-64 flex-col gap-2">
            <div className="t-title">Make sheet</div>
            <label className="flex items-center gap-2 text-callout text-fg-2"><input type="checkbox" defaultChecked /> Unify sizes</label>
            <button className="btn-ai justify-center">Make sheet of 4</button>
            <div className="t-hint">Up to 12 items.</div>
          </div>
        </Board>
      </Spec>

      <Spec id="menu" title="Menu" use="Context menus and dropdowns: .menu with .menu-item rows (24 px, the hovered one in the accent), .menu-sep, .menu-label. Shortcuts at the right in fg-faint, going on-accent with the row (group-hover). The current choice is .menu-item-on (or a check); Delete is .menu-item-danger. Two-line rows: menu-item group h-auto items-start py-1." classes="menu · menu-item group · menu-item-on · menu-item-danger · menu-sep · menu-label · keys: ml-auto text-callout text-fg-faint group-hover:text-on-accent/70" source="leafer/ContextMenu.tsx, studio/PromptBar.tsx (mode menu)">
        <Board className="flex flex-wrap items-start gap-6">
          <div className="menu w-56">
            <div className="menu-label">Card</div>
            <button className="menu-item group">Copy <span className="ml-auto text-callout text-fg-faint group-hover:text-on-accent/70">Ctrl+C</span></button>
            <button className="menu-item group">Duplicate <span className="ml-auto text-callout text-fg-faint group-hover:text-on-accent/70">Ctrl+D</span></button>
            <button className="menu-item group">Export <ChevronRight className="ml-auto size-3 text-fg-faint group-hover:text-on-accent" /></button>
            <button className="menu-item" disabled>Paste</button>
            <div className="menu-sep" />
            <button className="menu-item menu-item-danger">Delete</button>
          </div>
          <div className="menu w-72">
            {[['Generate', 'Pictures (or vector cards) from the prompt', false], ['Explore', 'The AI writes a different direction for each image', false], ['Agent', 'Describe a goal and the AI plans a run', true]].map(([n, d, on]) => (
              <button key={String(n)} className="menu-item group h-auto items-start py-1">
                <Sparkles className="mt-0.5 size-3.5 shrink-0" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{n}</span>
                  <span className="text-caption text-fg-faint group-hover:text-on-accent/80">{d}</span>
                </span>
                {on && <Check className="size-3.5 shrink-0 text-sel group-hover:text-on-accent" />}
              </button>
            ))}
          </div>
          <div className="menu w-44">
            <button className="menu-item menu-item-on">Square 1:1</button>
            <button className="menu-item">Portrait 9:16</button>
            <button className="menu-item">Landscape 16:9</button>
          </div>
        </Board>
      </Spec>

      <Spec id="dialog" title="Dialog" use="A sheet over a scrim: title3 title with a close IconButton, a gap-3 stack of fields, actions at the bottom right with the default one last (btn-primary, or btn-ai / btn-danger by meaning). Esc and a click outside close it." classes={'fixed inset-0 grid place-items-center bg-scrim/50 p-4 · material-sheet w-[480px] max-w-full p-4 · header: mb-4 flex items-center · footer: mt-4 flex justify-end gap-2'} source="components/SettingsDialog.tsx, components/ProjectPicker.tsx">
        <Ex>
          <button className="btn" onClick={() => setDialog(true)}>Open a dialog</button>
        </Ex>
        <Board className="grid place-items-center bg-scrim/50">
          <DialogBody />
        </Board>
        {dialog && (
          <div className="fixed inset-0 z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={() => setDialog(false)}>
            <div onClick={(e) => e.stopPropagation()}>
              <DialogBody onClose={() => setDialog(false)} />
            </div>
          </div>
        )}
      </Spec>

      <Spec id="project-context" title="Project context" use="The Dialog pattern, 960 px wide and up to 720 tall, for the team's guide modules (from the top bar's scroll button, or Settings). Under the title a t-hint; then a row of checkboxes (New pictures use it; The AI picks modules) with Fetch linked pages (btn-ghost btn-sm) at its right end. Two panes: at the left a bordered list, 240 px, of ModuleRows (name, then when it applies in a caption; the open one bg-sel/15) under a caption heading per folder (This project, then each linked folder as a FolderHeading: its path, a warning line when it isn't on this computer or has uncommitted files, Unlink on hover), with New module (a menu of starting points), Import… and Link folder… in a footer strip (it wraps). Import… turns the right pane into the import panel: a t-title and t-hint, the guide (a field with Choose…), where the modules go (a select: this project, a linked folder, another folder that gets linked), Read and split (btn-ai); then the proposed modules as bordered boxes (a checkbox, the name in a small field, when it applies, its pictures as 48 px checker thumbnails, the guide in a textarea; a text-warn caption when the name is taken there) and Back / Create N modules. At the right the open module: Name (and Save in, for a new one when folders are linked), Applies (Segmented sm; Auto adds kind chips and the 'what it is for' field), the guide as a textarea.field that takes the rest of the height, the AI action that writes it from the selected cards (btn-ai), its reference pictures (64 px checker thumbnails, rounded-inner, x on hover; Add N selected cards as btn-ghost btn-sm; they apply at once), and its linked docs as ContextLinkRows with a field and Link. The footer has Delete module at the left, Cancel and Save at the right. Checkboxes, folders and deletes apply at once; a module on Save. The prompt bar's Context button (a bar-btn next to Style) picks modules for the next pictures, shown as chips like the styles; a frame's right-click menu has a Context submenu." classes={'material-sheet flex h-[min(720px,calc(100dvh-32px))] w-[960px] max-w-full flex-col p-4 · panes: flex min-h-0 flex-1 gap-4 · list: flex w-60 shrink-0 flex-col rounded-pop border border-line + <ModuleRow m selected onClick /> + <FolderHeading f onLocate onRemove /> · strip: flex flex-wrap items-center gap-1 border-t border-line p-1 + btn-ghost btn-sm · editor: flex min-w-0 flex-1 flex-col gap-3 · kinds: chip / chip-on · guide: textarea.field min-h-0 flex-1 resize-none · refs: group checker relative grid size-16 place-items-center overflow-hidden rounded-inner border border-line · links: <ContextLinkRow link onRemove />'} source="components/ContextDialog.tsx (ImportPanel too), studio/context.ts, studio/PromptBar.tsx (ContextPicker), leafer/ContextMenu.tsx; server context.ts">
        <Board className="grid place-items-center bg-scrim/50">
          <div className="material-sheet flex h-[640px] w-[960px] max-w-full flex-col p-4">
            <div className="mb-1 flex items-center">
              <h2 className="text-title3 font-semibold text-fg">Project context</h2>
              <IconButton className="ml-auto" icon={X} label="Close (Esc)" />
            </div>
            <div className="mb-3 t-hint">Your team's guides, one module per kind of picture. Each picture gets the modules that apply to it; chats, plans and Detect read them all.</div>
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
              <label className="flex items-center gap-2 text-body text-fg-2">
                <input type="checkbox" defaultChecked /> New pictures use it
              </label>
              <label className="flex items-center gap-2 text-body text-fg-2">
                <input type="checkbox" defaultChecked /> The AI picks modules when nothing else does
              </label>
              <button className="btn-ghost btn-sm ml-auto"><RefreshCw className="size-3.5" /> Fetch linked pages</button>
            </div>
            <div className="flex min-h-0 flex-1 gap-4">
              <div className="flex w-60 shrink-0 flex-col rounded-pop border border-line">
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
                  <div className="pt-2 pr-2 pb-1 pl-3 text-caption font-medium text-fg-faint">This project</div>
                  <ModuleRow m={{ name: 'Project', use: 'always', kinds: [], when: '' }} />
                  <ModuleRow m={{ name: 'Icons', use: 'auto', kinds: ['icon'], when: 'inventory and skill icons' }} selected />
                  <FolderHeading f={{ path: '../DemoProject/Docs/ArtContext', abs: '', found: true, changed: 2 }} onRemove={() => {}} />
                  <ModuleRow m={{ name: '3D reference', use: 'auto', kinds: ['3d', 'extract'], when: '' }} />
                  <ModuleRow m={{ name: 'UI', use: 'manual', kinds: [], when: '' }} />
                  <FolderHeading f={{ path: '../StudioGuides', abs: '', found: false, changed: null }} onLocate={() => {}} />
                </div>
                <div className="flex flex-wrap items-center gap-1 border-t border-line p-1">
                  <button className="btn-ghost btn-sm"><Plus className="size-3.5" /> New module</button>
                  <button className="btn-ghost btn-sm"><FileDown className="size-3.5" /> Import…</button>
                  <button className="btn-ghost btn-sm"><FolderOpen className="size-3.5" /> Link folder…</button>
                </div>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <label className="lbl">Name<input className="field" defaultValue="Icons" /></label>
                <div className="flex flex-col gap-2">
                  <span className="text-caption font-medium text-fg-faint">Applies</span>
                  <Segmented size="sm" className="self-start" value="auto" onChange={() => {}} options={[{ value: 'always', label: 'Always' }, { value: 'auto', label: 'Auto' }, { value: 'manual', label: 'Manual' }]} />
                  <div className="flex flex-wrap gap-1">
                    <button className="chip">Concept art</button>
                    <button className="chip chip-on">Icons</button>
                    <button className="chip">UI</button>
                  </div>
                  <input className="field" defaultValue="inventory and skill icons" />
                </div>
                <label className="lbl flex min-h-0 flex-1 flex-col">
                  Guide
                  <textarea className="field min-h-0 flex-1 resize-none" readOnly value={GUIDE_EXAMPLE} />
                </label>
                <div className="flex items-center gap-2">
                  <button className="btn-ai"><Sparkles className="size-3.5" /> Update from 3 selected cards</button>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <span className="checker grid size-16 place-items-center overflow-hidden rounded-inner border border-line"><Swords className="size-6 text-fg-muted" /></span>
                  <span className="checker grid size-16 place-items-center overflow-hidden rounded-inner border border-line"><Shield className="size-6 text-fg-muted" /></span>
                  <button className="btn-ghost btn-sm"><ImagePlus className="size-3.5" /> Add 3 selected cards</button>
                </div>
                <div className="flex flex-col overflow-hidden rounded-pop border border-line py-1">
                  <ContextLinkRow link={{ url: 'https://docs.google.com/document/d/abc/edit', chars: 8400, error: '', fetched: Date.now() - 4 * 60_000 }} onRemove={() => {}} />
                  <ContextLinkRow link={{ url: 'https://notion.so/private-page', chars: 0, error: 'Not shared publicly (anyone with the link must be able to view it)', fetched: 0 }} onRemove={() => {}} />
                </div>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button className="btn-ghost mr-auto"><Trash2 className="size-3.5" /> Delete module</button>
              <button className="btn">Cancel</button>
              <button className="btn-primary">Save</button>
            </div>
          </div>
        </Board>
      </Spec>

      <Spec id="project-memory" title="Project memory" use="The Dialog pattern, 640 px, for the notes the agent takes from finished chats, which every chat reads (the top bar's brain button). Under the title a t-hint says what it is and when a chat is read. Then: the 'Chats remember' checkbox; Notes, a caption heading with what is going on in fg-ghost (a chat being read, chats to read); the notes as list rows in a bordered box (the text in body fg-2, a caption line with where it came from and the day; Edit and Forget IconButtons on hover; Edit turns the row into a textarea.field with Cancel and Save, btn-sm), or a t-hint when there are none; and a field with an Add button to write one. Everything applies at once. An error shows inline (Toasts and errors)." classes={'material-sheet flex max-h-[calc(100dvh-32px)] w-[640px] max-w-full flex-col p-4 · body: flex min-h-0 flex-col gap-3 overflow-y-auto · notes: flex flex-col overflow-hidden rounded-pop border border-line py-1 + <MemoryNoteRow note onEdit onRemove /> · add: field min-w-0 flex-1 + btn'} source="components/MemoryDialog.tsx; server memory.ts">
        <Board className="grid place-items-center bg-scrim/50">
          <div className="material-sheet flex w-[640px] max-w-full flex-col p-4">
            <div className="mb-1 flex items-center">
              <h2 className="text-title3 font-semibold text-fg">Project memory</h2>
              <IconButton className="ml-auto" icon={X} label="Close (Esc)" />
            </div>
            <div className="mb-4 t-hint">What earlier chats settled, so new chats know it: decisions, lists the agent made, rules. A chat is read a minute after it is deleted, when you run a plan it proposed, or once nothing has been said in it for an hour.</div>
            <div className="flex flex-col gap-3">
              <label className="flex items-center gap-2 text-body text-fg-2">
                <input type="checkbox" defaultChecked /> Chats remember (they read these notes and take new ones)
              </label>
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="text-caption font-medium text-fg-faint">Notes</span>
                  <span className="min-w-0 flex-1 truncate text-caption text-fg-ghost">1 chat to read when done</span>
                </div>
                <div className="flex flex-col overflow-hidden rounded-pop border border-line py-1">
                  <MemoryNoteRow note={{ id: 'a', text: 'Shop product categories: Tools, Pots, Seeds, Furniture, Lighting.', chat: 'c1', title: 'Shop planning', created: Date.now(), updated: Date.now() - 86_400_000 }} onEdit={() => {}} onRemove={() => {}} />
                  <MemoryNoteRow note={{ id: 'b', text: 'Rejected: a neon palette for the kitchen set (too far from the warm look).', chat: 'c2', title: 'Kitchen palette ideas', created: Date.now(), updated: Date.now() - 3 * 86_400_000 }} onEdit={() => {}} onRemove={() => {}} />
                  <MemoryNoteRow note={{ id: 'c', text: 'Item names use two words, adjective first (Copper Kettle).', chat: '', title: '', created: Date.now(), updated: Date.now() }} onEdit={() => {}} onRemove={() => {}} />
                </div>
                <div className="flex items-center gap-2">
                  <input className="field min-w-0 flex-1" placeholder="Write a note (Product categories: Tools, Pots, Seeds…)" />
                  <button className="btn">Add</button>
                </div>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn">Close</button>
            </div>
          </div>
        </Board>
      </Spec>

      <Spec id="ai-error-help" title="Help with an error" use="Under an error from an AI connection (card inspector, chat card, error toast), when a Text model is set up: its suggestion, a tool it may run as that tool's permission allows, other ways by hand. The model's words are plain text." classes="rounded-pop border-ai/35 bg-ai/10 · btn-primary btn-sm · btn-outline btn-sm · t-hint" source="components/ErrorHelp.tsx">
        <div className="flex w-80 flex-col gap-2">
          <div className="rounded-pop border border-danger/40 bg-danger/10 px-3 py-2 text-callout text-danger">pictures: no project is open</div>
          <HelpCard
            help={{ id: 'a', entry: 'e', connection: 'pictures', explanation: 'The service needs a project open before it can make a picture.', permission: true, actions: [{ why: 'Open a new project for it.', tool: 'new_project', args: '{"title":"Artex"}', permission: 'never', state: 'idle' }], other: ['Open a project yourself in its window.'] }}
            onRun={() => {}}
            onAllow={() => {}}
            onSettings={() => {}}
          />
          <HelpCard
            help={{ id: 'b', entry: 'e', connection: 'pictures', explanation: 'No project was open.', permission: false, actions: [{ why: 'Open a new project for it.', tool: 'new_project', args: '{"title":"Artex"}', permission: 'ask', state: 'done', result: 'Project "Artex" opened' }], other: [] }}
            onRun={() => {}}
            onAllow={() => {}}
            onSettings={() => {}}
            onRetry={() => {}}
          />
        </div>
      </Spec>
      <Spec id="ai-providers" title="AI providers" use="Add from a link: the link with Copy prompt and Set up; then one pane per step (installing, check what will run, your turn, check the jobs, connected). Commands sit in raised code rows, warnings in warn, and model or page text stays plain. The Dialog pattern, 480 px, from Settings and from the notice strip. Under the title a t-hint; Connect: one button per CLI that can be set up in one click (SignInButtons; a t-hint under them says what happens next), btn-ghost btn-sm per API that takes a pasted key (KeyForm: password field, Get a key, Set up by hand at the left, Cancel and Connect), and below them the one set-up going on (SignInPane: a title line in success or danger, the account, the sign-in link, a device code with Copy, a paste field, other ways as btn-ghost btn-sm at the left; Cancel or Close, Check again, Try again or Install and continue at the right). A connection's form ends in Delete (btn-ghost) at the left and Cancel, Test responses (btn: optional real calls, behind a confirm) and Save and test (btn-primary, free) at the right, with what answered in a muted caption above. Jobs: a two-column grid of selects, one per job (RoleRow; an empty one falls back where it can; a text-warn line when the assigned model can't be used); Connections: a bordered box each (ConnectionRow: name, address and where it stands in success, warn, danger or faint), Edit… turns the box into a form (fields, two model lists, a 'Use this connection' checkbox; Delete at the left, Cancel and Save and test at the right); Add connection, Add CLI, Add API, Add MCP server, Paste MCP config (a box with a font-mono textarea, Cancel and Add). An API's form: the address, key fields and its calls as JSON. An MCP server's form: the whole server as JSON, what it runs or calls as written (McpPreview), Pick tools for jobs (a select per job, three in a row), Sign in for a web server, and after a test a list of its tools (ToolRow: name, one line of description, Never / Ask / Always), scrolling past 192 px. A CLI's form instead of the address and key: a t-hint saying it runs with your rights, the preset's note in text-warn, the program field, the call settings as JSON in a font-mono textarea and every command as written (CommandPreview); Save and test confirms first when the test spends credits or plan limits. Keys are password fields that only write. The notice is a warn strip across the top of the app while the image or text job has no working model. A job with no model: its button is off with SetUpAi (ghost, warn) beside it; a control the model does not take is left out; what the studio only approximates (mask, transparency) carries the Approximate tag." classes={'material-sheet max-h-full w-[480px] max-w-full overflow-y-auto p-4 · row: flex items-center gap-2 rounded-pop border border-line p-3 · form: flex flex-col gap-3 rounded-pop border border-line p-3 · strip: flex items-center gap-2 border-b border-warn/30 bg-warn/10 px-3 py-1 · command: flex max-h-32 flex-col gap-1 overflow-y-auto rounded-field bg-raised px-3 py-2 text-caption · <Approximate what /> · <SetUpAi />'} source="components/AiProvidersDialog.tsx, components/AiSignIn.tsx, components/AiNotice.tsx; server ai/">
        <Board className="grid place-items-center bg-scrim/50">
          <div className="material-sheet flex w-[480px] max-w-full flex-col gap-3 p-4">
            <div className="flex items-center">
              <h2 className="text-title3 font-semibold text-fg">AI providers</h2>
              <IconButton className="ml-auto" icon={X} label="Close (Esc)" />
            </div>
            <div className="text-caption font-medium text-fg-faint">Connect</div>
            <SignInButtons presets={SIGN_IN_PRESETS} onSignIn={() => {}} onKey={() => {}} />
            <KeyForm preset={SIGN_IN_PRESETS[2]!} keychain onConnect={() => {}} onByHand={() => {}} onCancel={() => {}} />
            {SIGN_IN_EXAMPLES.map((flow) => (
              <SignInPane key={flow.id} flow={flow} onRetry={() => {}} onInstall={() => {}} onWay={() => {}} onCode={() => {}} onCancel={() => {}} />
            ))}
            <LinkForm canSetUp onSetUp={() => {}} onCancel={() => {}} />
            {LINK_EXAMPLES.map((flow) => (
              <LinkPane key={flow.id} flow={flow} onNext={() => {}} onRun={() => {}} onCancel={() => {}} />
            ))}
            <div className="text-caption font-medium text-fg-faint">Jobs</div>
            <div className="grid grid-cols-2 gap-3">
              <RoleRow name="Text" hint="Chat, the agent, naming and planning" value="a/chat" empty="Not set" choices={[{ ref: 'a/chat', label: 'chat-model' }]} onChange={() => {}} />
              <RoleRow name="Image" hint="New pictures" value="a/image" empty="Not set" problem="Not available: check its connection" choices={[]} onChange={() => {}} />
            </div>
            <div className="text-caption font-medium text-fg-faint">Connections</div>
            <ConnectionRow entry={{ id: 'a', driver: 'openai', name: 'OpenAI', enabled: true, config: { baseUrl: 'https://api.openai.com/v1' }, models: [], concurrency: 4, key: { set: true, fromEnv: false }, test: { ok: true, detail: 'Connected', available: [], caps: { json: true, effort: true, maxRefs: 16, mask: true, transparent: true, size: 'exact', quality: true, vision: true }, at: 0 }, testCost: 'picture', permissions: {} }} onEdit={() => {}} />
            <ConnectionRow entry={{ id: 'b', driver: 'openai', name: 'Local server', enabled: false, config: { baseUrl: 'http://127.0.0.1:8000/v1' }, models: [], concurrency: 4, key: { set: false, fromEnv: false }, test: null, testCost: 'picture', permissions: {} }} onEdit={() => {}} />
            <ConnectionRow entry={{ id: 'c', driver: 'cli', name: 'Codex CLI', enabled: false, config: { command: 'codex' }, models: [], concurrency: 2, key: { set: false, fromEnv: false }, test: null, testCost: 'picture', permissions: {} }} onEdit={() => {}} />
            <div className="text-caption text-fg-muted">Text works, reads pictures. Images work, transparency approximate</div>
            <div className="flex items-center gap-2">
              <button className="btn-ghost">Delete</button>
              <button className="btn ml-auto">Cancel</button>
              <button className="btn">Test responses</button>
              <button className="btn-primary">Save and test</button>
            </div>
            <McpPreview config={{ transport: 'stdio', command: 'my-mcp-server', args: ['--root', 'assets'], env: { MY_TOKEN: '{secret}' } }} />
            <ToolRow tool={{ name: 'make_texture', description: 'Makes a tiling texture from a description', schema: {} }} value="ask" onChange={() => {}} />
            <CommandPreview config={{ command: 'my-ai-cli', ask: { args: ['run', { if: 'model', args: ['--model', '{model}'] }, { each: 'images', args: ['--file', '{image}'] }], output: [{ from: 'stdout' }] } }} />
            <div className="flex items-center gap-2">
              <Approximate what="masked edits" />
              <SetUpAi />
            </div>
            <div className="flex gap-2">
              <button className="btn">
                <Plus className="size-3.5" /> Add connection
              </button>
            </div>
          </div>
        </Board>
        <Ex label="Notice" className="flex flex-col">
          <NoticeStrip message="Images and chat can't be made yet: no AI connection is set up." onSetUp={() => {}} onHide={() => {}} />
        </Ex>
      </Spec>

      <Spec id="archive" title="Archive" use="The Dialog pattern, 1040 px and tall, for the cards deleted from the board (chats too) and the pictures no card holds any more, which stay on disk until cleared (the top bar's archive button). A grid by the day they were deleted, newest first, like a photo library: each day a sticky row (body semibold, its count in caption fg-faint), then square tiles. A tile is the thumbnail on checker (a chat: its latest answer on bg-raised; no picture: the kind icon), an 'n versions' chip at the top left when it had more than one, and Re-insert (btn-primary btn-sm) at the bottom right, shown on hover or keyboard focus (opacity-0, so it stays in the tab order); under it the kind icon, the name and the time. Re-insert puts the card back where it was (a loose picture: a new card) and flies there. The footer: how many and their size on disk, Clear archive (btn-danger, confirmed), Close." classes={'material-sheet flex h-[calc(100dvh-32px)] max-h-[800px] w-[1040px] max-w-full flex-col p-4 · day: sticky top-0 z-1 flex items-baseline gap-2 bg-panel py-2 · grid: grid grid-cols-[repeat(auto-fill,minmax(144px,1fr))] gap-3 · tile: <ArchiveTile item busy onReinsert /> · footer: mt-4 flex items-center gap-2'} source="components/ArchiveDialog.tsx; server archive.ts">
        <Board className="grid place-items-center bg-scrim/50">
          <div className="material-sheet flex w-[720px] max-w-full flex-col p-4">
            <div className="mb-1 flex items-center">
              <h2 className="text-title3 font-semibold text-fg">Archive</h2>
              <IconButton className="ml-auto" icon={X} label="Close (Esc)" />
            </div>
            <div className="mb-4 t-hint">Cards deleted from the board and pictures no card holds any more. They stay on disk until you clear the archive.</div>
            {[{ day: 'Today', items: ARCHIVE_EXAMPLE.slice(0, 3) }, { day: 'Yesterday', items: ARCHIVE_EXAMPLE.slice(3) }].map((d) => (
              <section key={d.day} className="pb-4">
                <div className="flex items-baseline gap-2 bg-panel py-2">
                  <span className="text-body font-semibold text-fg">{d.day}</span>
                  <span className="text-caption text-fg-faint">{d.items.length}</span>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(144px,1fr))] gap-3">
                  {d.items.map((it) => <ArchiveTile key={it.id} item={it} onReinsert={() => {}} />)}
                </div>
              </section>
            ))}
            <div className="mt-4 flex items-center gap-2">
              <span className="text-callout text-fg-faint">5 items · 18.4 MB on disk</span>
              <button className="btn-danger ml-auto"><Trash2 className="size-3.5" /> Clear archive</button>
              <button className="btn">Close</button>
            </div>
          </div>
        </Board>
      </Spec>

      <Spec id="full-screen" title="Full-screen view" use="A view that takes over the window for one card (tile preview): bg-canvas under a header row in bg-panel with the kind icon, a semibold title, its controls (sliders, chips) and the actions at the right end (an AI one as btn-ai), Close last. Esc closes it (useModal)." classes="fixed inset-0 z-(--z-modal) flex flex-col bg-canvas · header: flex flex-wrap items-center gap-3 border-b border-line bg-panel px-3 py-2 · title: text-body font-semibold text-fg · action: btn-ai ml-auto · content: min-h-0 flex-1" source="components/TilePreview.tsx">
        <div className="flex flex-col overflow-hidden rounded-pop border border-line bg-canvas">
          <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-3 py-2">
            <Repeat className="size-4 text-fg-muted" />
            <span className="text-body font-semibold text-fg">Tile preview: herb-garden</span>
            <label className="flex items-center gap-2 text-callout text-fg-muted">
              Tile size
              <input type="range" min={48} max={1024} defaultValue={256} />
              <span className="w-12 tabular-nums text-fg-faint">256 px</span>
            </label>
            <button className="chip"><Grid3x3 className="size-3.5" /> Tile edges</button>
            <span className="text-callout text-fg-faint">Left/right seam: <span className="text-success">matches</span></span>
            <button className="btn-ai ml-auto"><Repeat className="size-3.5" /> Make seamless</button>
            <IconButton icon={X} label="Close (Esc)" />
          </div>
          <div className="h-48" />
        </div>
      </Spec>

      <Spec id="feedback" title="Toasts and errors" use="Toasts: material-pop px-3 py-2 at the bottom right, stacked gap-2. An error banner: the same with border-danger/60, an AlertTriangle in danger and a dismiss button. Inline errors in a panel: a danger-tinted box." classes="toast: material-pop px-3 py-2 text-body text-fg · banner: material-pop border-danger/60 · inline: rounded-pop border border-danger/40 bg-danger/10 px-3 py-2 text-danger" source="studio/Studio.tsx, panels/Inspector.tsx">
        <Ex className="flex flex-wrap items-start gap-4">
          <div className="material-pop px-3 py-2 text-body text-fg">Exported herb-garden.png (2.4 MB)</div>
          <div className="flex items-start gap-2 material-pop border-danger/60 px-3 py-2 text-body text-fg">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
            <span>The image model is not answering. Try again in a minute.</span>
            <button className="btn-ghost btn-sm btn-icon" aria-label="Dismiss"><X className="size-3" /></button>
          </div>
          <div className="w-72 rounded-pop border border-danger/40 bg-danger/10 px-3 py-2 text-callout text-danger">Generation failed: the prompt was blocked.</div>
        </Ex>
      </Spec>

      <Spec id="working-card" title="Working card" use="A card being generated or edited. Big enough on screen (150 px wide or more): a bg-scrim/45 shimmer with a pill of the step, a spinner and Stop (Busy). Smaller, zoomed out: the canvas dims it and draws an ai line on top, and BusyFar lays a brighter, wider shimmer over it with a spinner at its centre in a scrim circle (20 px icon, 12 px on cards under 40 px), which stands out past a tiny card so it still shows." classes="near: shimmer absolute inset-0 bg-scrim/45 + rounded-full bg-scrim/60 pill (Loader2 size-3.5 animate-spin, caption ai-fg) · far: shimmer-strong over the card + rounded-full bg-scrim/60 p-1 (p-0.5) text-ai-fg + Loader2 size-5 (size-3) animate-spin" source="components/CardParts.tsx (Busy, BusyFar), leafer/overlay.tsx">
        <Ex className="flex flex-wrap items-end gap-6">
          {[120, 64, 32, 16].map((n) => (
            <div key={n} className="relative rounded-inner bg-raised" style={{ width: n, height: n }}>
              <BusyFar x={0} y={0} w={n} h={n} r={Math.min(8, n / 12)} />
            </div>
          ))}
        </Ex>
      </Spec>

      <Spec id="expanded-versions" title="Expanded versions" use="A card with more than one version has a ⇣ button in its label row (before the version stepper; ⇡ and sel-fg while on). On: every version shows in a column under the card, newest first, one after another; the card itself stays the current version, so the column holds the others. A tile is the card's size on screen with the picture contained on checker, a hairline border (border-sel on hover) and the card's corner radius; a scrim chip at the top left names it (v2) and Make current shows bottom right on hover. A click makes that version current (the card shows it, the one it replaces takes its place in the column). A new version appears at the top of the column. Off is the default: one picture per card. Which cards are on is a view setting kept per project in the browser; tiles cover the cards under them, so collapse to get the board back. A long column shows 24 tiles and counts the rest." classes="toggle: grid size-4 place-items-center rounded-inner transition hover:bg-hover hover:text-fg active:bg-press (text-fg-faint, text-fg-muted, on: text-sel-fg) · tile: checker group pointer-events-auto absolute overflow-hidden border border-line hover:border-sel · chips: absolute rounded-xs bg-scrim/60 px-1 text-caption text-fg-2" source="components/VersionColumn.tsx, leafer/overlay.tsx (CardLabel), studio/versionColumns.ts">
        <Ex className="flex flex-wrap items-start gap-6">
          <div className="flex w-32 flex-col gap-2">
            <div className="flex h-4 items-center gap-1 text-caption leading-4">
              <span className="min-w-0 flex-1 truncate text-fg">Clay teapot</span>
              <button className="grid size-4 place-items-center rounded-inner text-sel-fg transition hover:bg-hover hover:text-fg active:bg-press" aria-label="Collapse versions"><ChevronsUp className="size-3.5" /></button>
              <span className="tabular-nums text-fg-muted">3/3</span>
            </div>
            <div className="checker h-32 rounded-inner border border-line" />
            {[2, 1].map((n) => (
              <div key={n} className="checker group relative h-32 overflow-hidden rounded-inner border border-line transition hover:border-sel">
                <span className="absolute left-1 top-1 rounded-xs bg-scrim/60 px-1 text-caption text-fg-2">v{n}</span>
                <span className="absolute bottom-1 right-1 rounded-xs bg-scrim/60 px-1 text-caption text-fg-2 opacity-0 transition group-hover:opacity-100">Make current</span>
              </div>
            ))}
          </div>
          <div className="flex h-4 w-32 items-center gap-1 text-caption leading-4">
            <span className="min-w-0 flex-1 truncate text-fg-muted">Clay teapot</span>
            <button className="grid size-4 place-items-center rounded-inner text-fg-faint transition hover:bg-hover hover:text-fg active:bg-press" aria-label="Expand versions"><ChevronsDown className="size-3.5" /></button>
            <span className="tabular-nums text-fg-faint">3/3</span>
          </div>
        </Ex>
      </Spec>

      <Spec id="agent" title="Agent card" use="A chat on the board: title bar (drawn on the canvas, 12 px inset), the thread at p-3 with gap-4 between messages, paragraphs gap-2 (NoteText), your messages as right-aligned bubbles with the pictures they are about above them (48 px thumbnails, like an attachment; a card off the canvas dimmed, a picture cleared from the project as ImageOff), a plan as a compact card (<PlanCard>: its name, action-type summary and step count, an expand button to inspect full step details and Edit steps, and a direct Run button to start immediately from the chat; bg-ai/10 with an ai hairline, full width), the answer's one-click next steps as a wrapping row of chip chip-ai (ActionChips: Edit image / Create image / other picture work from its suggestions, a Pencil, ImagePlus or Sparkles icon; a click starts it as a run on the chat's cards and turns its icon to a check; Shift-click opens it to check first), a proposed context module as a bordered card (ProposalCard: its name and when it applies, the start of its guide, how many reference pictures; Create or Apply as btn-primary btn-sm, Edit first opening the Project context dialog on it, Discard at the right; once settled, a caption line), a tool of a connected MCP server the agent asked to use as a card (<ToolCallCard>: tool and server, its status, the arguments in a scrolling code block, the start of the result; while it waits, Don't allow (btn-ghost btn-sm) and Allow once (btn-primary btn-sm) at the right), a run's result (from the plan) as a callout line and the pictures of the cards it made. A thumbnail goes to its card; one off the canvas opens full screen (the Full-screen view pattern) with Put back on the canvas; Copy, Insert (into the prompt bar) and Branch from here as icon buttons under each agent message (always on the latest, on hover on the others), the status in shimmering ai-fg, and the reply box at px-3 pb-3 (in the Inspector, under a hairline at p-3; it replaces a separate Copy / Insert bar). The reply field starts one line tall and grows with the text up to 160 px, then scrolls. Its menu has Text size (one setting for every chat; the text zooms with the card). Attachments work as in a chat app: the paperclip left of the field opens a picker of the board's pictures and other chats (a click attaches or takes off), and cards selected with the chat (select it, then Shift-click) are attached too; the reply box (and the prompt bar, after its Replying in chip) shows them as 40 px chips over the field, × on hover. Sent, they sit above the bubble at 48 px: a picture as its thumbnail, a chat as a tile with its title and latest answer (click: the chat; deleted: put back)." classes="thread: flex flex-col gap-4 p-3 · you: ml-8 flex flex-col items-end gap-1 self-end + bubble rounded-pop bg-control px-3 py-2 text-body · thumbs: flex flex-wrap gap-1 of <AttachChip size=md> (picture: checker size-12 rounded-inner border border-line; chat: h-12 w-48 bg-raised px-2 + Bot ai-fg + caption title and fg-faint answer; off the canvas: opacity-60) · agent: group flex flex-col items-start gap-2 + <NoteText> · plan: <PlanCard> (rounded-pop border border-ai/35 bg-ai/10 + callout name over caption action-type · N steps + IconButton expand + btn-ai btn-sm Run) · next steps: <ActionChips> (flex flex-wrap gap-1 of chip chip-ai) · run result: text-callout text-fg-muted + thumbs · actions: -ml-2 flex (invisible group-hover:visible unless latest) of btn-ghost btn-sm btn-icon (Copy, CornerDownLeft, GitBranch) · reply: <AttachRow> (chips h-10, × badge) over <AttachButton> (btn-ghost btn-icon) + field field-sizing-content min-h-7 max-h-40 resize-none (rows 1) + btn-ai btn-icon · picker: popover w-72 + field + menu-label Pictures (grid-cols-6 thumbs, attached: border-sel + check) + menu-label Chats (menu-item rows)" source="kinds/chat.tsx, components/ContextProposal.tsx, kinds/chatAttach.tsx, components/CardParts.tsx (NoteText)">
        <div className="flex w-[420px] flex-col overflow-hidden rounded-pop border border-ai/35 bg-panel">
          <div className="flex h-[34px] items-center gap-2 border-b border-line px-3 text-callout font-semibold text-fg">
            <span className="text-ai-fg">✦</span> Herb Garden Art Direction
            <button className="ml-auto rounded-inner p-1 text-fg-muted transition hover:bg-hover hover:text-fg"><Copy className="size-3" /></button>
          </div>
          <div className="flex flex-col gap-4 p-3">
            <div className="flex flex-col items-start gap-2">
              <NoteText text={'The main risk is **flatness and visual noise**: endless green feels empty, but clutter everywhere hides the paths.\n1. **Bottom:** a wooden gate marks the entrance.\n2. **Center:** broad, pale gravel forms the walking space.'} />
            </div>
            <div className="ml-8 flex flex-col items-end gap-1 self-end">
              <div className="flex max-w-full flex-wrap gap-1">
                <button className="checker grid size-12 shrink-0 place-items-center overflow-hidden rounded-inner border border-line transition hover:border-fg-faint"><ImageIcon className="size-4 text-fg-muted" /></button>
                <button className="checker grid size-12 shrink-0 place-items-center overflow-hidden rounded-inner border border-line opacity-60 transition hover:border-fg-faint"><ImageIcon className="size-4 text-fg-muted" /></button>
                <button className="checker grid size-12 shrink-0 place-items-center overflow-hidden rounded-inner border border-line transition hover:border-fg-faint"><ImageOff className="size-4 text-fg-faint" /></button>
                <AttachChip kind="chat" label="Palette ideas" text="Keep the greens soft and let the flowers carry the only warm accent." size="md" />
              </div>
              <div className="selectable-text rounded-pop bg-control px-3 py-2 text-body whitespace-pre-wrap text-fg">alright create a mobile aspect top-down concept</div>
            </div>
            <div className="flex flex-col items-start gap-2">
              <NoteText text="Build this as a **9:16 portrait concept** with a near-overhead camera." />
              <PlanCard
                chat=""
                ask="alright create a mobile aspect top-down concept"
                plan={{
                  name: 'Herb Garden Concept',
                  steps: [{ type: 'generate', params: { prompt: '9:16 portrait top-down herb garden concept with a wooden gate and raised beds', aspect: '9:16' } }],
                  maxImages: 4,
                  explanation: 'Generates a 9:16 portrait top-down concept using the attached reference.',
                }}
              />
              <ActionChips chat="" ask="" actions={[
                { label: 'Edit image: painted rim', plan: { name: 'Edit image: painted rim', steps: [{ type: 'edit', params: { prompt: 'Add a painted band along the top rim' } }], maxImages: 8, explanation: '' } },
                { label: 'Create image: teapot variant', plan: { name: 'Create image: teapot variant', steps: [{ type: 'generate', params: { prompt: 'A teapot variant' } }], maxImages: 8, explanation: '' } },
              ]} />
              <ToolCallCard chat="" call={{ id: 'a', server: 'Asset library', tool: 'search_assets', args: '{"query":"garden gate"}', status: 'waiting' }} />
              <ProposalCard chat="" at={0} c={{ module: '', folder: '', name: '3D design', use: 'auto', kinds: ['3d'], when: 'objects made into 3D models', body: '## Clean for 3D\nWhole object with margin, 3/4 view, even light, no cast shadows.\n\n## Materials\nGlazed clay on light wood; moss only on top faces.', cards: ['a', 'b'], links: [] }} />
            </div>
            <div className="group flex flex-col items-start gap-2">
              <div className="flex items-center gap-1 text-callout text-fg-muted"><Images className="size-3.5 text-ai-fg" /> Ran Herb Garden Concept: 2 cards</div>
              <div className="flex max-w-full flex-wrap gap-1">
                <button className="checker grid size-12 shrink-0 place-items-center overflow-hidden rounded-inner border border-line transition hover:border-fg-faint"><ImageIcon className="size-4 text-fg-muted" /></button>
                <button className="checker grid size-12 shrink-0 place-items-center overflow-hidden rounded-inner border border-line transition hover:border-fg-faint"><ImageIcon className="size-4 text-fg-muted" /></button>
              </div>
              <div className="-ml-2 flex">
                <button className="btn-ghost btn-sm btn-icon" aria-label="Branch from here"><GitBranch className="size-3" /></button>
              </div>
            </div>
            <div className="shimmer self-start rounded-inner text-callout text-ai-fg">Writing…</div>
          </div>
          <div className="flex flex-col gap-2 px-3 pb-3">
            <div className="flex gap-2 pt-1">
              <span className="group relative flex shrink-0">
                <button className="checker grid h-10 w-10 place-items-center overflow-hidden rounded-inner border border-line transition hover:border-fg-faint"><ImageIcon className="size-4 text-fg-muted" /></button>
              </span>
              <AttachChip kind="chat" label="Lighting notes" text="Afternoon sun from the top left, lamps as warm pools." onRemove={() => {}} />
            </div>
            <div className="flex items-end gap-2">
              <button className="btn-ghost btn-icon" aria-label="Attach"><Paperclip className="size-3.5" /></button>
              <textarea rows={1} className="field field-sizing-content max-h-40 min-h-7 flex-1 resize-none" placeholder="Reply to the agent…" />
              <button className="btn-ai btn-icon" aria-label="Send"><Send className="size-3.5" /></button>
            </div>
          </div>
        </div>
        <Ex label="The paperclip's picker (CardPickButton): pictures and other chats on the board; Masked edit's paperclip lists pictures only and adds reference chips to its prompt">
          <div className="popover flex w-72 flex-col gap-2">
            <input className="field" placeholder="Find a card or chat…" />
            <div className="flex flex-col gap-1">
              <div className="menu-label">Pictures</div>
              <div className="grid grid-cols-6 gap-1">
                {[0, 1, 2, 3, 4].map((i) => (
                  <button key={i} className={clsx('checker relative grid aspect-square place-items-center overflow-hidden rounded-inner border transition', i === 1 ? 'border-sel' : 'border-line hover:border-fg-faint')}>
                    <ImageIcon className="size-4 text-fg-muted" />
                    {i === 1 && <span className="absolute right-0.5 top-0.5 grid size-4 place-items-center rounded-full bg-sel text-on-accent"><Check className="size-2.5" /></span>}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <div className="menu-label">Chats</div>
              <button className="menu-item"><Bot className="size-3.5 shrink-0 text-ai-fg" /><span className="min-w-0 flex-1 truncate">Palette ideas</span><Check className="size-3.5 shrink-0 text-sel-fg" /></button>
              <button className="menu-item"><Bot className="size-3.5 shrink-0 text-ai-fg" /><span className="min-w-0 flex-1 truncate">Lighting notes</span></button>
            </div>
          </div>
        </Ex>
        <Ex label="In the Inspector: copy or insert the latest answer">
          <button className="btn-ghost btn-sm"><Copy className="size-3" /> Copy</button>
          <button className="btn-ghost btn-sm"><CornerDownLeft className="size-3" /> Insert</button>
          <span className="inline-flex items-center gap-1 text-callout text-ai-fg"><Bot className="size-3.5" /> Agent</span>
        </Ex>
      </Spec>
      <Spec id="slides" title="Slide card" use="A deck of 16:9 slides the agent writes from board pictures (Make slides…, /slides, or a make_slides step); every change is a new version. On the board it is its poster (slide 1) with a Play pill at the bottom left, as a video card; Play runs the live page in the card (a frame the size of the card, ring-sel, a Pause button at the top right; Esc stops). Double-click opens Slides view, which zooms to the card and keeps the prompt bar: the live page over the card, the context bar (the page on show with previous / next and n / N, Dark | Light, Prompts as a bar button, HTML file, Open, Done), and the Inspector with the facts, the same theme and prompts controls, and the pages as list rows (number, title, layout and picture count; the page on show bg-sel/15; move up / down, duplicate, delete on hover). The prompt bar's target chip says which page an edit goes to (Editing · Page 3, × to edit every page) and its button names it (Edit page 3)." classes="pill: pointer-events-auto absolute flex items-center gap-1 rounded-btn bg-scrim/60 px-1 py-0.5 text-caption text-fg-2 · live: absolute overflow-hidden rounded-xs ring-1 ring-sel + iframe size-full border-0 bg-canvas · bar: the Context bar pattern + Segmented w-28 + bar-btn h-6 (bar-btn-on) · pages: the List rows pattern, hover actions IconButton size=sm" source="kinds/slides.tsx, studio/PromptBar.tsx (Slides mode, page chip); server slides.ts, slidesPage.ts">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Ex label="On the board: poster and Play" className="relative h-44 w-80 overflow-hidden rounded-xs bg-canvas ring-1 ring-line">
            <div className="flex flex-col gap-1 p-4">
              <span className="text-title3 font-semibold text-fg">Prop Direction Review</span>
              <span className="text-caption text-fg-muted">Compare each prop family.</span>
            </div>
            <div className="absolute bottom-2 left-2 flex items-center gap-1 rounded-btn bg-scrim/60 px-1 py-0.5 text-caption text-fg-2">
              <button className="grid size-5 place-items-center rounded-inner transition hover:bg-hover hover:text-fg active:bg-press"><Play className="size-3" /></button>
              <span className="pr-1">5 pages</span>
            </div>
          </Ex>
          <Ex label="Slides view: page rows (Inspector)" className="flex w-full flex-col overflow-hidden rounded-pop border border-line bg-panel py-1">
            <div className="flex h-8 items-center px-3 text-caption font-medium text-fg-muted">Pages</div>
            {[['Prop Direction Review', 'cover · 0 pictures', false], ['Watering can', 'variations · 3 pictures', true], ['Bench colour options', 'variations · 2 pictures', false]].map(([t, sub, on], i) => (
              <div key={String(t)} className={`group flex items-center gap-2 py-1 pr-2 pl-3 text-callout ${on ? 'bg-sel/15' : 'hover:bg-hover'}`}>
                <span className="w-4 shrink-0 text-right tabular-nums text-fg-faint">{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-fg-2">{t}</span>
                  <span className="block text-caption text-fg-faint">{sub}</span>
                </span>
                <span className="hidden shrink-0 group-hover:flex">
                  <IconButton icon={ArrowUp} label="Move up" size="sm" />
                  <IconButton icon={ArrowDown} label="Move down" size="sm" />
                  <IconButton icon={Copy} label="Duplicate" size="sm" />
                  <IconButton icon={Trash2} label="Delete" size="sm" />
                </span>
              </div>
            ))}
          </Ex>
          <Ex label="Slides view: context bar" className="flex h-8 w-full items-center gap-2 overflow-hidden rounded-pop border border-line bg-panel px-3 text-callout text-fg-muted lg:col-span-2">
            <Presentation className="size-3.5 shrink-0 text-fg-faint" />
            <span className="shrink-0 truncate font-medium text-fg">Ideation page</span>
            <IconButton icon={ChevronLeft} label="Previous page" size="sm" />
            <span className="truncate text-fg-2">Page 2 · Watering can</span>
            <span className="shrink-0 tabular-nums text-fg-faint">2 / 5</span>
            <IconButton icon={ChevronRight} label="Next page" size="sm" />
            <Segmented className="w-28 shrink-0" value="dark" onChange={() => {}} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} />
            <button className="bar-btn h-6">Prompts</button>
            <button className="btn-ghost btn-sm"><Download className="size-3" /> HTML file</button>
            <button className="btn-ghost btn-sm"><ExternalLink className="size-3" /> Open</button>
            <button className="btn-primary btn-sm ml-auto">Done</button>
          </Ex>
        </div>
      </Spec>
    </>
  )
}

const GUIDE_EXAMPLE = '# Demo project\n\n## Art style\nStylised hand-painted game art, chunky readable shapes, soft painterly textures, warm rim light.\n\n## Palette\nSage green #8FA878, deep soil #3A2F28, terracotta #C8663D as the only accent.' // ui-allow: a guide's palette, example text

const ARCHIVE_EXAMPLE: ArchiveItem[] = [
  { id: 'a1', type: 'card', kind: 'image', label: 'Stone birdbath', text: '', image: null, versions: 4, deleted: Date.now() - 3_600_000 },
  { id: 'a2', type: 'card', kind: 'chat', label: 'Palette ideas', text: 'Keep the greens soft and let the flowers carry the only warm accent, so the path reads at a glance.', image: null, versions: 0, deleted: Date.now() - 7_200_000 },
  { id: 'a3', type: 'image', kind: 'image', label: '', text: 'wooden stool, top light', image: null, versions: 1, deleted: Date.now() - 9_000_000 },
  { id: 'a4', type: 'card', kind: 'vector', label: 'Gem icon', text: '', image: null, versions: 2, deleted: Date.now() - 86_400_000 },
  { id: 'a5', type: 'card', kind: 'animation', label: 'Candle flicker', text: '', image: null, versions: 1, deleted: Date.now() - 90_000_000 },
]

function DialogBody({ onClose }: { onClose?: () => void }) {
  return (
    <div className="material-sheet w-[480px] max-w-full p-4">
      <div className="mb-4 flex items-center">
        <h2 className="text-title3 font-semibold text-fg">New project</h2>
        <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
      </div>
      <div className="flex flex-col gap-3">
        <label className="lbl">Name<input className="field" placeholder="Demo project" /></label>
        <label className="lbl">Folder<input className="field" placeholder="C:\Users\…\AssetStudio\projects" /></label>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={onClose}>Create</button>
      </div>
    </div>
  )
}

function Page() {
  return (
    <div className="flex h-full">
      <nav className="hidden w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line bg-panel px-3 py-6 md:flex">
        <div className="px-2">
          <div className="t-title">Artex design system</div>
          <div className="t-hint">docs/design-system.md</div>
        </div>
        {NAV.map(([group, items]) => (
          <div key={group} className="flex flex-col">
            <div className="px-2 pb-1 text-caption font-semibold text-fg-faint">{group}</div>
            {items.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="rounded-btn px-2 py-1 text-callout text-fg-2 transition hover:bg-hover hover:text-fg">
                {label}
              </a>
            ))}
          </div>
        ))}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <main className="mx-auto max-w-5xl px-8 pb-16">
          <header className="flex flex-col gap-1 border-b border-line py-8">
            <h1 className="text-title1 font-semibold">Artex design system</h1>
            <p className="t-secondary max-w-2xl">
              After Apple's Human Interface Guidelines for macOS, dark mode. Every example here is built from the app's own index.css and components: before building UI, find the
              pattern and copy its markup from src/design/main.tsx. The rules are in docs/design-system.md; scripts/check-ui.mjs fails the build on anything outside them.
            </p>
          </header>
          <Foundations />
          <Controls />
          <Patterns />
        </main>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
)
