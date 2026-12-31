/** Where Nubols runs on Windows: natively, in its own WSL distribution, or in one of the user's. */
export type WslEnvironment = { mode: 'windows' } | { mode: 'managed' } | { mode: 'existing'; distro: string; user: string | null }
export type WslMode = WslEnvironment['mode']
export interface WslEnvironmentStatus {
  selection: WslEnvironment
  distributions: string[]
  warning: string | null
}
export function sameWslEnvironment(a: WslEnvironment | null, b: WslEnvironment) {
  if (a?.mode !== 'existing' || b.mode !== 'existing') return a?.mode === b.mode
  return a.distro === b.distro && (a.user ?? '') === (b.user ?? '')
}
export function environmentChoice(mode: WslMode, distro: string, user: string): WslEnvironment {
  return mode === 'existing' ? { mode, distro, user: user.trim() || null } : { mode }
}
