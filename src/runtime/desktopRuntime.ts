import { invoke, isTauri } from '@tauri-apps/api/core'
import { createLocalRuntimeTransport, type RuntimeTransport } from '@nebula/runtime-ui/transport'

interface DesktopRuntimeConfig {
  origin: string
  token: string
  workspace: string
}

let folder: string | undefined
/** The Nubols folder in the home folder, once the runtime runs. */
export const defaultFolder = () => folder

let devtoolsShortcutConfigured = false

function installDevtoolsShortcut() {
  if (devtoolsShortcutConfigured) return
  devtoolsShortcutConfigured = true
  window.addEventListener('keydown', event => {
    const toggle = event.key === 'F12' ||
      (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'i')
    if (!toggle) return
    event.preventDefault()
    void invoke('toggle_devtools')
  })
}

export async function configureDesktopRuntime(): Promise<RuntimeTransport | null> {
  const hasTauriInternals = '__TAURI_INTERNALS__' in globalThis
  if (!isTauri() && !hasTauriInternals) return null
  installDevtoolsShortcut()

  try {
    const config = await invoke<DesktopRuntimeConfig>('runtime_config')
    folder = config.workspace
    return createLocalRuntimeTransport({ origin: config.origin, token: config.token })
  } catch (error) {
    console.error('[nubols] desktop runtime failed to start', error)
    throw error
  }
}
