import { Channel, invoke } from '@tauri-apps/api/core'
import { createHttpRuntimeTransport, type RuntimeTransport } from '@nebula/runtime-ui/transport'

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

// Where the app kept its connections before it shared the terminal's list.
const oldStorageKey = 'nubols.desktop.connections.v1'

/**
 * The saved connections, shared with the terminal: the local runtime keeps the
 * list (`nubols connections` shows the same one). Throws when it is unreachable.
 */
export async function savedConnections(): Promise<Connection[]> {
  return listed = await readConnections()
}

let listed: Connection[] = []
/** The list as last read, for a page to start from while it reads it again. */
export const lastConnections = () => listed

async function readConnections(): Promise<Connection[]> {
  const response = await localRequest('/connections')
  if (!response.ok) throw new Error(`The local runtime could not list connections (HTTP ${response.status}).`)
  const data: unknown = await response.json()
  const list = data && typeof data === 'object' && Array.isArray((data as { connections?: unknown }).connections)
    ? (data as { connections: unknown[] }).connections : []
  const entries = list.filter((entry): entry is Connection => Boolean(entry) && typeof entry === 'object'
    && typeof (entry as Connection).name === 'string' && typeof (entry as Connection).address === 'string'
    && typeof (entry as Connection).workspace === 'string')
  return [...entries, ...await shareOldConnections(entries)].sort((a, b) => a.name.localeCompare(b.name))
}

/** Saves a connection, replacing `replacing` (its earlier name) if given. */
export async function rememberConnection(entry: Connection, replacing = '') {
  if (replacing) await forgetConnection(replacing)
  const response = await localRequest('/connections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: entry.name, address: entry.address, workspace: entry.workspace }),
  })
  if (!response.ok) throw new Error(await errorText(response, 'Could not save this connection.'))
}

export async function forgetConnection(name: string) {
  const response = await localRequest(`/connections/${encodeURIComponent(name)}`, { method: 'DELETE' })
  if (!response.ok && response.status !== 404) throw new Error(await errorText(response, 'Could not forget this connection.'))
}

// Connections an earlier version kept in this app only join the shared list
// once; a name the terminal already uses keeps the terminal's.
async function shareOldConnections(known: Connection[]): Promise<Connection[]> {
  let old: unknown
  try { old = JSON.parse(localStorage.getItem(oldStorageKey) ?? 'null') } catch { old = null }
  if (!Array.isArray(old)) return []
  const added: Connection[] = []
  for (const entry of old) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.address !== 'string' || typeof entry.workspace !== 'string') continue
    if (known.some(item => item.name === entry.name)) continue
    try {
      await rememberConnection({ name: entry.name, address: entry.address, workspace: entry.workspace })
      added.push({ name: entry.name, address: entry.address, workspace: entry.workspace })
    } catch (reason) { console.warn(`Could not share the connection ${entry.name}:`, reason) }
  }
  localStorage.removeItem(oldStorageKey)
  return added
}

let localRuntime: Promise<{ origin: string; token: string }> | null = null

function localRequest(path: string, init: RequestInit = {}): Promise<Response> {
  localRuntime ??= invoke<{ origin: string; token: string }>('runtime_config')
    .catch(reason => { localRuntime = null; throw reason })
  return localRuntime.then(({ origin, token }) => fetch(`${origin}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  }))
}

async function errorText(response: Response, fallback: string) {
  try {
    const data: unknown = await response.json()
    if (data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string') return (data as { error: string }).error
  } catch { /* not JSON */ }
  return fallback
}

export async function connect(entry: Connection, token: string): Promise<Remote> {
  const { id, workspace } = await invoke<{ id: string; workspace: string }>('connect_remote', {
    address: entry.address, workspace: entry.workspace, token,
  })
  return { ...entry, id, workspace }
}

export const cloudName = 'Nubols Cloud'

/** Reconnects the Cloud sign-in the app kept, or null without one. */
export async function resumeCloud(): Promise<Remote | null> {
  const result = await invoke<{ id: string; workspace: string } | null>('resume_cloud')
  return result && { name: cloudName, address: cloudName, workspace: result.workspace, id: result.id }
}

export interface CloudAccount { name: string; email: string; workspace: string }

// By sign-in: shown at once when Machines opens, while it is asked anew.
const knownAccounts = new Map<string, CloudAccount>()
export const lastCloudAccount = (id: string) => knownAccounts.get(id)

/** Whose Cloud account the sign-in `id` is, or null when Cloud does not say. */
export async function cloudAccount(id: string): Promise<CloudAccount | null> {
  const account = await invoke<CloudAccount | null>('cloud_account').catch(() => null)
  if (account) knownAccounts.set(id, account)
  return account
}

/** Whether Cloud has ended this sign-in, which the app then forgets. Not known without an answer. */
export async function cloudEnded(id: string): Promise<boolean> {
  return await invoke<boolean>('cloud_ended', { id }).catch(() => false)
}

const openKey = 'nubols.desktop.connections.open.v1'

/** Names of the saved SSH connections open at quit; the app reopens them. */
export function openConnections(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(openKey) ?? '[]')
    return Array.isArray(saved) ? saved.filter(name => typeof name === 'string') : []
  } catch { return [] }
}

/** Lists this computer's name and address in the signed-in Cloud account, or takes it off (null). */
export async function shareComputer(host: string | null, name: string): Promise<void> {
  if (!await invoke<boolean>('share_computer', { host, name })) throw new Error('Sign in to Nubols Cloud again.')
}

/** Brings the account up to date after a start or a new Cloud sign-in. */
export async function syncSharedComputer(): Promise<void> {
  type Access = { on: boolean; account?: boolean; host?: string; name?: string }
  let access = await (await localRequest('/phone-access')).json() as Access
  if (access.on && access.account === false) {
    access = await (await localRequest('/phone-access', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account: true }) })).json() as Access
  }
  if (access.on && access.account && access.host) await shareComputer(access.host, access.name ?? '')
}

/** `unreachable`: open at quit but not reachable now; tried again next start. */
export function rememberOpen(remotes: Remote[], unreachable: string[] = []) {
  // Only SSH reconnects without asking: HTTPS asks its token each time and
  // Cloud keeps its own sign-in.
  const names = remotes.filter(item => item.address !== cloudName && !item.address.startsWith('https://')).map(item => item.name)
  try { localStorage.setItem(openKey, JSON.stringify([...new Set([...names, ...unreachable])])) } catch { /* not kept */ }
}

const shownKey = 'nubols.desktop.machines.shown.v1'

/** The machines that come back by themselves at the next start, as they were listed. */
export function rememberShown(remotes: Remote[]) {
  const back = remotes.filter(item => !item.address.startsWith('https://')).map(({ name, address, workspace }) => ({ name, address, workspace }))
  try { localStorage.setItem(shownKey, JSON.stringify(back)) } catch { /* listed once they are back */ }
}

/** Those of the last time, in the order they come back in. */
export function shownMachines(): Connection[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(shownKey) ?? '[]')
    const list = (Array.isArray(kept) ? kept : []).filter((item): item is Connection =>
      Boolean(item) && ['name', 'address', 'workspace'].every(key => typeof (item as Record<string, unknown>)[key] === 'string'))
    return [...list.filter(item => item.address === cloudName), ...list.filter(item => item.address !== cloudName)]
  } catch { return [] }
}

let restoring: Promise<{ remotes: Remote[]; unreachable: string[] }> | null = null

/**
 * Reopens the runtimes open at the last quit: Cloud from its kept sign-in, SSH
 * connections by name. Once per app start, however often it is asked.
 */
export function restoreRuntimes() {
  restoring ??= (async () => {
    const saved = await savedConnections().catch(reason => { console.warn('Saved connections unavailable:', reason); return [] as Connection[] })
    const ssh = openConnections().flatMap(name => saved.filter(entry => entry.name === name && !entry.address.startsWith('https://')))
    const [cloud, ...results] = await Promise.allSettled([resumeCloud(), ...ssh.map(entry => connect(entry, ''))])
    const remotes: Remote[] = []
    if (cloud.status === 'fulfilled' && cloud.value) remotes.push(cloud.value)
    else if (cloud.status === 'rejected') console.warn('Nubols Cloud is not reachable:', cloud.reason)
    const unreachable: string[] = []
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') remotes.push(result.value)
      else unreachable.push(ssh[index].name)
    })
    return { remotes, unreachable }
  })()
  return restoring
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
      remote: { name: cloudName, address: cloudName, workspace: result.workspace, id: result.id },
    }
  }
  return result
}

export async function cancelCloudLogin(loginId: string): Promise<void> {
  await invoke('cancel_cloud_login', { loginId })
}

type Frame = { type: 'start'; status: number; headers: Record<string, string> }
  | { type: 'data'; bytes: string } | { type: 'end' } | { type: 'failed'; error: string }

function encode(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

let serial = 0

// One channel per request keeps binary uploads, downloads and SSE on the
// existing transport interface. A stale connection id can never select another server.
const transports = new Map<string, RuntimeTransport>()

/** The one transport of a connection: what the interface remembers of a machine goes with it. */
export function remoteTransport(id: string): RuntimeTransport {
  const transport = transports.get(id) ?? createRemoteTransport(id)
  transports.set(id, transport)
  return transport
}

function createRemoteTransport(id: string) {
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
        // Not before the native side knows the request, or it misses the cancel.
        void started.then(() => invoke('cancel_remote', { id, request })).catch(() => {})
      }
      channel.onmessage = frame => {
        if (done) return
        if (frame.type === 'start') {
          const stream = [204, 205, 304].includes(frame.status) || req.method === 'HEAD' ? null :
            new ReadableStream<Uint8Array>({ start(c) { controller = c }, cancel: abort })
          resolve(new Response(stream, { status: frame.status, headers: frame.headers }))
        } else if (frame.type === 'data') {
          controller?.enqueue(Uint8Array.from(atob(frame.bytes), c => c.charCodeAt(0)))
        } else finish(frame.type === 'failed' ? new Error(frame.error) : undefined)
      }
      const started = invoke('remote_request', {
        input: { id, request, method: req.method, path: req.url.slice(base.length), headers: Object.fromEntries(req.headers), body },
        channel,
      })
      started.catch(finish)
      req.signal.addEventListener('abort', abort, { once: true })
    })
  }
  return createHttpRuntimeTransport(base, { fetch: nativeFetch })
}

/**
 * The sidebar's id for a runtime. A connection's own id is new on every
 * connect; this one stays the same across reconnects and restarts, so the
 * sidebar's kept state (folded runtime, closed folders) finds it again.
 * Connection names are unique and never "Local".
 */
export function runtimeKey(item: Pick<Remote, 'name'>) {
  return `connection:${item.name}`
}
