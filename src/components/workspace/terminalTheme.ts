import type { ITheme } from '@xterm/xterm'

/** Opaque xterm canvases need an explicit palette for each application theme. */
export function terminalTheme(theme: 'light' | 'dark'): ITheme {
  const page = getComputedStyle(document.documentElement)
  const surface = page.getPropertyValue('--color-surface-sidebar').trim()
  if (theme === 'dark') return { background: surface || '#111111', foreground: '#eeeeee', cursor: '#eeeeee', selectionBackground: '#ffffff40' }
  return {
    background: surface || '#ececec', foreground: '#252525', cursor: '#252525', cursorAccent: surface || '#ececec',
    selectionBackground: '#00000025',
    black: '#252525', red: '#b91c1c', green: '#15803d', yellow: '#854d0e',
    blue: '#1d4ed8', magenta: '#a21caf', cyan: '#0e7490', white: '#5e6368',
    brightBlack: '#747a80', brightRed: '#dc2626', brightGreen: '#166534', brightYellow: '#a16207',
    brightBlue: '#2563eb', brightMagenta: '#c026d3', brightCyan: '#0891b2', brightWhite: '#343434',
  }
}
