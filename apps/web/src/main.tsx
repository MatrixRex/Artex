import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'

// A picture that fails to load shows a quiet placeholder, not the browser's broken-image icon (pictures drawn on the
// canvas load outside the page and aren't affected).
const MISSING = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#636366" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 16l5-5 4 4 3-3 6 6"/><path d="M4 4l16 16"/></svg>')}` // ui-allow: an SVG data URL
addEventListener(
  'error',
  (e) => {
    const img = e.target
    if (!(img instanceof HTMLImageElement) || img.dataset.missing) return
    img.dataset.missing = '1'
    img.title ||= 'This picture is missing'
    img.src = MISSING
  },
  true,
)

// The board draws card titles in Inter on a canvas, which doesn't wait for web fonts: load the weights it uses first
// (bundled, so this is quick; after 1.5 s it renders anyway).
const fonts = Promise.all(['400 12px', '500 12px', '600 12px'].map((w) => document.fonts.load(`${w} "Inter Variable"`)))
void Promise.race([fonts, new Promise((r) => setTimeout(r, 1500))]).finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  ),
)
