import { StrictMode } from 'react'
import { configureHost } from './runtime/host'
import { isTauri } from '@tauri-apps/api/core'
import { createRoot } from 'react-dom/client'
import '@nebula/runtime-ui/styles.css'
import './index.css'
import { initializeBorders, initializeTheme } from '@nebula/runtime-ui'
import { AppErrorBoundary } from '@nebula/runtime-ui'
import { DesktopErrorBoundary } from './components/layout/DesktopErrorBoundary'
import { DesktopTitleBar } from './components/layout/DesktopTitleBar'
import { desktopWindowChrome } from './windowChrome'
import { followWindowTheme } from './windowTheme'
import { restoreZoom } from './zoom'

const desktop = isTauri() || '__TAURI_INTERNALS__' in globalThis

async function start() {
  if (desktop) {
    configureHost(null)
    await restoreZoom()
  }
  initializeTheme()
  // The stylesheet is in: the colour set by startup-theme.js has done its work.
  document.documentElement.style.removeProperty('background-color')
  if (desktop) followWindowTheme()
  initializeBorders()
  const search = new URLSearchParams(window.location.search)
  const gallery = window.location.pathname === '/dev/components'
  if (import.meta.env.DEV && (gallery || search.has('desktop-gallery-screen'))) {
    const { default: Page } = gallery
      ? await import('./preview/DesktopComponentGallery')
      : await import('./preview/DesktopGalleryScreen')
    createRoot(document.getElementById('root')!).render(<StrictMode><Page /></StrictMode>)
    return
  }
  const previewMode = import.meta.env.DEV
    ? search.get('preview')
    : null
  let preview = null
  if (previewMode) {
    const previews = await import('@nebula/runtime-ui/testing')
    if (previews.isMockRuntimePreviewMode(previewMode)) {
      preview = previews.createMockRuntimePreview(previewMode)
    }
  }
  const { default: App } = await import('./App.tsx')

  const Boundary = desktop ? DesktopErrorBoundary : AppErrorBoundary
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Boundary>
      <App
        transport={preview?.transport}
        workspaceProps={preview?.workspaceProps}
      />
      </Boundary>
    </StrictMode>,
  )
}

void start().catch(error => {
  console.error('[nubols] interface startup failed', error)
  // Module-loading failures happen before React can mount its boundary.
  const root = document.getElementById('root')
  if (!root) return
  const panel = document.createElement('main')
  panel.setAttribute('role', 'alert')
  panel.className = 'fixed inset-0 flex flex-col items-center justify-center gap-4 bg-black p-6 text-white'
  const title = document.createElement('h1')
  title.textContent = 'Nubols couldn’t start its interface'
  const detail = document.createElement('p')
  detail.textContent = error instanceof Error ? error.message : String(error)
  const retry = document.createElement('button')
  retry.textContent = 'Reload Nubols'
  retry.className = 'rounded-lg border border-white/30 px-4 py-2'
  retry.onclick = () => window.location.reload()
  panel.append(title, detail, retry)
  root.replaceChildren(panel)
  if (desktop) {
    const bar = document.createElement('div')
    root.append(bar)
    createRoot(bar).render(<DesktopTitleBar plain chrome={desktopWindowChrome()} />)
  }
})
