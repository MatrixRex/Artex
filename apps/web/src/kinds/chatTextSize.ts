/** The size of the text inside chat cards on the board (the thread and the reply box). It is in board space: it zooms
 *  with the card, and the size here scales it (1: one text px is one card unit, so at 100% zoom it is the UI's size).
 *  Kept per machine, for every chat card; set from a chat card's menu (Text size). */
import { create } from 'zustand'

const KEY = 'artex.chatTextSize'
const CHAT_TEXT_MIN = 0.5
const CHAT_TEXT_MAX = 3
/** The sizes the Text size submenu offers. */
export const CHAT_TEXT_SIZES = [0.75, 1, 1.25, 1.5, 2]
const DEFAULT = 1

const clamp = (v: number) => Math.min(CHAT_TEXT_MAX, Math.max(CHAT_TEXT_MIN, v))

function saved() {
  try {
    const v = Number(localStorage.getItem(KEY))
    return v ? clamp(v) : DEFAULT
  } catch {
    return DEFAULT
  }
}

export const useChatTextSize = create<{ size: number }>(() => ({ size: saved() }))

export function setChatTextSize(v: number) {
  const size = clamp(Math.round(v * 100) / 100)
  useChatTextSize.setState({ size })
  try {
    localStorage.setItem(KEY, String(size))
  } catch {
    /* not kept */
  }
}
