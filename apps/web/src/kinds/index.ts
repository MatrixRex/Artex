/** The web side of each card kind (types.ts): kindView(s.kind). A kind this Artex does not know gets unknownView, never
 *  the image one. */
import { isCardKind, type CardKind } from '../lib/types'
import { emptyView } from './empty'
import { imageView } from './image'
import { animationView } from './animation'
import { chatView } from './chat'
import { videoView } from './video'
import { modelView } from './model'
import { slidesView } from './slides'
import { unknownView } from './unknown'
import { vectorView } from './vector'
import type { KindView, OpenView } from './types'

export type { DrawInfo, KindActions, KindView, LiveDraw, OpenView, OverlayBox, StripTool } from './types'

const VIEWS: Record<CardKind, KindView> = { empty: emptyView, image: imageView, vector: vectorView, animation: animationView, video: videoView, model: modelView, chat: chatView, slides: slidesView }

export const kindView = (kind: string): KindView => (isCardKind(kind) ? VIEWS[kind] : unknownView)

/** Every kind's open view, once each (leafer/openViews.ts: one is open at a time). */
export const OPEN_VIEWS: OpenView[] = [...new Set(Object.values(VIEWS).flatMap((v) => (v.open ? [v.open] : [])))]
