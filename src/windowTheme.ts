import { invoke } from '@tauri-apps/api/core'

/**
 * Tells the native window the theme's page colour. It is drawn before the interface
 * loads and cannot read the page's settings, so it keeps the last one and
 * opens in it next time.
 */
export function followWindowTheme() {
  const page = document.documentElement
  let told: string | undefined
  const tell = () => {
    const color = getComputedStyle(page).getPropertyValue('--color-surface-page').trim()
    if (!color || color === told) return
    told = color
    void invoke('remember_window_theme', { color }).catch(error => console.error('[nubols] window colour failed', error))
  }
  tell()
  new MutationObserver(tell).observe(page, { attributeFilter: ['data-theme', 'data-palette'] })
}
