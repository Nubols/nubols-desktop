import { Channel, invoke } from '@tauri-apps/api/core'
import { createHttpRuntimeTransport } from '@nebula/runtime-ui/transport'

export interface Connection {
  name: string
  address: string
  workspace: string
}
export interface Remote extends Connection { id: string }

export interface CloudChallenge {
  loginId: string
  userCode: string
  verificationUrl: string
  expiresIn: number
  interval: number
}

export type CloudPollResult =
  | { status: 'pending' }
  | { status: 'slow_down' }
  | { status: 'connected'; remote: Remote }

const storageKey = 'nubols.desktop.connections.v1'

export function savedConnections(): Connection[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(saved) ? saved.filter(entry => entry && typeof entry.name === 'string'
      && typeof entry.address === 'string' && typeof entry.workspace === 'string') : []
  } catch { return [] }
}

export function saveConnections(entries: Connection[]) {
  localStorage.setItem(storageKey, JSON.stringify(entries.map(({ name, address, workspace }) => ({ name, address, workspace }))))
}

export async function connect(entry: Connection, token: string): Promise<Remote> {
  const { id, workspace } = await invoke<{ id: string; workspace: string }>('connect_remote', {
    address: entry.address, workspace: entry.workspace, token,
  })
  return { ...entry, id, workspace }
}

export async function startCloudLogin(): Promise<CloudChallenge> {
  return invoke<CloudChallenge>('start_cloud_login')
}

export async function pollCloudLogin(loginId: string): Promise<CloudPollResult> {
  const result = await invoke<
    | { status: 'pending' }
    | { status: 'slow_down' }
    | { status: 'connected'; id: string; workspace: string }
  >('poll_cloud_login', { loginId })
  if (result.status === 'connected') {
    return {
      status: 'connected',
      remote: { name: 'Nubols Cloud', address: 'Nubols Cloud', workspace: result.workspace, id: result.id },
    }
  }
  return result
}

export async function cancelCloudLogin(loginId: string): Promise<void> {
  await invoke('cancel_cloud_login', { loginId })
}

type Frame = { type: 'start'; status: number; headers: Record<string, string> }
  | { type: 'data'; bytes: string } | { type: 'end' }

function encode(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

let serial = 0

// One channel per request keeps binary uploads, downloads and SSE on the
// existing transport interface. A stale connection id can never select another server.
export function remoteTransport(id: string) {
  const base = 'https://runtime.invalid'
  const nativeFetch: typeof window.fetch = async (input, init) => {
    const req = new Request(input, init)
    if (!req.url.startsWith(base + '/')) throw new Error('Invalid runtime path')
    const request = String(++serial)
    const body = req.body ? encode(new Uint8Array(await req.arrayBuffer())) : null
    if (req.signal.aborted) throw new DOMException('Aborted', 'AbortError')
    return new Promise<Response>((resolve, reject) => {
      const channel = new Channel<Frame>()
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined
      let done = false
      const finish = (error?: unknown) => {
        if (done) return
        done = true
        req.signal.removeEventListener('abort', abort)
        if (error) {
          controller?.error(error)
          reject(error)
        } else controller?.close()
      }
      const abort = () => {
        if (done) return
        finish(new DOMException('Aborted', 'AbortError'))
        void invoke('cancel_remote', { id, request }).catch(() => {})
      }
      req.signal.addEventListener('abort', abort, { once: true })
      channel.onmessage = frame => {
        if (done) return
        if (frame.type === 'start') {
          const stream = [204, 205, 304].includes(frame.status) || req.method === 'HEAD' ? null :
            new ReadableStream<Uint8Array>({ start(c) { controller = c }, cancel: abort })
          resolve(new Response(stream, { status: frame.status, headers: frame.headers }))
        } else if (frame.type === 'data') {
          controller?.enqueue(Uint8Array.from(atob(frame.bytes), c => c.charCodeAt(0)))
        } else finish()
      }
      void invoke('remote_request', {
        input: { id, request, method: req.method, path: req.url.slice(base.length), headers: Object.fromEntries(req.headers), body },
        channel,
      }).catch(finish)
    })
  }
  return createHttpRuntimeTransport(base, { fetch: nativeFetch })
}
