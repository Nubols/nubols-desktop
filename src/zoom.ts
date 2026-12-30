import { LogicalSize } from '@tauri-apps/api/dpi'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'

const ZOOM_STORAGE_KEY = 'nubols-zoom'

/** The chosen zoom, 1 being 100%. A damaged value must not leave a window nobody can read. */
export function savedZoom(storage: Pick<Storage, 'getItem'> = localStorage): number {
  try {
    const factor = Number(storage.getItem(ZOOM_STORAGE_KEY))
    return factor >= 0.5 && factor <= 3 ? factor : 1
  } catch {
    return 1
  }
}

/** The smallest window, as in tauri.conf.json: just above the 640px where the interface turns into the phone's. */
const LEAST = { width: 656, height: 640 }

/** Zoomed in, the page is narrower than its window: the window's smallest size grows with it. */
export const leastWindow = (factor: number) => ({ width: Math.ceil(LEAST.width * factor), height: LEAST.height })

async function applyZoom(factor: number): Promise<void> {
  const { width, height } = leastWindow(factor)
  await getCurrentWindow().setMinSize(new LogicalSize(width, height)).catch(error => console.error('[nubols] smallest window size failed', error))
  await getCurrentWebview().setZoom(factor)
}

export async function setZoom(factor: number): Promise<void> {
  try { localStorage.setItem(ZOOM_STORAGE_KEY, String(factor)) } catch { /* storage denied: until the app closes */ }
  await applyZoom(factor)
}

/** The web view starts at 100% every time. */
export async function restoreZoom(): Promise<void> {
  const factor = savedZoom()
  if (factor !== 1) await applyZoom(factor).catch(error => console.error('[nubols] zoom failed', error))
}
