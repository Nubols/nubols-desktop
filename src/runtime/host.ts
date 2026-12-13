import { invoke } from '@tauri-apps/api/core'
import { configureRuntimeHostServices } from '@nebula/runtime-ui'
import { openUrl } from '@tauri-apps/plugin-opener'
import { readClipboardImage } from './clipboard'
import { DesktopClaudeSetup } from '../components/workspace/DesktopClaudeSetup'

export function configureHost(remote: string | null) {
  configureRuntimeHostServices({
    interceptExternalLinks: true,
    claudeSetup: remote ? undefined : DesktopClaudeSetup,
    claudeEnvironmentLabel: navigator.userAgent.includes('Windows') ? 'the selected WSL environment' : 'this computer',
    readClipboardImage,
    openExternalUrl: openUrl,
    chooseDirectory: remote ? undefined : () => invoke<string | null>('pick_project_directory'),
    chooseAttachments: remote ? undefined : async () => {
      const picked = await invoke<{ path: string; name: string; bytes: number[] }[]>('pick_attachment_files')
      const imageTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml' }
      return picked.map(entry => ({ path: entry.path, file: new File([new Uint8Array(entry.bytes)], entry.name, { type: imageTypes[entry.name.split('.').at(-1)?.toLowerCase() ?? ''] ?? '' }) }))
    },
    preferences: remote ? {
      getItem: key => localStorage.getItem(remote + ':' + key),
      setItem: (key, value) => localStorage.setItem(remote + ':' + key, value),
    } : localStorage,
  })
}
