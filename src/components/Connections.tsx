import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Cloud, Copy, ExternalLink, Laptop, Plus, Server, Trash2, Unplug, X } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  cancelCloudLogin,
  connect,
  pollCloudLogin,
  savedConnections,
  saveConnections,
  startCloudLogin,
  type CloudChallenge,
  type Connection,
  type Remote,
} from '../runtime/remote'

const empty = { name: '', address: '', workspace: '' }

export function Connections({ current, connected, disconnect, onSwitch, close }: {
  connected: Remote[]
  disconnect: (item: Remote) => Promise<void>
  current: Remote | null; onSwitch: (value: Remote | null) => void; close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cloudLoginId = useRef<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => {
      if (cloudLoginId.current) {
        void cancelCloudLogin(cloudLoginId.current).catch(() => {})
        cloudLoginId.current = null
      }
      element?.close()
    }
  }, [])
  const [entries, setEntries] = useState(savedConnections)
  const [mode, setMode] = useState<'form' | 'cloud'>('form')
  const [entry, setEntry] = useState<Connection>(empty)
  const [editing, setEditing] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState<CloudChallenge | null>(null)
  const [copied, setCopied] = useState(false)
  const https = entry.address.startsWith('https://')

  function stopCloudLogin() {
    if (cloudLoginId.current) {
      void cancelCloudLogin(cloudLoginId.current).catch(() => {})
      cloudLoginId.current = null
    }
    setChallenge(null)
    setCopied(false)
  }

  function closeDialog() {
    stopCloudLogin()
    close()
  }

  function choose(value: Connection) {
    stopCloudLogin()
    const live = connected.find(item => item.name === value.name)
    if (live) { if (live.id === current?.id) close(); else onSwitch(live); return }
    setMode('form')
    setEntry(value)
    setEditing(value.name)
    setToken('')
    setError('')
  }

  function chooseCloud() {
    const live = connected.find(item => item.address === 'Nubols Cloud')
    if (live) { if (live.id === current?.id) close(); else onSwitch(live); return }
    setMode('cloud')
    setEditing('')
    setToken('')
    setError('')
  }

  function persist(next: Connection[]) {
    saveConnections(next)
    setEntries(next)
  }

  useEffect(() => {
    if (!challenge) return
    let cancelled = false
    let delayMs = Math.max(2000, challenge.interval * 1000)
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      if (cancelled) return
      try {
        const result = await pollCloudLogin(challenge.loginId)
        if (cancelled) return
        if (result.status === 'connected') {
          cloudLoginId.current = null
          setChallenge(null)
          onSwitch(result.remote)
          return
        }
        if (result.status === 'slow_down') delayMs += 5000
        timer = setTimeout(() => { void tick() }, delayMs)
      } catch (reason) {
        if (cancelled) return
        cloudLoginId.current = null
        setChallenge(null)
        setError(String(reason))
      }
    }
    timer = setTimeout(() => { void tick() }, delayMs)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [challenge, onSwitch])

  async function beginCloudLogin() {
    stopCloudLogin()
    setBusy(true)
    setError('')
    try {
      const next = await startCloudLogin()
      cloudLoginId.current = next.loginId
      setChallenge(next)
      void openUrl(next.verificationUrl).catch(() => {})
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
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
      try { persist([...entries.filter(item => item.name !== editing), next]) } catch { console.warn('Could not save this connection.') }
      onSwitch(active)
    } catch (reason) { setError(String(reason)) } finally { setBusy(false); setToken('') }
  }
  const input = 'mt-1.5 w-full rounded-lg border border-white/15 bg-black/10 px-3 py-2 text-sm text-inherit'
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) closeDialog() }} aria-label="Runtime connections" className="max-h-[90vh] overflow-y-auto backdrop:bg-black/50 fixed inset-0 z-[160] m-auto w-[min(94vw,620px)] rounded-2xl border border-white/10 bg-[var(--color-surface-overlay)] p-5 text-[var(--color-text-primary)] shadow-2xl">
    <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">Runtime connections</h2>
      <button aria-label="Close" disabled={busy} onClick={closeDialog}><X size={17} /></button></div>
    {connected.map(item => (
      <div key={item.id} className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/15 px-3 py-2 text-xs">
        <button type="button" disabled={busy || item.id === current?.id} onClick={() => { stopCloudLogin(); onSwitch(item) }} className="truncate text-left opacity-85">
          <strong className="font-medium text-inherit">{item.name}</strong>{item.id === current?.id ? ' · Current' : ''}{item.workspace ? ` · ${item.workspace}` : ''}
        </button>
        <button type="button" disabled={busy} className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1 hover:bg-white/10" aria-label={`Disconnect ${item.name}`} onClick={() => {
          stopCloudLogin()
          setBusy(true)
          void disconnect(item).catch(reason => setError(String(reason))).finally(() => setBusy(false))
        }}>
          <Unplug size={13} />Disconnect
        </button>
      </div>
    ))}
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-[36%_1fr] gap-5">
      <div className="max-h-80 space-y-1 overflow-y-auto border-r border-white/10 pr-3 text-sm">
        <button type="button" className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-white/10" onClick={() => { stopCloudLogin(); if (current) onSwitch(null); else close() }}><Laptop size={15} /><span className="flex-1 truncate text-left">This computer</span>{!current && <span className="text-[11px] opacity-60">Current</span>}</button>
        <button type="button" aria-pressed={mode === 'cloud'} className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-white/10 aria-pressed:bg-white/10" onClick={chooseCloud}><Cloud size={15} /><span className="flex-1 truncate text-left">Nubols Cloud</span>{current?.address === 'Nubols Cloud' && <span className="text-[11px] opacity-60">Current</span>}</button>
        {entries.map(item => <button type="button" key={item.name} onClick={() => choose(item)} aria-pressed={mode === 'form' && editing === item.name}
          className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-white/10 aria-pressed:bg-white/10">
          <Server size={15} /><span className="flex-1 truncate text-left">{item.name}</span>{current?.name === item.name && current.address === item.address && <span className="text-[11px] opacity-60">Current</span>}</button>)}
        <button type="button" className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-white/10" onClick={() => choose(empty)}><Plus size={15} />New connection</button>
      </div>
      {mode === 'cloud' ? (
        <div className="min-w-0 space-y-3 text-xs">
          {challenge ? (
            <>
              <p className="opacity-85">Open Nubols Cloud in your browser, sign in, and enter this code to approve your workspace. Check the account and organization before approving.</p>
              <div className="flex items-center justify-between gap-2 rounded-lg border border-white/15 bg-black/15 px-3 py-2.5">
                <span className="font-mono text-lg tracking-widest select-all">{challenge.userCode}</span>
                <button type="button" className="flex items-center gap-1 rounded px-2 py-1 hover:bg-white/10" onClick={() => { void copyCode(challenge.userCode) }}>
                  {copied ? <><Check size={13} />Copied</> : <><Copy size={13} />Copy</>}
                </button>
              </div>
              <p className="break-all opacity-70">{challenge.verificationUrl}</p>
              <p role="status" className="opacity-75">Waiting for approval (expires in 5 minutes)…</p>
              <div className="flex items-center justify-between gap-2 pt-2">
                <button type="button" className="rounded-lg border border-white/15 px-3 py-2 hover:bg-white/10" onClick={stopCloudLogin}>Cancel</button>
                <button type="button" className="flex items-center gap-1.5 rounded-lg bg-[var(--color-text-primary)] px-3 py-2 text-[var(--color-surface-overlay)]" onClick={() => { void openUrl(challenge.verificationUrl).catch(() => {}) }}>
                  Open in browser<ExternalLink size={13} />
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="opacity-85">Connect to a Nubols Cloud workspace by approving a one-time code in your browser. Access is temporary and limited to the workspace you approve.</p>
              <p className="opacity-70">Only approve a sign-in you started. Desktop does not save Cloud access tokens.</p>
              {error && <p role="alert" className="break-words text-red-400">{error}</p>}
              <div className="flex justify-end pt-2">
                <button type="button" className="flex items-center gap-2 rounded-lg bg-[var(--color-text-primary)] px-3 py-2 text-[var(--color-surface-overlay)]" onClick={() => { void beginCloudLogin() }}>
                  {busy ? 'Starting…' : 'Sign in with Nubols Cloud'}<ArrowRight size={14} />
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <form className="min-w-0 space-y-3 text-xs" onSubmit={event => { event.preventDefault(); void submit() }}>
          <label className="block">Name<input required className={input} value={entry.name} placeholder="Work" onChange={e => setEntry({ ...entry, name: e.target.value })} /></label>
          <label className="block">Server<input required className={input} autoCapitalize="none" spellCheck={false} value={entry.address} placeholder="user@server or https://host" onChange={e => { setToken(''); setEntry({ ...entry, address: e.target.value }) }} /></label>
          {https ? <label className="block">Runtime token<input type="password" autoComplete="off" required className={input} value={token} onChange={e => setToken(e.target.value)} /><span className="mt-1 block opacity-70">Asked each time you connect.</span></label>
            : <label className="block">Remote folder<input className={input} value={entry.workspace} placeholder="SSH login directory" onChange={e => setEntry({ ...entry, workspace: e.target.value })} /><span className="mt-1 block opacity-70">SSH uses your trusted hosts and keys.</span></label>}
          {error && <p role="alert" className="break-words text-red-400">{error}</p>}
          <div className="flex items-center justify-between gap-2 pt-2">
            {editing && <button type="button" className="flex items-center gap-1" onClick={() => { persist(entries.filter(item => item.name !== editing)); choose(empty) }}><Trash2 size={14} />Forget</button>}
            <button type="submit" className="ml-auto flex items-center gap-2 rounded-lg bg-[var(--color-text-primary)] px-3 py-2 text-[var(--color-surface-overlay)]">{busy ? 'Connecting…' : 'Save and connect'}<ArrowRight size={14} /></button>
          </div>
        </form>
      )}
    </fieldset>
  </dialog>
}
