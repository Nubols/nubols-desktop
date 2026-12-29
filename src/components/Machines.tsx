import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Cloud, Copy, ExternalLink, LogOut, RefreshCw, Server, Trash2, Unplug } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Button, Field, FormMessage, Input, MachinesSettings } from '@nebula/runtime-ui'
import {
  cloudAccount,
  connect,
  forgetConnection,
  rememberConnection,
  runtimeKey,
  savedConnections,
  type CloudAccount,
  type Connection,
  type Remote,
} from '../runtime/remote'
import { beginCloudLogin, cancelPendingCloudLogin, useCloudLogin } from '../runtime/cloudLogin'

const empty = { name: '', address: '', workspace: '' }

export function Machines({ here, iconOf, current, connected, disconnect, onSwitch, add, onOpened }: {
  /** This computer, as the sidebar shows it. */
  here: { label: string; icon: ReactNode }
  iconOf: (item: Remote) => ReactNode
  connected: Remote[]
  disconnect: (item: Remote) => Promise<void>
  current: Remote | null; onSwitch: (value: Remote | null) => void
  /** Opened by the sidebar's +: starts on Add machine, once. */
  add: boolean; onOpened: () => void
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
  const [mode, setMode] = useState<'local' | 'form' | 'cloud'>(() => add ? 'form' : challenge || cloud.error || current?.address === 'Nubols Cloud' ? 'cloud' : current ? 'form' : 'local')
  useEffect(() => { if (add) onOpened() }, [add, onOpened])
  const [entry, setEntry] = useState<Connection>(() => mode === 'form' && !add && current ? { name: current.name, address: current.address, workspace: current.workspace } : empty)
  const [editing, setEditing] = useState(entry.name)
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
    if (!name || !address) { setError('Enter a name and a server.'); return }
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
        try { await rememberConnection(next, earlier ? earlier.name : '') } catch (reason) { console.warn('Could not save this machine:', reason) }
        await reload()
      }
      onSwitch(active)
    } catch (reason) { setError(String(reason)) } finally { setBusy(false); setToken('') }
  }
  const note = (is: boolean) => is ? 'Current' : undefined
  const selected = mode === 'form' ? editing ? `saved:${editing}` : 'add' : mode
  return <MachinesSettings disabled={busy} selected={selected}
    onSelect={id => {
      if (id === 'local') chooseLocal()
      else if (id === 'cloud') chooseCloud()
      else choose(entries.find(item => `saved:${item.name}` === id) ?? empty)
    }}
    machines={[
      { id: 'local', ...here, note: note(!current), runtime: 'local' },
      { id: 'cloud', label: 'Nubols Cloud', icon: cloudLive ? iconOf(cloudLive) : <Cloud />, note: note(current?.address === 'Nubols Cloud'), runtime: cloudLive ? runtimeKey(cloudLive) : null },
      ...entries.map(item => {
        const live = connected.find(other => other.name === item.name)
        return { id: `saved:${item.name}`, label: item.name, icon: live ? iconOf(live) : <Server />, note: note(current?.name === item.name && current.address === item.address), runtime: live ? runtimeKey(live) : null }
      }),
    ]}
    notice={listError && <FormMessage tone="danger" role="alert" className="break-words px-2">{listError}</FormMessage>}>
        {mode === 'local' ? <>
          <p>This computer, shared with the terminal: <code>nubols</code> shows the same sessions and machines. Sessions, files and provider sign-ins stay here.</p>
          {current && <div className="flex justify-end">
            <Button size="small" variant="primary" onClick={() => onSwitch(null)}>Use {here.label}<ArrowRight size={14} /></Button>
          </div>}
        </> : mode === 'cloud' ? (cloudLive ? <>
          <CloudAccountDetails key={cloudLive.id} id={cloudLive.id} />
          {connectedActions(cloudLive)}
        </> : challenge ? <>
          <p>In your browser, log into Nubols Cloud and enter this code. Check the account and the workspace before you allow it.</p>
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--color-surface-recessed)] px-3 py-2.5">
            <span className="font-mono text-lg tracking-widest select-all">{challenge.userCode}</span>
            <Button variant="ghost" size="small" onClick={() => { void copyCode(challenge.userCode) }}>
              {copied ? <><Check size={13} />Copied</> : <><Copy size={13} />Copy</>}
            </Button>
          </div>
          <FormMessage className="break-all">{challenge.verificationUrl}</FormMessage>
          <FormMessage role="status">{remaining > 0
            ? `Waiting for approval (expires in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')})…`
            : 'This code has expired. Get a new one to log in.'}</FormMessage>
          <div className="flex justify-end gap-2">
            <Button size="small" variant="secondary" onClick={cancelPendingCloudLogin}>Cancel</Button>
            <Button size="small" variant={remaining > 0 ? 'secondary' : 'primary'} disabled={cloud.starting} onClick={() => { void newCode() }}><RefreshCw size={13} />{cloud.starting ? 'Getting code…' : 'New code'}</Button>
            {remaining > 0 && <Button size="small" variant="primary" onClick={() => { void openUrl(challenge.verificationUrl).catch(() => {}) }}>Open in browser<ExternalLink size={13} /></Button>}
          </div>
        </> : <>
          <p>Log in to use your cloud workspace from here. Your browser opens, and you approve this app there with a one-time code.</p>
          {cloud.error && <FormMessage tone="danger" role="alert" className="break-words">{cloud.error}</FormMessage>}
          <div className="flex justify-end">
            <Button size="small" variant="primary" disabled={cloud.starting} onClick={() => { void signInWithCloud() }}>{cloud.starting ? 'Starting…' : 'Log into Nubols Cloud'}<ArrowRight size={14} /></Button>
          </div>
        </>) : editingLive ? <>
          <p>Connected to {editingLive.address}{editingLive.workspace ? ` · ${editingLive.workspace}` : ''}.</p>
          {connectedActions(editingLive)}
        </> : <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit() }}>
          {!editing && <p>A computer or server you reach over SSH, or a Nubols server at an HTTPS address.</p>}
          <Field labels="plain" label="Name" required>
            <Input required value={entry.name} placeholder="Work" onChange={event => setEntry({ ...entry, name: event.target.value })} />
          </Field>
          <Field labels="plain" label="Server" required>
            <Input required autoCapitalize="none" spellCheck={false} value={entry.address} placeholder="user@server or https://host" onChange={event => { setToken(''); setEntry({ ...entry, address: event.target.value }) }} />
          </Field>
          {https
            ? <Field labels="plain" label="Access token" required description="Asked each time you connect.">
                <Input type="password" autoComplete="off" required value={token} onChange={event => setToken(event.target.value)} />
              </Field>
            : <Field labels="plain" label="Remote folder" description="SSH uses your trusted hosts and keys.">
                <Input value={entry.workspace} placeholder="SSH login directory" onChange={event => setEntry({ ...entry, workspace: event.target.value })} />
              </Field>}
          {error && <FormMessage tone="danger" role="alert" className="break-words">{error}</FormMessage>}
          <div className="flex items-center gap-2">
            {editing && <Button size="small" variant="ghost" onClick={() => { void forgetConnection(editing).then(reload, reason => setError(String(reason))); choose(empty) }}><Trash2 size={14} />Remove</Button>}
            <Button size="small" type="submit" variant="primary" className="ml-auto">{busy ? 'Connecting…' : 'Save and connect'}<ArrowRight size={14} /></Button>
          </div>
        </form>}
  </MachinesSettings>

  function connectedActions(item: Remote) {
    return <>
      {error && <FormMessage tone="danger" role="alert" className="break-words">{error}</FormMessage>}
      <div className="flex justify-end gap-2">
        <Button size="small" variant="secondary" onClick={() => {
          setBusy(true)
          setError('')
          void disconnect(item).catch(reason => setError(String(reason))).finally(() => setBusy(false))
        }}>{item.address === 'Nubols Cloud' ? <><LogOut size={13} />Log out</> : <><Unplug size={13} />Disconnect</>}</Button>
        {item.id === current?.id
          ? null
          : <Button size="small" variant="primary" onClick={() => onSwitch(item)}>Use {item.name}<ArrowRight size={14} /></Button>}
      </div>
    </>
  }
}

// By sign-in: shown at once when the page opens again, while it is asked anew.
const knownAccounts = new Map<string, CloudAccount>()

/** Whose account, and which of its workspaces, Nubols Cloud is here. */
function CloudAccountDetails({ id }: { id: string }) {
  const [account, setAccount] = useState<CloudAccount | null | undefined>(() => knownAccounts.get(id))
  useEffect(() => {
    let current = true
    void cloudAccount().then(next => {
      if (next) knownAccounts.set(id, next)
      if (current) setAccount(known => next ?? known ?? null)
    })
    return () => { current = false }
  }, [id])
  if (account === null) return <p>You are logged in.</p>
  // As tall while it is asked, so that Log out stays put.
  const blank = '\u00a0'
  return <>
    <div aria-busy={!account || undefined}>
      <p className="truncate text-ui-md text-[var(--color-text-primary)]">{account?.name ?? blank}</p>
      <p className="truncate">{account?.email ?? blank}</p>
    </div>
    <div className="flex items-center justify-between gap-4">
      <span>Workspace</span><span className="min-w-0 truncate text-[var(--color-text-primary)]">{account?.workspace ?? blank}</span>
    </div>
  </>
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
