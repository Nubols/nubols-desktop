import { useSyncExternalStore } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { cancelCloudLogin, pollCloudLogin, startCloudLogin, type CloudChallenge, type Remote } from './remote'

/**
 * The Nubols Cloud sign-in in progress, kept for the whole app rather than by
 * the Settings page: closing Settings neither loses the code nor stops waiting
 * for its approval. An approval while Settings is closed still connects.
 */
export interface CloudLoginState {
  challenge: CloudChallenge | null
  /** When the code stops working, in ms since the epoch. */
  expiresAt: number
  starting: boolean
  /** Seconds until the browser opens by itself; 0 when it will not. */
  opensIn: number
  error: string
}

let state: CloudLoginState = { challenge: null, expiresAt: 0, starting: false, opensIn: 0, error: '' }
const listeners = new Set<() => void>()
let connected: ((remote: Remote) => void) | null = null
// Each sign-in polls under its own number; a newer one stops the older loop.
let generation = 0

function set(next: Partial<CloudLoginState>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

export function useCloudLogin(): CloudLoginState {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => state,
  )
}

/** Where an approved sign-in goes: the app switches to the new runtime. */
export function onCloudLoginConnected(handler: ((remote: Remote) => void) | null) {
  connected = handler
}

export function cancelPendingCloudLogin() {
  generation++
  if (state.challenge) void cancelCloudLogin(state.challenge.loginId).catch(() => {})
  set({ challenge: null, expiresAt: 0, starting: false, opensIn: 0 })
}

/** Opens the page the code is entered on, now. */
export function openCloudLogin() {
  set({ opensIn: 0 })
  if (state.challenge) void openUrl(state.challenge.verificationUrl).catch(() => { /* the page shows the address */ })
}

const SHOW_CODE_SECONDS = 3

/** Starts a sign-in and opens the browser once the code has been on screen for a moment. */
export async function beginCloudLoginInBrowser(): Promise<void> {
  const challenge = await beginCloudLogin()
  if (!challenge) return
  for (let left = SHOW_CODE_SECONDS; left > 0; left--) {
    set({ opensIn: left })
    await new Promise(resolve => setTimeout(resolve, 1000))
    // Cancelled, replaced by a new code, or already opened by hand.
    if (state.challenge !== challenge || state.opensIn !== left) return
  }
  openCloudLogin()
}

/** Cloud ended the sign-in the app had; the Machines page says so. */
export function cloudLoginEnded() {
  if (!state.challenge && !state.starting) set({ error: 'Nubols Cloud logged this machine out. Log in again to use it, and to find this machine from your other devices.' })
}

/** Starts a sign-in, replacing any code already shown. */
export async function beginCloudLogin(): Promise<CloudChallenge | null> {
  cancelPendingCloudLogin()
  const mine = generation
  set({ starting: true, error: '' })
  try {
    const challenge = await startCloudLogin()
    if (mine !== generation) {
      void cancelCloudLogin(challenge.loginId).catch(() => {})
      return null
    }
    set({ challenge, expiresAt: Date.now() + challenge.expiresIn * 1000, starting: false })
    void poll(mine, challenge)
    return challenge
  } catch (reason) {
    if (mine === generation) set({ starting: false, error: String(reason) })
    return null
  }
}

async function poll(mine: number, challenge: CloudChallenge) {
  let delayMs = Math.max(2000, challenge.interval * 1000)
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, delayMs))
    if (mine !== generation) return
    try {
      const result = await pollCloudLogin(challenge.loginId)
      if (mine !== generation) return
      if (result.status === 'connected') {
        generation++
        set({ challenge: null, expiresAt: 0, opensIn: 0 })
        connected?.(result.remote)
        return
      }
      if (result.status === 'slow_down') delayMs += 5000
    } catch (reason) {
      if (mine !== generation) return
      generation++
      set({ challenge: null, expiresAt: 0, opensIn: 0, error: String(reason) })
      return
    }
  }
}
