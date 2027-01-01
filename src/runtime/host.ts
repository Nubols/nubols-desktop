import { invoke } from '@tauri-apps/api/core'
import { createElement } from 'react'
import { configureRuntimeHostServices, type ClaudeSetupProps } from '@nebula/runtime-ui'
import type { RuntimeTransport } from '@nebula/runtime-ui/transport'
import { openUrl } from '@tauri-apps/plugin-opener'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import { readClipboardImage } from './clipboard'
import { defaultFolder } from './desktopRuntime'
import { savedZoom, setZoom } from '../zoom'
import { launchMode } from '../wslEnvironment'
import { lastWslEnvironment } from './wslEnvironmentStatus'
import { DesktopAntigravitySetup, DesktopClaudeSetup } from '../components/workspace/DesktopClaudeSetup'

// The packaged UI of 0.3.3 does not know these yet; the next one does.
interface NewServices {
  zoom: { get: () => number; set: (factor: number) => Promise<void> }
  readClipboardText: () => Promise<string>
  revealFile?: (path: string) => Promise<void>
  fileManagerName: string
  saveFile: (name: string, content: Blob) => Promise<void>
  replaceContextMenu: boolean
  readonly defaultFolder?: string
  readonly claudeEnvironmentLabel: string
}

function newServices(remote: string | null): NewServices {
  const agent = navigator.userAgent
  return {
    zoom: { get: savedZoom, set: setZoom },
    // Empty rather than an error when something else, like an image, was copied.
    readClipboardText: () => readText().catch(() => ''),
    revealFile: remote ? undefined : path => invoke('reveal_file', { path }),
    fileManagerName: agent.includes('Windows') ? 'File Explorer' : agent.includes('Mac') ? 'Finder' : 'file manager',
    saveFile: async (name, content) => {
      const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(name)))
      await invoke('save_file', new Uint8Array(await content.arrayBuffer()), { headers: { name: encoded } })
    },
    replaceContextMenu: true,
    get defaultFolder() { return defaultFolder() },
    // Read when shown: on Windows it is known only once its setting was read.
    get claudeEnvironmentLabel() { return environmentLabel(remote) },
  }
}

let activeHostTransport: RuntimeTransport | null = null

export function setHostTransport(transport: RuntimeTransport | null) {
  activeHostTransport = transport
}

export function getHostTransport(): RuntimeTransport | null {
  return activeHostTransport
}

/** Where this app keeps its choices for a machine: `remote` as in configureHost. */
export function machinePreferences(remote: string | null): Pick<Storage, 'getItem' | 'setItem'> {
  return remote ? {
    getItem: key => localStorage.getItem(remote + ':' + key),
    setItem: (key, value) => localStorage.setItem(remote + ':' + key, value),
  } : localStorage
}

const environmentLabel = (remote: string | null) => {
  if (remote) return 'this remote environment'
  if (!navigator.userAgent.includes('Windows')) return 'this computer'
  const status = lastWslEnvironment()
  return status ? launchMode(status.selection) === 'wsl' ? 'WSL' : 'Windows' : 'the environment where Nubols runs'
}

/** Provider sign-ins on a machine that is not the one in use. */
export function machineProviderServices(remote: string | null, transport: RuntimeTransport) {
  return {
    claudeSetup: (props: ClaudeSetupProps) => createElement(DesktopClaudeSetup, { ...props, transport }),
    antigravitySetup: (props: ClaudeSetupProps) => createElement(DesktopAntigravitySetup, { ...props, transport }),
    get claudeEnvironmentLabel() { return environmentLabel(remote) },
  }
}

export function configureHost(remote: string | null) {
  const added = newServices(remote)
  configureRuntimeHostServices(Object.assign(added, {
    interceptExternalLinks: true,
    claudeSetup: DesktopClaudeSetup,
    antigravitySetup: DesktopAntigravitySetup,
    readClipboardImage,
    openExternalUrl: openUrl,
    chooseDirectory: remote ? undefined : () => invoke<string | null>('pick_project_directory'),
    chooseAttachments: remote ? undefined : async () => {
      const picked = await invoke<{ path: string; name: string; bytes: number[] }[]>('pick_attachment_files')
      const imageTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml' }
      return picked.map(entry => ({ path: entry.path, file: new File([new Uint8Array(entry.bytes)], entry.name, { type: imageTypes[entry.name.split('.').at(-1)?.toLowerCase() ?? ''] ?? '' }) }))
    },
    preferences: machinePreferences(remote),
  }))
}
