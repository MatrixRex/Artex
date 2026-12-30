/** Collapsed folder tile drawn inside a collapsed Frame on the Leafer canvas: a Windows-style Pictures folder icon
 *  and an item-count badge, while all child cards are hidden and their decoded image RAM is released. */
import { Box, registerUI, type ILeaferCanvas, type IRenderOptions } from 'leafer-editor'
import { CANVAS, FONT } from '../lib/palette'

export const FOLDER_W = 164
export const FOLDER_H = 132

export class FolderBadge extends Box {
  override get __tag() {
    return 'ArtexFolderBadge'
  }

  count = 0

  static make(count: number) {
    const b = new FolderBadge({ x: 0, y: 0, width: FOLDER_W, height: FOLDER_H, hitSelf: false, hitChildren: false })
    b.count = count
    return b
  }

  override __draw(canvas: ILeaferCanvas, _options: IRenderOptions) {
    const ctx = canvas.context as unknown as CanvasRenderingContext2D
    const w = this.__.width ?? FOLDER_W
    const h = this.__.height ?? FOLDER_H

    // Subtle tile background.
    ctx.beginPath()
    ctx.roundRect(0, 0, w, h, 12)
    ctx.fillStyle = CANVAS.card
    ctx.fill()
    ctx.strokeStyle = CANVAS.cardEdge
    ctx.lineWidth = 1
    ctx.stroke()

    // Windows-style picture folder icon centred in the tile.
    const fw = 84
    const fh = 64
    const fx = (w - fw) / 2
    const fy = (h - fh) / 2 + 2

    // Back folder tab + body.
    ctx.beginPath()
    ctx.moveTo(fx + 6, fy)
    ctx.lineTo(fx + 30, fy)
    ctx.quadraticCurveTo(fx + 34, fy, fx + 37, fy + 5)
    ctx.lineTo(fx + 40, fy + 9)
    ctx.lineTo(fx + fw - 6, fy + 9)
    ctx.quadraticCurveTo(fx + fw, fy + 9, fx + fw, fy + 15)
    ctx.lineTo(fx + fw, fy + fh - 6)
    ctx.quadraticCurveTo(fx + fw, fy + fh, fx + fw - 6, fy + fh)
    ctx.lineTo(fx + 6, fy + fh)
    ctx.quadraticCurveTo(fx, fy + fh, fx, fy + fh - 6)
    ctx.lineTo(fx, fy + 6)
    ctx.quadraticCurveTo(fx, fy, fx + 6, fy)
    ctx.closePath()
    ctx.fillStyle = CANVAS.folderBack
    ctx.fill()

    // Photo sheet peeking out behind the front flap.
    ctx.beginPath()
    ctx.roundRect(fx + 10, fy + 13, fw - 20, 14, 2)
    ctx.fillStyle = CANVAS.fg2
    ctx.fill()

    // Front folder flap.
    const flapY = fy + 18
    ctx.beginPath()
    ctx.roundRect(fx, flapY, fw, fh - 18, [4, 4, 6, 6])
    ctx.fillStyle = CANVAS.folderFront
    ctx.fill()

    // Top edge highlight on the front flap.
    ctx.fillStyle = CANVAS.folderHighlight
    ctx.fillRect(fx + 2, flapY + 1, fw - 4, 1.5)

    // Picture emblem (framed mountain + sun) on the front flap.
    const pw = 24
    const ph = 18
    const px = fx + (fw - pw) / 2
    const py = flapY + (fh - 18 - ph) / 2
    ctx.strokeStyle = CANVAS.folderDetail
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.roundRect(px, py, pw, ph, 2.5)
    ctx.stroke()

    ctx.fillStyle = CANVAS.folderDetail
    ctx.beginPath()
    ctx.arc(px + 7, py + 6.5, 2, 0, Math.PI * 2)
    ctx.fill()

    ctx.beginPath()
    ctx.moveTo(px + 3, py + ph - 3)
    ctx.lineTo(px + 9.5, py + 9.5)
    ctx.lineTo(px + 14, py + 13)
    ctx.lineTo(px + 17.5, py + 10.5)
    ctx.lineTo(px + pw - 3, py + ph - 3)
    ctx.closePath()
    ctx.fill()

    // Item-count pill in the top-right corner.
    if (this.count > 0) {
      const label = String(this.count)
      ctx.font = `600 11px ${FONT}`
      const tw = ctx.measureText(label).width
      const bw = Math.max(20, tw + 12)
      const bh = 20
      const bx = w - bw - 8
      const by = 8
      ctx.beginPath()
      ctx.roundRect(bx, by, bw, bh, bh / 2)
      ctx.fillStyle = CANVAS.cardRaised
      ctx.fill()
      ctx.strokeStyle = CANVAS.cardEdge
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.fillStyle = CANVAS.fg2
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, bx + bw / 2, by + bh / 2 + 0.5)
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
    }
  }
}

registerUI()(FolderBadge)
