import { invoke } from '@tauri-apps/api/core'

/**
 * Tells the native window the theme in use. It is drawn before the interface
 * loads and cannot read the page's settings, so it keeps the last one and
 * opens in that colour next time.
 */
export function followWindowTheme() {
  const page = document.documentElement
  let told: string | undefined
  const tell = () => {
    const theme = page.dataset.theme
    if (!theme || theme === told) return
    told = theme
    void invoke('remember_window_theme', { light: theme === 'light' }).catch(error => console.error('[nubols] window colour failed', error))
  }
  tell()
  new MutationObserver(tell).observe(page, { attributeFilter: ['data-theme'] })
}
