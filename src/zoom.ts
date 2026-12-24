import { getCurrentWebview } from '@tauri-apps/api/webview'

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

export async function setZoom(factor: number): Promise<void> {
  try { localStorage.setItem(ZOOM_STORAGE_KEY, String(factor)) } catch { /* storage denied: until the app closes */ }
  await getCurrentWebview().setZoom(factor)
}

/** The web view starts at 100% every time. */
export async function restoreZoom(): Promise<void> {
  const factor = savedZoom()
  if (factor !== 1) await getCurrentWebview().setZoom(factor).catch(error => console.error('[nubols] zoom failed', error))
}
