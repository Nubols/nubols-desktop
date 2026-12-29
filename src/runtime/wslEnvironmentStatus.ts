import { invoke } from '@tauri-apps/api/core'
import type { WslEnvironmentStatus } from '../wslEnvironment'

let last: WslEnvironmentStatus | null = null

/** As last read, for its settings to start from while they ask again. */
export const lastWslEnvironment = () => last
export const forgetWslEnvironment = () => { last = null }

export async function readWslEnvironment(): Promise<WslEnvironmentStatus> {
  return last = await invoke<WslEnvironmentStatus>('wsl_environment_status')
}

/** Asks before Settings opens, so its rows are there from the start. */
export function preloadWslEnvironment(onlyMissing: boolean) {
  if (!onlyMissing || !last) void readWslEnvironment().catch(() => { /* the page says why */ })
}
