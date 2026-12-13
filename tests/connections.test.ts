import { afterEach, expect, test } from 'bun:test'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  cancelCloudLogin,
  pollCloudLogin,
  remoteTransport,
  saveConnections,
  savedConnections,
  startCloudLogin,
} from '../src/runtime/remote'

const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
function restore(key: string, value: PropertyDescriptor | undefined) {
  if (value) Object.defineProperty(globalThis, key, value)
  else Reflect.deleteProperty(globalThis, key)
}
afterEach(() => {
  if (typeof window !== 'undefined') clearMocks()
  restore('window', before)
  restore('localStorage', storage)
})

test('only connection metadata persists', () => {
  let stored = ''
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (_: string, value: string) => { stored = value },
    getItem: () => stored,
  } })
  const runtime = { name: 'Office', address: 'https://example.org', workspace: '', id: 'temporary', token: 'private' }
  saveConnections([runtime])
  expect(savedConnections()).toEqual([{ name: 'Office', address: 'https://example.org', workspace: '' }])
  expect(stored).not.toContain('private')
  expect(stored).not.toContain('temporary')
})

test('native transport streams frames, uploads bytes and cancels pending requests', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto } })
  const cancelled: string[] = []
  mockIPC((cmd, args) => {
    const { input, channel, request } = args as {
      input: { id: string; path: string; body: string }
      channel: { onmessage: (frame: unknown) => void }
      request: string
    }
    if (cmd === 'cancel_remote') { cancelled.push(request); return }
    expect(input.id).toBe('one')
    if (input.path === '/waiting') return
    channel.onmessage({ type: 'start', status: 200, headers: {} })
    if (input.path === '/events') {
      channel.onmessage({ type: 'data', bytes: btoa('data: {"event":') })
      channel.onmessage({ type: 'data', bytes: btoa('"ready"}\n\ndata: [DONE]\n\n') })
    } else {
      expect(input.path).toBe('/files?q=1')
      expect(input.body).toBe('AP8=')
      channel.onmessage({ type: 'data', bytes: 'AP8=' })
    }
    channel.onmessage({ type: 'end' })
  })
  const transport = remoteTransport('one')
  const response = await transport.request('/files?q=1', { method: 'POST', body: new Uint8Array([0, 255]) })
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 255]))
  const events: unknown[] = []
  await new Promise<void>((resolve, reject) => {
    transport.stream('/events', { onEvent: value => events.push(value), onDone: resolve, onError: reject })
  })
  expect(events).toEqual([{ event: 'ready' }])
  const ctrl = new AbortController()
  const pending = transport.request('/waiting', { signal: ctrl.signal })
  ctrl.abort()
  await expect(pending).rejects.toThrow('Aborted')
  expect(cancelled).toHaveLength(1)
})

test('cloud device login polls and connects without persisting tokens', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto } })
  let polls = 0
  const cancelled: string[] = []
  mockIPC((cmd, args) => {
    if (cmd === 'start_cloud_login') {
      return {
        loginId: 'login-1',
        userCode: 'ABCD-EFGH',
        verificationUrl: 'https://nubols.com/app#connect',
        expiresIn: 300,
        interval: 3,
      }
    }
    if (cmd === 'poll_cloud_login') {
      expect((args as { loginId: string }).loginId).toBe('login-1')
      polls += 1
      if (polls === 1) return { status: 'pending' }
      if (polls === 2) return { status: 'slow_down' }
      return { status: 'connected', id: 'conn-1', workspace: 'ws-example' }
    }
    if (cmd === 'cancel_cloud_login') {
      cancelled.push((args as { loginId: string }).loginId)
      return
    }
    throw new Error('unexpected command: ' + cmd)
  })
  const challenge = await startCloudLogin()
  expect(challenge).toEqual({
    loginId: 'login-1',
    userCode: 'ABCD-EFGH',
    verificationUrl: 'https://nubols.com/app#connect',
    expiresIn: 300,
    interval: 3,
  })
  expect(await pollCloudLogin(challenge.loginId)).toEqual({ status: 'pending' })
  expect(await pollCloudLogin(challenge.loginId)).toEqual({ status: 'slow_down' })
  expect(await pollCloudLogin(challenge.loginId)).toEqual({
    status: 'connected',
    remote: { name: 'Nubols Cloud', address: 'Nubols Cloud', workspace: 'ws-example', id: 'conn-1' },
  })
  await cancelCloudLogin(challenge.loginId)
  expect(cancelled).toEqual(['login-1'])
})
