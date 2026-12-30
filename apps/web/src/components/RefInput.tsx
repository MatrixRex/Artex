import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import clsx from 'clsx'
import { fileUrl } from '../lib/api'
import { pastingCopiedCard } from '../studio/copyImage'
import { studio } from '../studio/store'
import { usePrompt } from '../studio/prompt'

/** Text input that holds chips:
 *  - image references: Ctrl+C a card on the canvas, Ctrl+V here → an inline thumbnail ({{ref:<card id>}});
 *    the server attaches each referenced image.
 *  - prompt presets ({{preset:<id>}}), inserted from the bar or the Presets tab; hover a preset chip and press
 *    its ⤓ button to turn it into its plain, editable text. */

const TOKEN = /\{\{(ref|preset):([\w-]+)\}\}/g
const COPY_TTL = 60 * 60_000
/** Clipboard type of text copied from a prompt box, chips kept as their tokens (text/plain gets their labels). */
const CLIP_TYPE = 'application/x-artex-prompt'

/** The prompt text a paste carries: copied from a prompt box (its chips kept), or plain text. */
export const promptOfClip = (dt: DataTransfer) => dt.getData(CLIP_TYPE) || null

/** The card ids of the reference chips in a prompt text. */
export const refIdsOf = (value: string) => [...value.matchAll(TOKEN)].filter((m) => m[1] === 'ref').map((m) => m[2])

/** A prompt text as plain text: reference chips as their card labels (`refs: false` drops them), presets as their text. */
export function plainOf(value: string, refs = true) {
  const { stacks } = studio.get()
  const { presets } = usePrompt.getState()
  return value.replace(TOKEN, (_, kind: string, id: string) =>
    kind === 'preset' ? (presets.find((p) => p.id === id)?.prompt ?? '') : refs ? stacks[id]?.label || id : '',
  )
}

/** The cards a paste brings from the canvas (the card copied there with Ctrl+C), or null when it is something else. */
export function pastedCards(dt: DataTransfer) {
  const text = dt.getData('text/plain')
  const copied = studio.get().copied
  // Cards copied on the canvas paste as references: the clipboard then holds tldraw's shapes, or no plain text.
  const fromCanvas = /tldraw/i.test(dt.getData('text/html')) || !text.trim()
  const files = [...dt.files]
  const ours = files.length ? pastingCopiedCard(files) : fromCanvas
  return copied && Date.now() - copied.at < COPY_TTL && fromCanvas && ours ? copied.ids : null
}

export interface RefInputHandle {
  focus(): void
  /** Text before the caret in the current text run (for `/` snippets). */
  textBeforeCaret(): string
  /** Delete `n` characters before the caret, then insert text there. */
  replaceBeforeCaret(n: number, text: string): void
  /** Insert a prompt-preset chip at the caret (or at the end). Deletes `deleteBefore` characters first. */
  insertPreset(id: string, deleteBefore?: number): void
}

interface Props {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void
  onCaret?: () => void
  /** data-* marker so shortcuts can focus it. */
  marker?: string
}

function chip(id: string) {
  const s = studio.get().stacks[id]
  const el = document.createElement('span')
  el.contentEditable = 'false'
  el.dataset.ref = id
  el.className = 'ref-chip'
  el.title = `Reference: ${s?.label || id}`
  if (s?.image) {
    const img = document.createElement('img')
    img.src = fileUrl(s.image.thumb)
    el.appendChild(img)
  }
  const label = document.createElement('span')
  label.textContent = s?.label || s?.image?.prompt?.slice(0, 24) || id
  el.appendChild(label)
  return el
}

function presetChip(id: string) {
  const p = usePrompt.getState().presets.find((x) => x.id === id)
  const el = document.createElement('span')
  el.contentEditable = 'false'
  el.dataset.preset = id
  el.className = 'preset-chip'
  el.title = p ? `${p.name}: ${p.prompt}` : id
  el.appendChild(document.createTextNode(p?.name ?? id))
  const brk = document.createElement('button')
  brk.type = 'button'
  brk.dataset.break = ''
  brk.className = 'preset-break'
  brk.title = 'Turn into editable text'
  brk.textContent = '⤓'
  el.appendChild(brk)
  return el
}

function nodesOf(value: string) {
  const out: Node[] = []
  let last = 0
  for (const m of value.matchAll(TOKEN)) {
    if (m.index! > last) out.push(document.createTextNode(value.slice(last, m.index)))
    out.push(m[1] === 'preset' ? presetChip(m[2]) : chip(m[2]))
    last = m.index! + m[0].length
  }
  if (last < value.length) out.push(document.createTextNode(value.slice(last)))
  return out
}

function render(root: HTMLElement, value: string) {
  root.replaceChildren(...nodesOf(value))
}

function serialize(node: Node): string {
  let out = ''
  node.childNodes.forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) out += n.textContent ?? ''
    else if (n instanceof HTMLElement) {
      if (n.dataset.ref) out += `{{ref:${n.dataset.ref}}}`
      else if (n.dataset.preset) out += `{{preset:${n.dataset.preset}}}`
      else if (n.tagName === 'BR') out += '\n'
      else out += (n.tagName === 'DIV' && out && !out.endsWith('\n') ? '\n' : '') + serialize(n)
    }
  })
  return out
}

export const RefInput = forwardRef<RefInputHandle, Props>(function RefInput({ value, onChange, placeholder, className, onKeyDown, onCaret, marker }, ref) {
  const root = useRef<HTMLDivElement>(null)
  const emitted = useRef<string | null>(null)

  // Re-render only for changes that did not come from typing here.
  useEffect(() => {
    if (root.current && value !== emitted.current) {
      render(root.current, value)
      emitted.current = value
      // Focused (a hint chip added text, Enhance rewrote it): the caret goes after the text, so typing carries on.
      if (document.activeElement === root.current) {
        const r = document.createRange()
        r.selectNodeContents(root.current)
        r.collapse(false)
        getSelection()?.removeAllRanges()
        getSelection()?.addRange(r)
      }
    }
  }, [value])

  const emit = () => {
    const v = serialize(root.current!)
    emitted.current = v
    onChange(v)
    onCaret?.()
  }

  // Copy and cut keep the chips: the clipboard gets the text with their tokens (pasted into a prompt box they come
  // back as chips, into a chat reply the references are attached) and their labels as plain text for other apps.
  // On the window, ahead of the board's document listener that stops the event for selected text.
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      const sel = getSelection()
      const el = root.current
      if (!el || !e.clipboardData || !sel?.rangeCount || sel.isCollapsed) return
      const range = sel.getRangeAt(0)
      if (!el.contains(range.commonAncestorContainer)) return
      const v = serialize(range.cloneContents())
      e.clipboardData.setData(CLIP_TYPE, v)
      e.clipboardData.setData('text/plain', plainOf(v))
      e.preventDefault()
      if (e.type === 'cut') {
        range.deleteContents()
        emit()
      }
    }
    addEventListener('copy', onCopy, true)
    addEventListener('cut', onCopy, true)
    return () => {
      removeEventListener('copy', onCopy, true)
      removeEventListener('cut', onCopy, true)
    }
  })

  const insertNodes = (nodes: Node[]) => {
    const sel = getSelection()
    const el = root.current!
    let range = sel && sel.rangeCount ? sel.getRangeAt(0) : null
    if (!range || !el.contains(range.startContainer)) {
      range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
    }
    range.deleteContents()
    for (const n of nodes) {
      range.insertNode(n)
      range.setStartAfter(n)
    }
    range.collapse(true)
    sel?.removeAllRanges()
    sel?.addRange(range)
    emit()
  }

  useImperativeHandle(ref, () => ({
    focus: () => root.current?.focus(),
    textBeforeCaret() {
      const sel = getSelection()
      if (!sel?.rangeCount || !root.current?.contains(sel.anchorNode)) return ''
      const n = sel.anchorNode
      return n?.nodeType === Node.TEXT_NODE ? (n.textContent ?? '').slice(0, sel.anchorOffset) : ''
    },
    replaceBeforeCaret(n, text) {
      const sel = getSelection()
      if (!sel?.rangeCount) return
      const node = sel.anchorNode
      if (node?.nodeType === Node.TEXT_NODE && n > 0) {
        const r = document.createRange()
        r.setStart(node, Math.max(0, sel.anchorOffset - n))
        r.setEnd(node, sel.anchorOffset)
        sel.removeAllRanges()
        sel.addRange(r)
      }
      insertNodes([document.createTextNode(text)])
    },
    insertPreset(id, deleteBefore = 0) {
      const sel = getSelection()
      if (deleteBefore && sel?.rangeCount && root.current?.contains(sel.anchorNode) && sel.anchorNode?.nodeType === Node.TEXT_NODE) {
        const r = document.createRange()
        r.setStart(sel.anchorNode, Math.max(0, sel.anchorOffset - deleteBefore))
        r.setEnd(sel.anchorNode, sel.anchorOffset)
        sel.removeAllRanges()
        sel.addRange(r)
      }
      insertNodes([presetChip(id), document.createTextNode(' ')])
    },
  }))

  return (
    <div
      ref={root}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline
      data-placeholder={placeholder}
      data-empty={!value}
      {...(marker ? { [`data-${marker}`]: '' } : {})}
      className={clsx('ref-input', className)}
      onInput={emit}
      onMouseDown={(e) => {
        // ⤓ on a preset chip: replace the chip with its text so it can be edited.
        const btn = (e.target as HTMLElement).closest('[data-break]')
        const chipEl = btn?.closest('[data-preset]') as HTMLElement | null
        if (!chipEl) return
        e.preventDefault()
        const p = usePrompt.getState().presets.find((x) => x.id === chipEl.dataset.preset)
        chipEl.replaceWith(document.createTextNode(p?.prompt ?? ''))
        emit()
      }}
      onKeyUp={() => onCaret?.()}
      onClick={() => onCaret?.()}
      onKeyDown={(e) => {
        e.stopPropagation()
        onKeyDown?.(e)
        if (e.defaultPrevented) return
        // Enter is a new line unless onKeyDown took it (the prompt bar runs on Enter, other boxes on Ctrl+Enter).
        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
          e.preventDefault()
          insertNodes([document.createTextNode('\n')])
        }
      }}
      onPaste={(e) => {
        e.preventDefault()
        const prompt = promptOfClip(e.clipboardData)
        if (prompt) return insertNodes(nodesOf(prompt))
        const cards = pastedCards(e.clipboardData)
        if (cards) return insertNodes(cards.flatMap((id) => [chip(id), document.createTextNode(' ')]))
        const text = e.clipboardData.getData('text/plain')
        if (text) insertNodes([document.createTextNode(text)])
      }}
      onDrop={(e) => e.preventDefault()}
    />
  )
})
