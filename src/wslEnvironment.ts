/** Where sessions run on Windows: where each one's folder is, all on Windows itself, or all in one WSL distribution (one of the user's, or the one earlier versions installed). */
export type WslEnvironment = { mode: 'folder' } | { mode: 'windows' } | { mode: 'managed' } | { mode: 'existing'; distro: string; user: string | null }
export interface WslEnvironmentStatus {
  selection: WslEnvironment
  distributions: string[]
  /** The one an earlier version installed is still there. */
  managed: boolean
  warning: string | null
}
/** The choice as Settings offers it. */
export type LaunchMode = 'folder' | 'windows' | 'wsl'
/** The distribution earlier versions of Nubols installed, in the list of distributions. */
export const MANAGED = ':managed'

export const launchMode = (environment: WslEnvironment): LaunchMode =>
  environment.mode === 'managed' || environment.mode === 'existing' ? 'wsl' : environment.mode

export function sameWslEnvironment(a: WslEnvironment | null, b: WslEnvironment) {
  if (a?.mode !== 'existing' || b.mode !== 'existing') return a?.mode === b.mode
  return a.distro === b.distro && (a.user ?? '') === (b.user ?? '')
}
export function environmentChoice(mode: LaunchMode, distro: string, user: string): WslEnvironment {
  if (mode !== 'wsl') return { mode }
  return distro === MANAGED ? { mode: 'managed' } : { mode: 'existing', distro, user: user.trim() || null }
}
/** The distribution offered first: the one in use, else the user's own, else the one Nubols installed; empty without any. */
export function firstDistro({ selection, distributions, managed }: WslEnvironmentStatus): string {
  if (selection.mode === 'existing') return selection.distro
  if (selection.mode === 'managed' && managed) return MANAGED
  const own = ownDistributions(distributions)
  return own.find(name => name === 'Ubuntu') ?? own[0] ?? (managed ? MANAGED : '')
}
/** Without the one Nubols installed, and Docker's, which cannot run it. */
export const ownDistributions = (names: string[]) => names.filter(name => name !== 'Nubols' && !name.startsWith('docker-desktop'))
