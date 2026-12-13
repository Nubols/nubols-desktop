import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Laptop, Plus, Server, Trash2, X } from 'lucide-react'
import { connect, savedConnections, saveConnections, type Connection, type Remote } from '../runtime/remote'

const empty = { name: '', address: '', workspace: '' }

export function Connections({ current, onSwitch, close }: {
  current: Remote | null; onSwitch: (value: Remote | null) => void; close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const [entries, setEntries] = useState(savedConnections)
  const [entry, setEntry] = useState<Connection>(empty)
  const [editing, setEditing] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const https = entry.address.startsWith('https://')
  function choose(value: Connection) {
    setEntry(value)
    setEditing(value.name)
    setToken('')
    setError('')
  }
  function persist(next: Connection[]) {
    saveConnections(next)
    setEntries(next)
  }
  async function submit() {
    const name = entry.name.trim()
    const address = entry.address.trim()
    if (!name || !address) { setError('Enter a connection name and server.'); return }
    if (entries.some(item => item.name === name && item.name !== editing)) {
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
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close() }} aria-label="Runtime connections" className="backdrop:bg-black/50 fixed inset-0 z-[160] m-auto w-[min(94vw,620px)] rounded-2xl border border-white/10 bg-[var(--color-surface-overlay)] p-5 text-[var(--color-text-primary)] shadow-2xl">
    <div className="mb-5 flex items-center justify-between"><h2 className="font-semibold">Runtime connections</h2>
      <button aria-label="Close" disabled={busy} onClick={close}><X size={17} /></button></div>
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-[36%_1fr] gap-5">
      <div className="max-h-80 space-y-1 overflow-y-auto border-r border-white/10 pr-3 text-sm">
        <button className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-white/10" onClick={() => current ? onSwitch(null) : close()}><Laptop size={15} />This computer</button>
        {entries.map(item => <button key={item.name} onClick={() => choose(item)} aria-pressed={editing === item.name}
          className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-white/10 aria-pressed:bg-white/10">
          <Server size={15} /><span className="truncate">{item.name}</span></button>)}
        <button className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-white/10" onClick={() => choose(empty)}><Plus size={15} />New connection</button>
      </div>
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
    </fieldset>
  </dialog>
}
