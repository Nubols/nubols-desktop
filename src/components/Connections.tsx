import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Cloud, Copy, ExternalLink, Laptop, Plus, RefreshCw, Server, Smartphone, Trash2, Unplug } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Button, Field, FormMessage, Input } from '@nebula/runtime-ui'
import {
  connect,
  forgetConnection,
  rememberConnection,
  savedConnections,
  type Connection,
  type Remote,
} from '../runtime/remote'
import { beginCloudLogin, cancelPendingCloudLogin, useCloudLogin } from '../runtime/cloudLogin'

const empty = { name: '', address: '', workspace: '' }

export function Connections({ current, connected, disconnect, onSwitch, phone }: {
  /** The phone controls, or null where a phone cannot connect. */
  phone: ReactNode
  connected: Remote[]
  disconnect: (item: Remote) => Promise<void>
  current: Remote | null; onSwitch: (value: Remote | null) => void
}) {
  // The sign-in outlives this page; reopening Settings shows its code again.
  const cloud = useCloudLogin()
  const challenge = cloud.challenge
  // The list the terminal shares; read again whenever Settings opens.
  const [entries, setEntries] = useState<Connection[]>([])
  const [listError, setListError] = useState('')
  useEffect(() => {
    let current = true
    savedConnections().then(
      list => { if (current) { setEntries(list); setListError('') } },
      reason => { if (current) setListError(String(reason)) },
    )
    return () => { current = false }
  }, [])
  const [mode, setMode] = useState<'local' | 'form' | 'cloud' | 'phone'>(() => challenge ? 'cloud' : 'local')
  const [entry, setEntry] = useState<Connection>(empty)
  const [editing, setEditing] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const remaining = useSecondsUntil(challenge ? cloud.expiresAt : 0, challenge?.expiresIn ?? 0)
  const https = entry.address.startsWith('https://')
  const cloudLive = connected.find(item => item.address === 'Nubols Cloud')
  const editingLive = editing ? connected.find(item => item.name === editing) : undefined

  // Moving between runtimes here leaves a Cloud sign-in waiting; only Cancel ends it.
  function choose(value: Connection) {
    setMode('form')
    setEntry(value)
    setEditing(value.name)
    setToken('')
    setError('')
  }

  function chooseCloud() {
    setMode('cloud')
    setEditing('')
    setToken('')
    setError('')
  }

  function chooseLocal() {
    setMode('local')
    setEditing('')
    setError('')
  }

  function choosePhone() {
    setMode('phone')
    setEditing('')
    setError('')
  }

  async function reload() {
    try { setEntries(await savedConnections()); setListError('') } catch (reason) { setListError(String(reason)) }
  }

  async function signInWithCloud() {
    setCopied(false)
    const next = await beginCloudLogin()
    if (next) void openUrl(next.verificationUrl).catch(() => {})
  }

  async function newCode() {
    setCopied(false)
    await beginCloudLogin()
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard unavailable */ }
  }

  async function submit() {
    const name = entry.name.trim()
    const address = entry.address.trim()
    if (!name || !address) { setError('Enter a connection name and server.'); return }
    if (['local', 'nubols cloud'].includes(name.toLowerCase()) || connected.some(item => item.name === name) ||
        entries.some(item => item.name === name && item.name !== editing)) {
      setError('That name is already in use.')
      return
    }
    const next = { name, address, workspace: https ? '' : entry.workspace }
    setBusy(true)
    setError('')
    try {
      const active = await connect(next, token)
      // Changed or renamed: the earlier entry is replaced.
      const earlier = entries.find(item => item.name === editing)
      const changed = !earlier || earlier.name !== next.name || earlier.address !== next.address || earlier.workspace !== next.workspace
      if (changed) {
        try { await rememberConnection(next, earlier ? earlier.name : '') } catch (reason) { console.warn('Could not save this connection:', reason) }
        await reload()
      }
      onSwitch(active)
    } catch (reason) { setError(String(reason)) } finally { setBusy(false); setToken('') }
  }
  const muted = 'text-[12px] leading-5 text-[var(--color-text-muted)]'
  const row = (selected: boolean) => 'w-full justify-start gap-2 [&_svg]:size-[15px]' + (selected ? ' bg-[var(--color-surface-selected)] text-[var(--color-text-primary)]' : '')
  const currentTag = <span className="ml-auto text-[11px] text-[var(--color-text-muted)]">Current</span>
  return <section aria-labelledby="connections-title" className="mx-auto w-full max-w-3xl space-y-4 text-[13px] text-[var(--color-text-primary)]">
    <div>
      <h2 id="connections-title" className="text-[15px] font-semibold">Connections</h2>
      <p className={'mt-1 ' + muted}>Runtimes this app can use. Each session runs on the runtime it was started on.</p>
    </div>
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-[36%_1fr] gap-3 disabled:opacity-60">
      <nav aria-label="Runtimes" className="max-h-80 space-y-1 overflow-y-auto">
        <Button variant="ghost" aria-pressed={mode === 'local'} className={row(mode === 'local')} onClick={chooseLocal}>
          <Laptop size={15} /><span className="truncate">Local</span>{!current && currentTag}
        </Button>
        {phone && <Button variant="ghost" aria-pressed={mode === 'phone'} className={row(mode === 'phone')} onClick={choosePhone}>
          <Smartphone size={15} /><span className="truncate">Phone</span>
        </Button>}
        <Button variant="ghost" aria-pressed={mode === 'cloud'} className={row(mode === 'cloud')} onClick={chooseCloud}>
          <Cloud size={15} /><span className="truncate">Nubols Cloud</span>{current?.address === 'Nubols Cloud' && currentTag}
        </Button>
        {entries.map(item => <Button key={item.name} variant="ghost" aria-pressed={mode === 'form' && editing === item.name} className={row(mode === 'form' && editing === item.name)} onClick={() => choose(item)}>
          <Server size={15} /><span className="truncate">{item.name}</span>{current?.name === item.name && current.address === item.address && currentTag}
        </Button>)}
        <Button variant="ghost" aria-pressed={mode === 'form' && !editing} className={row(mode === 'form' && !editing)} onClick={() => choose(empty)}>
          <Plus size={15} />New connection
        </Button>
        {listError && <FormMessage tone="danger" role="alert" className="break-words px-2">{listError}</FormMessage>}
      </nav>
      <div className="min-w-0 space-y-4 border-l border-[var(--color-border-subtle)] pl-5">
        {/* Its first row brings its own space above; the other panels start at the top. */}
        {mode === 'phone' && phone ? <div className="-mt-3.5">{phone}</div> : mode === 'local' || mode === 'phone' ? <>
          <p className={muted}>Runs on this computer, shared with the terminal: <code>nubols</code> shows the same sessions and connections. Sessions, files and provider sign-ins stay here.</p>
          {current && <div className="flex justify-end">
            <Button variant="primary" onClick={() => onSwitch(null)}>Use Local<ArrowRight size={14} /></Button>
          </div>}
        </> : mode === 'cloud' ? (cloudLive ? <>
          <p className={muted}>Connected to Nubols Cloud{cloudLive.workspace ? ` · ${cloudLive.workspace}` : ''}.</p>
          {connectedActions(cloudLive)}
        </> : challenge ? <>
          <p className={muted}>Open Nubols Cloud in your browser, sign in, and enter this code to approve your workspace. Check the account and organization before approving.</p>
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--color-surface-recessed)] px-3 py-2.5">
            <span className="font-mono text-lg tracking-widest select-all">{challenge.userCode}</span>
            <Button variant="ghost" size="small" onClick={() => { void copyCode(challenge.userCode) }}>
              {copied ? <><Check size={13} />Copied</> : <><Copy size={13} />Copy</>}
            </Button>
          </div>
          <FormMessage className="break-all">{challenge.verificationUrl}</FormMessage>
          <FormMessage role="status">{remaining > 0
            ? `Waiting for approval (expires in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')})…`
            : 'This code has expired. Get a new code to sign in.'}</FormMessage>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={cancelPendingCloudLogin}>Cancel</Button>
            <Button variant={remaining > 0 ? 'secondary' : 'primary'} disabled={cloud.starting} onClick={() => { void newCode() }}><RefreshCw size={13} />{cloud.starting ? 'Getting code…' : 'New code'}</Button>
            {remaining > 0 && <Button variant="primary" onClick={() => { void openUrl(challenge.verificationUrl).catch(() => {}) }}>Open in browser<ExternalLink size={13} /></Button>}
          </div>
        </> : <>
          <p className={muted}>Connect to a Nubols Cloud workspace by approving a one-time code in your browser. Access is limited to the workspace you approve and lasts until you disconnect.</p>
          <p className={muted}>Only approve a sign-in you started. This app stays signed in until you disconnect.</p>
          {cloud.error && <FormMessage tone="danger" role="alert" className="break-words">{cloud.error}</FormMessage>}
          <div className="flex justify-end">
            <Button variant="primary" disabled={cloud.starting} onClick={() => { void signInWithCloud() }}>{cloud.starting ? 'Starting…' : 'Sign in with Nubols Cloud'}<ArrowRight size={14} /></Button>
          </div>
        </>) : editingLive ? <>
          <p className={muted}>Connected to {editingLive.address}{editingLive.workspace ? ` · ${editingLive.workspace}` : ''}.</p>
          {connectedActions(editingLive)}
        </> : <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit() }}>
          <Field label="Name" required>
            <Input required value={entry.name} placeholder="Work" onChange={event => setEntry({ ...entry, name: event.target.value })} />
          </Field>
          <Field label="Server" required>
            <Input required autoCapitalize="none" spellCheck={false} value={entry.address} placeholder="user@server or https://host" onChange={event => { setToken(''); setEntry({ ...entry, address: event.target.value }) }} />
          </Field>
          {https
            ? <Field label="Runtime token" required description="Asked each time you connect.">
                <Input type="password" autoComplete="off" required value={token} onChange={event => setToken(event.target.value)} />
              </Field>
            : <Field label="Remote folder" description="SSH uses your trusted hosts and keys.">
                <Input value={entry.workspace} placeholder="SSH login directory" onChange={event => setEntry({ ...entry, workspace: event.target.value })} />
              </Field>}
          {error && <FormMessage tone="danger" role="alert" className="break-words">{error}</FormMessage>}
          <div className="flex items-center gap-2">
            {editing && <Button variant="ghost" onClick={() => { void forgetConnection(editing).then(reload, reason => setError(String(reason))); choose(empty) }}><Trash2 size={14} />Forget</Button>}
            <Button type="submit" variant="primary" className="ml-auto">{busy ? 'Connecting…' : 'Save and connect'}<ArrowRight size={14} /></Button>
          </div>
        </form>}
      </div>
    </fieldset>
  </section>

  function connectedActions(item: Remote) {
    return <>
      {error && <FormMessage tone="danger" role="alert" className="break-words">{error}</FormMessage>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => {
          setBusy(true)
          setError('')
          void disconnect(item).catch(reason => setError(String(reason))).finally(() => setBusy(false))
        }}><Unplug size={13} />Disconnect</Button>
        {item.id === current?.id
          ? null
          : <Button variant="primary" onClick={() => onSwitch(item)}>Use {item.name}<ArrowRight size={14} /></Button>}
      </div>
    </>
  }
}

/**
 * Whole seconds left until `at` (ms since the epoch), ticking once a second,
 * never more than `limit` (the clock may be a tick old when `at` is set).
 */
function useSecondsUntil(at: number, limit: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!at) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [at])
  return at ? Math.min(limit, Math.max(0, Math.ceil((at - now) / 1000))) : 0
}
