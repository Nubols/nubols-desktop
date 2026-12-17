import { useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Maximize2, Minimize2, Minus, PanelLeft, X } from 'lucide-react'
import type { WindowChrome } from '@nebula/runtime-ui'

/**
 * Standalone desktop chrome; never mounted by the shared runtime UI.
 * `controls-right` (Windows, Linux) draws minimize, maximize and close;
 * `controls-left` (macOS) leaves the system buttons to the OS and keeps clear of them.
 */
export function DesktopTitleBar({ chrome = 'controls-right', workspaceTools, dragRegion = true }: { chrome?: WindowChrome; workspaceTools?: { open: boolean; toggle: () => void } | null; dragRegion?: boolean }) {
  const drawControls = chrome === 'controls-right'
  const [maximized, setMaximized] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const window = getCurrentWindow()
    let disposed = false
    let unlisten: (() => void) | undefined
    const update = async () => {
      try {
        const value = await window.isMaximized()
        if (!disposed) setMaximized(value)
      } catch (error) { console.error('[nubols] window state failed', error) }
    }
    void update()
    void window.onResized(() => { void update() }).then(stop => {
      if (disposed) stop()
      else unlisten = stop
    }).catch(error => console.error('[nubols] window resize listener failed', error))
    return () => { disposed = true; unlisten?.() }
  }, [])

  const act = async (action: 'minimize' | 'maximize' | 'close') => {
    setError('')
    try {
      const window = getCurrentWindow()
      if (action === 'minimize') await window.minimize()
      else if (action === 'close') await window.close()
      else {
        await window.toggleMaximize()
        setMaximized(await window.isMaximized())
      }
    } catch {
      setError('Window control failed. Please try again.')
    }
  }

  return (
    <header data-runtime-window-chrome className="pointer-events-none fixed inset-x-0 top-0 z-[130] flex h-9 select-none items-center bg-transparent text-[var(--color-text-primary)]">
      {/* The ready workspace supplies pane-local drag regions that exclude its sidebar. */}
      <div data-tauri-drag-region className={`desktop-caption-drag-region ${dragRegion ? 'pointer-events-auto' : 'pointer-events-none'} flex h-full min-w-0 flex-1 items-center ${drawControls ? 'px-4' : 'pl-20 pr-4'}`}>
        {error && <span role="alert" className="pointer-events-none truncate text-xs">{error}</span>}
      </div>
      <div className="app-heading-blob desktop-window-controls pointer-events-auto flex h-full shrink-0">
      {workspaceTools && <button type="button" aria-label={workspaceTools.open ? 'Close workspace tools' : 'Open workspace tools'} aria-expanded={workspaceTools.open} title="Workspace tools" className="desktop-window-button" onClick={workspaceTools.toggle}><PanelLeft size={14} className="rotate-180" /></button>}
      {drawControls && <>
        <button type="button" aria-label="Minimize window" title="Minimize" className="desktop-window-button" onClick={() => { void act('minimize') }}><Minus size={15} /></button>
        <button type="button" aria-label={maximized ? 'Restore window' : 'Maximize window'} title={maximized ? 'Restore' : 'Maximize'} className="desktop-window-button" onClick={() => { void act('maximize') }}>{maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button>
        <button type="button" aria-label="Close window" title="Close" className="desktop-window-button desktop-window-button-close" onClick={() => { void act('close') }}><X size={16} /></button>
      </>}
      </div>
    </header>
  )
}
