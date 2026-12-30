/** The catalogue's Design panel (Vector edit's Inspector; the live one is leafer/vector/DesignPanel.tsx): Figma's order and rows on our controls, spaced
 *  by proximity: fields that belong together share one box, as the booleans share one strip (components/PropGrid.tsx). Static values; the folds, the effect rows and the stroke's options open and
 *  close. */
import { useState, type ReactNode } from 'react'
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical,
  AlignVerticalDistributeCenter, ChevronDown, ChevronRight, Droplet, Eye, EyeOff, FlipHorizontal2, FlipVertical2, Group, Link2, Minus, Paintbrush, Repeat,
  RotateCw, SlidersHorizontal, SquareRoundCorner, SquaresExclude, SquaresIntersect, SquaresSubtract, SquaresUnite, Spline, Type, Waypoints,
} from 'lucide-react'
import clsx from 'clsx'
import { ColorPicker, IconButton, Section, Toggle } from '../components/ui'
import { Box, Choice, Grid, ItemRow, Num, PlusMenu, Prop, PropRow } from '../components/PropGrid'

const RED = '#E8483A' // ui-allow: a demo swatch
const INK = '#1D1D1F' // ui-allow: a demo swatch
const SHADOW = '#000000' // ui-allow: a demo swatch

const opts = (...l: string[]) => l.map((v) => ({ v, label: v }))
const BLENDS = opts('Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten')
const KINDS = opts('Solid', 'Linear', 'Radial', 'Angular', 'Diamond', 'Image', 'Pattern')
const EFFECTS = opts('Drop shadow', 'Inner shadow', 'Layer blur', 'Background blur', 'Progressive blur', 'Noise', 'Texture')

/** A number with its own state, for the demo. */
function N(p: Omit<Parameters<typeof Prop>[0], 'onChange'>) {
  const [v, setV] = useState(p.value)
  return <Prop {...p} value={v} onChange={setV} />
}

/** A number inside a shared Box, with its own state, for the demo. */
function M(p: Omit<Parameters<typeof Num>[0], 'onChange'>) {
  const [v, setV] = useState(p.value)
  return <Num {...p} value={v} onChange={setV} />
}

/** A choice with its own state, for the demo. */
function C(p: Omit<Parameters<typeof Choice>[0], 'onChange'>) {
  const [v, setV] = useState(p.value)
  return <Choice {...p} value={v} onChange={setV} />
}

/** One paint (a fill or the stroke): swatch, kind and opacity together; eye and remove at the end; its details under
 *  the kind. */
function PaintLine({ color, kind, details, detailTail }: { color: string; kind: string; details?: ReactNode; detailTail?: ReactNode }) {
  const [c, setC] = useState(color)
  const [shown, setShown] = useState(true)
  return (
    <ItemRow
      lead={<ColorPicker value={c} onChange={setC} />}
      details={details}
      detailTail={detailTail}
      box={
      <Box>
        <select className="select-bare flex-1" defaultValue={kind} title="Kind of paint">
          {KINDS.map((k) => (
            <option key={k.v}>{k.label}</option>
          ))}
        </select>
        <M fixed title="Opacity" value={100} unit="%" />
      </Box>
      }
      tail={
        <span className="btn-group">
          <IconButton size="sm" icon={shown ? Eye : EyeOff} label={shown ? 'Hide' : 'Show'} onClick={() => setShown(!shown)} />
          <IconButton size="sm" icon={Minus} label="Remove" />
        </span>
      }
    />
  )
}

/** An effect: fold, name and main value together; eye and remove at the end; its settings right under it. */
function EffectLine({ name, main, unit, children, open: start = false }: { name: string; main: number; unit?: string; children?: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(start)
  const [shown, setShown] = useState(true)
  return (
    <div className="flex flex-col">
      <div className="flex h-7 items-center gap-1">
        <button className="grid size-4 shrink-0 place-items-center rounded-inner text-fg-faint hover:text-fg" aria-label={open ? 'Fold' : 'Settings'} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        <button className={clsx('min-w-0 truncate text-left text-callout', shown ? 'text-fg-2' : 'text-fg-faint')} onClick={() => setOpen(!open)}>
          {name}
        </button>
        <Box className="ml-2 w-16">
          <M title="Opacity" value={main} unit={unit} />
        </Box>
        <span className="btn-group ml-auto">
          <IconButton size="sm" icon={shown ? Eye : EyeOff} label={shown ? 'Hide' : 'Show'} onClick={() => setShown(!shown)} />
          <IconButton size="sm" icon={Minus} label="Remove" />
        </span>
      </div>
      {open && <div className="mt-1 ml-2 border-l border-line pl-3">{children}</div>}
    </div>
  )
}

const ALIGNS = [AlignStartVertical, AlignCenterVertical, AlignEndVertical, AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal]

/** An action in the Actions section: a full-width ghost row with its icon and keys. */
const Act = ({ icon: I, label, keys }: { icon: typeof Group; label: string; keys?: string }) => (
  <button className="btn-ghost btn-sm w-full justify-start">
    <I className="size-3.5" /> {label}
    {keys && <span className="ml-auto text-fg-faint">{keys}</span>}
  </button>
)

export function DesignPanelDemo({ multi }: { multi?: boolean }) {
  const [more, setMore] = useState(false)
  return (
    <div className="flex w-[280px] flex-col overflow-hidden rounded-pop border border-line bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="btn-group">
          {ALIGNS.slice(0, 3).map((I, i) => (
            <IconButton key={i} size="sm" icon={I} label="Align" />
          ))}
        </span>
        <span className="btn-group">
          {ALIGNS.slice(3).map((I, i) => (
            <IconButton key={i} size="sm" icon={I} label="Align" />
          ))}
        </span>
        <span className="btn-group">
          <IconButton size="sm" icon={AlignHorizontalDistributeCenter} label="Distribute horizontally" disabled={!multi} />
          <IconButton size="sm" icon={AlignVerticalDistributeCenter} label="Distribute vertically" disabled={!multi} />
        </span>
      </div>

      <Section title="Position">
        <Grid cols3>
          <Box wide>
            <M label="X" value={304.9} />
            <M label="Y" value={153.3} />
          </Box>
          <span />
          <Box wide>
            <M label="W" value={891.1} />
            <M label="H" value={749.2} />
          </Box>
          <IconButton size="sm" outline icon={Link2} label="Lock the ratio of W and H" />
        </Grid>
        <Grid cols3 gap>
          <N icon={RotateCw} title="Rotation" value={0} unit="°" />
          <span className="btn-group justify-self-start">
            <IconButton size="sm" icon={FlipHorizontal2} label="Flip horizontally" />
            <IconButton size="sm" icon={FlipVertical2} label="Flip vertically" />
          </span>
        </Grid>
      </Section>

      {!multi && (
        <Section title="Star">
          <Grid>
            <Box wide>
              <M label="Points" value={5} />
              <M label="Ratio" value={38} unit="%" />
            </Box>
          </Grid>
        </Section>
      )}

      <Section title="Appearance">
        <Grid>
          <N icon={Droplet} title="Opacity" value={100} unit="%" />
          <C title="Blend mode" value="Normal" options={BLENDS} />
        </Grid>
        {!multi && (
          <Grid gap>
            <Box wide>
              <M icon={SquareRoundCorner} title="Corner radius" value={12} />
              <M label="Smooth" title="Corner smoothing (60%: the iOS look)" value={60} unit="%" />
            </Box>
          </Grid>
        )}
      </Section>

      <Section title="Fill" actions={<PlusMenu label="Add a fill" onAdd={() => {}} />}>
        <PaintLine color={RED} kind={multi ? 'Linear' : 'Solid'} details={multi && <N label="Angle" value={90} unit="°" />} />
      </Section>

      <Section title="Stroke" actions={<PlusMenu label="Add a stroke" onAdd={() => {}} />}>
        <PaintLine
          color={INK}
          kind="Solid"
          details={
            <div className="grid grid-cols-2 gap-1">
              <N label="Weight" value={3.5} />
              <C title="Where the stroke sits on the outline" value="Centre" options={opts('Inside', 'Centre', 'Outside')} />
            </div>
          }
          detailTail={<IconButton size="sm" outline icon={SlidersHorizontal} on={more} label="More stroke settings: ends, joins, dashes, arrows, profile, brush" onClick={() => setMore(!more)} />}
        />
        {more && (
          <>
            <Grid gap>
              <C label="Ends" value="Round" options={opts('None', 'Round', 'Square')} />
              <C label="Join" value="Round" options={opts('Mitre', 'Round', 'Bevel')} />
              <Box wide>
                <M label="Dash" value={0} />
                <M label="Gap" value={0} />
              </Box>
            </Grid>
            <Grid gap>
              <C label="Start" value="None" options={opts('None', 'Line arrow', 'Triangle')} />
              <C label="End" value="Triangle" options={opts('None', 'Line arrow', 'Triangle')} />
            </Grid>
            <Grid gap>
              <C wide label="Profile" value="Uniform" options={opts('Uniform', 'Taper', 'Swell')} />
              <C wide label="Brush" value="None" options={opts('None', 'Ink', 'Chalk')} />
            </Grid>
          </>
        )}
      </Section>

      <Section title="Effects" actions={<PlusMenu label="Add an effect" items={EFFECTS} onAdd={() => {}} />}>
        <div className="flex flex-col gap-2">
          <EffectLine name="Drop shadow" main={25} unit="%" open>
            <Grid>
              <Box wide>
                <M label="X" value={0} />
                <M label="Y" value={4} />
              </Box>
              <Box wide>
                <M label="Blur" value={8} />
                <M label="Spread" value={0} />
              </Box>
            </Grid>
            <Grid gap>
              <PropRow wide label="Colour">
                <Box className="items-center gap-2 divide-x-0 pl-0.5">
                  <ColorPicker inset value={SHADOW} onChange={() => {}} />
                  <span className="text-fg-2 tabular-nums">000000</span>
                </Box>
              </PropRow>
              <C wide label="Blend" value="Normal" options={BLENDS} />
              <PropRow wide label="Cut out" title="Hide the shadow behind the shape (it shows only outside it)">
                <Toggle on className="flex-1" onChange={() => {}}>
                  Hide behind shape
                </Toggle>
              </PropRow>
            </Grid>
          </EffectLine>
          <EffectLine name="Layer blur" main={4} />
        </div>
      </Section>

      <Section title="Actions">
        {multi && (
          <div className="mb-2 flex items-center gap-2">
            <span className="btn-group">
              <IconButton size="sm" icon={SquaresUnite} label="Union (Ctrl+Alt+U)" />
              <IconButton size="sm" icon={SquaresSubtract} label="Subtract (Ctrl+Alt+S)" />
              <IconButton size="sm" icon={SquaresIntersect} label="Intersect (Ctrl+Alt+I)" />
              <IconButton size="sm" icon={SquaresExclude} label="Exclude (Ctrl+Alt+X)" />
            </span>
            <button className="btn-outline btn-sm">Flatten</button>
          </div>
        )}
        <div className="btn-group w-full flex-col divide-x-0 divide-y">
          {multi ? <Act icon={Group} label="Group" keys="Ctrl+G" /> : <Act icon={Spline} label="Outline stroke" keys="Ctrl+Alt+O" />}
          {multi ? <Act icon={Waypoints} label="Repeat along path" /> : <Act icon={Type} label="Text on path" />}
          <Act icon={Repeat} label="Repeat…" />
          <Act icon={Paintbrush} label="Make brush…" />
        </div>
      </Section>
    </div>
  )
}
