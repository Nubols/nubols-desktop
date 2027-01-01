import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, type ClaudeSetupProps } from '@nebula/runtime-ui'
import type { RuntimeTransport } from '@nebula/runtime-ui/transport'
import { openUrl } from '@tauri-apps/plugin-opener'
import { AgentTerminalSession, DesktopTerminalSession } from './DesktopTerminal'
import { createClaudeLinkReader } from './claudeSetupLinks'
import { getHostTransport } from '../../runtime/host'

/** `transport`: the machine to sign in on, when that is not the one in use. */
type SetupProps = ClaudeSetupProps & { transport?: RuntimeTransport }

function RuntimeLoginTerminal({ route, label, transport: given, onOutput, onExit }: {
  route: '/auth/claude' | '/auth/antigravity'
  label: string
  transport?: RuntimeTransport
  onOutput?: (chunk: Uint8Array) => void
  onExit?: (result: { code?: number | null; error?: string }) => void
}) {
  const [session, setSession] = useState<{ chat: string; terminal: string } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const transport = given ?? getHostTransport()
    let disposed = false
    let opened: { chat: string; terminal: string } | null = null
    const start = transport
      ? transport.request(route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rows: 24, columns: 80, term: 'xterm-256color' }),
        })
      : Promise.reject(new Error('Runtime transport is not ready.'))
    void start.then(async response => {
      const payload = await response.json().catch(() => null) as { chat?: string; terminal?: string; error?: string } | null
      if (!response.ok || !payload?.chat || !payload?.terminal) {
        throw new Error(payload?.error || `Could not start ${label} sign-in (HTTP ${response.status}).`)
      }
      if (disposed) {
        await transport?.request(
          `/chat/${encodeURIComponent(payload.chat)}/terminals/${encodeURIComponent(payload.terminal)}/stop`,
          { method: 'POST' },
        ).catch(() => {})
        return
      }
      opened = { chat: payload.chat, terminal: payload.terminal }
      setSession(opened)
    }).catch(reason => {
      if (disposed) return
      const msg = reason instanceof Error ? reason.message : `Could not start ${label} sign-in.`
      setError(msg)
      onExit?.({ error: msg })
    })
    return () => {
      disposed = true
      if (opened && transport) {
        const { chat, terminal } = opened
        void transport.request(
          `/chat/${encodeURIComponent(chat)}/terminals/${encodeURIComponent(terminal)}/stop`,
          { method: 'POST' },
        ).catch(() => {})
      }
    }
  }, [route, label, given, onExit])

  if (error) return <div role="alert" className="p-3 text-xs text-[var(--color-status-danger)]">{error}</div>
  if (!session) return <div role="status" className="p-3 text-xs text-[var(--color-text-muted)]">Starting {label} sign-in…</div>
  return <AgentTerminalSession active transport={given} chat={session.chat} name={session.terminal} label={`${label} sign-in`} onOutput={onOutput} onExit={onExit} />
}

function RuntimeCliSetup({ route, label, action, transport, onExit }: SetupProps & { route: '/auth/claude' | '/auth/antigravity'; label: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const copy = (link: string) => {
    void navigator.clipboard.writeText(link).then(() => {
      setError(''); setCopied(true); setTimeout(() => setCopied(false), 1500)
    }, () => setError('Could not copy the link. Select it in the terminal below, then right-click to copy it.'))
  }
  const open = useCallback(async (link: string) => {
    try { await openUrl(link); setError('') }
    catch { setError('Could not open the browser. Copy the link and open it yourself.') }
  }, [])
  const output = useMemo(() => createClaudeLinkReader((link, first) => {
    if (action !== 'login') return
    setUrl(link)
    if (first) void open(link)
  }), [action, open])
  return <div className="flex min-w-0 flex-col">
    {action === 'login' && <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[var(--color-border-subtle)] px-3 py-2">
      <p className="min-w-0 flex-1 basis-64 text-ui-sm text-[var(--color-text-muted)]">Finish in your browser. If it gives you a code, paste it below.</p>
      {url && <div className="flex shrink-0 items-center gap-2">
        <Button variant="secondary" size="small" onClick={() => copy(url)}>{copied ? 'Copied' : 'Copy link'}</Button>
        <Button variant="primary" size="small" onClick={() => { void open(url) }}>Open sign-in</Button>
      </div>}
    </div>}
    {error && <p role="alert" className="border-b border-[var(--color-border-subtle)] px-3 py-2 text-ui-sm text-[var(--color-status-danger)]">{error}</p>}
    <div className="h-72 min-w-0 bg-[var(--color-surface-sidebar)] px-1">
      {action === 'login'
        ? <RuntimeLoginTerminal transport={transport} route={route} label={label} onOutput={output} onExit={onExit} />
        : <DesktopTerminalSession active setupAction={action} setupProvider={route === '/auth/claude' ? 'claude' : 'antigravity'} onOutput={output} onExit={onExit} />}
    </div>
  </div>
}

export function DesktopClaudeSetup(props: SetupProps) {
  return <RuntimeCliSetup {...props} route="/auth/claude" label="Claude" />
}

export function DesktopAntigravitySetup(props: SetupProps) {
  return <RuntimeCliSetup {...props} route="/auth/antigravity" label="Antigravity" />
}
