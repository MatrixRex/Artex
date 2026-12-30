const paper = require('paper'); paper.setup(new paper.Size(1,1))
const off = require('paperjs-offset'); const PaperOffset = off.PaperOffset || off.default || off
const PathKitInit = require('pathkit-wasm/bin/pathkit.js')
const cases = {
  'S curve': 'M0 0 C100 0 0 100 100 100',
  'zigzag sharp corners': 'M0 0 L50 80 L100 0 L150 80 L200 0',
  'tight loop': 'M0 0 C200 200 -100 200 100 0',
  'closed circle': 'M100 0 C100 55 55 100 0 100 C-55 100 -100 55 -100 0 C-100 -55 -55 -100 0 -100 C55 -100 100 -55 100 0 Z',
}
// area by raster sampling (1-unit grid), nonzero
function rasterArea(item, b) { let n = 0; for (let x = b.left - 30; x < b.right + 30; x += 1) for (let y = b.top - 30; y < b.bottom + 30; y += 1) if (item.contains(new paper.Point(x + .5, y + .5))) n++; return n }
PathKitInit({ wasmBinary: require('fs').readFileSync(require.resolve('pathkit-wasm/bin/pathkit.wasm')) }).then(PK => {
  for (const [name, d] of Object.entries(cases)) {
    const src = new paper.Path({ pathData: d, insert: false })
    let po, perr = ''
    try { po = PaperOffset.offsetStroke(src, 10, { cap: 'round', join: 'round', insert: false }) } catch (e) { perr = e.message }
    const pk = PK.FromSVGString(d); pk.stroke({ width: 20, join: PK.StrokeJoin.ROUND, cap: PK.StrokeCap.ROUND }); pk.simplify()
    const pkItem = new paper.CompoundPath({ pathData: pk.toSVGString(), insert: false })
    const b = src.bounds
    let truth = 0; for (let x = b.left - 30; x < b.right + 30; x += 1) for (let y = b.top - 30; y < b.bottom + 30; y += 1) { const q = new paper.Point(x + .5, y + .5); if (src.getNearestPoint(q).getDistance(q) <= 10) truth++ }
    console.log(name.padEnd(22), 'true area', truth, '|', 'paperjs-offset area', perr ? 'THROW ' + perr : rasterArea(po, b), '| pathkit area', rasterArea(pkItem, b))
  }
})
