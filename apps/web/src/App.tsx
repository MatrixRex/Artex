import { useEffect, useState } from 'react'
import { api, currentProjectId, openProject } from './lib/api'
import { serverEvents } from './lib/events'
import { ProjectPicker } from './components/ProjectPicker'
import { AiNotice } from './components/AiNotice'
import { AiProvidersDialog } from './components/AiProvidersDialog'
import { useAi } from './studio/ai'
import { TabBar, ensureTab } from './components/TabBar'
import { Studio } from './studio/Studio'
import { takeUpdatedFlag, watchForUpdates } from './studio/update'
import { installImageCopy } from './studio/copyImage'

watchForUpdates()
installImageCopy()
// A double-clicked .artex file opens in the app window (not in dev tabs).
if (new URLSearchParams(location.search).get('window') === 'app') {
  serverEvents.on((e) => {
    if (e.type !== 'open') return
    openProject(e.project)
    window.focus()
  })
}

function useProjectId() {
  const [id, setId] = useState(currentProjectId)
  useEffect(() => {
    const on = () => setId(currentProjectId())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  return id
}

/** The app window (opened with ?window=app) reports where it is, so the next launch opens it there. */
function useWindowBounds() {
  useEffect(() => {
    if (new URLSearchParams(location.search).get('window') !== 'app') return
    let last = ''
    const report = (keepalive = false) => {
      if (document.hidden || screenX <= -10000) return // minimized
      const max = outerWidth >= screen.availWidth - 2 && outerHeight >= screen.availHeight - 2
      const b = max ? ({ max: true } as const) : { x: screenX, y: screenY, w: outerWidth, h: outerHeight, max: false }
      const key = JSON.stringify(b)
      if (key === last) return
      last = key
      api.saveWindow(b, keepalive).catch(() => {})
    }
    // Moving a window fires no event: check every couple of seconds.
    const timer = setInterval(report, 2000)
    const onHide = () => report(true)
    addEventListener('pagehide', onHide)
    report()
    return () => {
      clearInterval(timer)
      removeEventListener('pagehide', onHide)
    }
  }, [])
}

export default function App() {
  const projectId = useProjectId()
  const providers = useAi((s) => s.open)
  useWindowBounds()
  const [updated, setUpdated] = useState(takeUpdatedFlag)
  useEffect(() => {
    if (!updated) return
    const t = setTimeout(() => setUpdated(false), 4000)
    return () => clearTimeout(t)
  }, [updated])
  useEffect(() => {
    ensureTab(projectId)
    if (!projectId) document.title = 'Artex'
  }, [projectId])
  return (
    <div className="flex h-screen flex-col bg-canvas">
      <AiNotice />
      {!projectId && <TabBar active="" />}
      <div className="min-h-0 flex-1">{projectId ? <Studio key={projectId} projectId={projectId} /> : <ProjectPicker />}</div>
      {providers && <AiProvidersDialog />}
      {updated && (
        <div className="fixed bottom-24 left-1/2 z-(--z-update) -translate-x-1/2 rounded-full border border-success/40 bg-raised px-4 py-2 text-body text-success shadow-pop">
          Artex updated
        </div>
      )}
    </div>
  )
}
