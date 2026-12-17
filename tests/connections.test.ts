import { afterEach, expect, test } from 'bun:test'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  cancelCloudLogin,
  pollCloudLogin,
  forgetConnection,
  rememberConnection,
  remoteTransport,
  savedConnections,
  startCloudLogin,
} from '../src/runtime/remote'

const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const realFetch = globalThis.fetch
function restore(key: string, value: PropertyDescriptor | undefined) {
  if (value) Object.defineProperty(globalThis, key, value)
  else Reflect.deleteProperty(globalThis, key)
}
afterEach(() => {
  if (typeof window !== 'undefined') clearMocks()
  restore('window', before)
  restore('localStorage', storage)
  globalThis.fetch = realFetch
})

test('connections are the list the terminal shares, and only their metadata', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto } })
  mockIPC(cmd => {
    if (cmd === 'runtime_config') return { origin: 'http://127.0.0.1:4100', token: 'local-token', workspace: '/w' }
    throw new Error('unexpected command: ' + cmd)
  })
  // What an earlier version kept in the app alone.
  let old: string | null = JSON.stringify([
    { name: 'Office', address: 'me@office', workspace: '/srv' },
    { name: 'Shared', address: 'me@elsewhere', workspace: '' },
  ])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => old,
    removeItem: () => { old = null },
  } })
  const list = new Map([['Shared', { name: 'Shared', address: 'me@shared', workspace: '' }]])
  const calls: string[] = []
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    calls.push(`${method} ${input}`)
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer local-token')
    if (method === 'POST') {
      const body = JSON.parse(String(init.body))
      expect(Object.keys(body).sort()).toEqual(['address', 'name', 'workspace'])
      list.set(body.name, body)
      return new Response(JSON.stringify(body), { status: 201 })
    }
    if (method === 'DELETE') {
      const name = decodeURIComponent(input.split('/').pop() ?? '')
      return new Response(null, { status: list.delete(name) ? 204 : 404 })
    }
    return new Response(JSON.stringify({ connections: [...list.values()] }), { status: 200 })
  }) as typeof fetch

  // The terminal's entry keeps its name; the other old one joins, once.
  expect(await savedConnections()).toEqual([
    { name: 'Office', address: 'me@office', workspace: '/srv' },
    { name: 'Shared', address: 'me@shared', workspace: '' },
  ])
  expect(old).toBeNull()
  expect(calls.filter(call => call.startsWith('POST'))).toEqual(['POST http://127.0.0.1:4100/connections'])
  expect((await savedConnections()).map(entry => entry.name)).toEqual(['Office', 'Shared'])

  const runtime = { name: 'Lab', address: 'me@lab', workspace: '', id: 'temporary', token: 'private' }
  await rememberConnection(runtime, 'Office')
  expect(list.has('Office')).toBe(false)
  expect(list.get('Lab')).toEqual({ name: 'Lab', address: 'me@lab', workspace: '' })
  await forgetConnection('Lab')
  expect(list.has('Lab')).toBe(false)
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
