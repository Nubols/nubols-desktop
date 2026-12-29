import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { useState } from 'react'
import type { Channel } from '@tauri-apps/api/core'
import { createMockRuntimePreview, isMockRuntimePreviewMode } from '@nebula/runtime-ui/testing'
import App from '../App'
import { UpdatesDialog } from '../components/UpdatesPanel'
import { DesktopTerminal } from '../components/workspace/DesktopTerminal'

const settings = new Map([
  ['appearance', 'appearance'],
  ['providers', 'providers'],
  ['models', 'models'],
  ['general', 'general'],
])
const mode = new URLSearchParams(window.location.search).get('desktop-gallery-screen') ?? 'workspace'
const preview = createMockRuntimePreview(isMockRuntimePreviewMode(mode) ? mode : 'workspace')
const available = mode === 'updates' ? '999.0.0' : null
mockWindows('main')
mockIPC((command, args) => {
  if (command === 'desktop_update_check') return { current: '0.2.0', available }
  if (command === 'terminal_start' && typeof args === 'object' && args !== null && 'output' in args) {
    const output = args.output as Channel<{ data: number[]; exited: boolean }>
    setTimeout(() => output.onmessage({ data: [36, 32], exited: mode === 'terminal-exited' }), 200)
    return 'preview-terminal'
  }
  return undefined
}, { shouldMockEvents: true })

export default function DesktopGalleryScreen() {
  const [updatesOpen, setUpdatesOpen] = useState(mode === 'updates')
  if (mode === 'terminal' || mode === 'terminal-exited') return <div className="flex h-screen"><DesktopTerminal active /></div>
  return (
    <>
      <App
        transport={preview.transport}
        startupError={mode === 'wsl' ? 'WSL_MISSING: Windows Subsystem for Linux is required.' : undefined}
        workspaceProps={{ ...preview.workspaceProps, initialSettingsSection: settings.get(mode), enableWelcome: false }}
      />
      {updatesOpen && <UpdatesDialog onClose={() => setUpdatesOpen(false)} />}
    </>
  )
}
