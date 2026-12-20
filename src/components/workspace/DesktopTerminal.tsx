import { useEffect, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { Plus } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Tabs, TabsList } from '@nebula/runtime-ui'
import { WorkspaceTab } from '@nebula/runtime-ui'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@nebula/runtime-ui'
import { connectAgentTerminal, openRuntimeShell, type AgentTerminalRequest } from '@nebula/runtime-ui'
import { createTerminalResizeQueue } from './terminalResizeQueue'
import { terminalTheme } from './terminalTheme'

interface Output { data: number[]; exited: boolean; exit_code?: number | null; reason?: string | null }

/** A tab: one of the user's shells, or a terminal the agent started. */
type TerminalTab = { id: string; label: string; agent?: { chat: string; name: string; label: string } }

/**
 * The terminal panel. On this computer its shells are native terminals; on
 * another runtime (`remote`) each shell runs there, through its Runtime API.
 */
export function DesktopTerminal({ active, agentTerminal, remote = false }: { active: boolean; agentTerminal?: AgentTerminalRequest | null; remote?: boolean }) {
  const [tabs, setTabs] = useState<TerminalTab[]>([{ id: 'terminal-1', label: 'Terminal 1' }])
  const [activeId, setActiveId] = useState('terminal-1')
  const reducedMotion = useReducedMotion()
  // Each request (a click on Open terminal) opens the agent's terminal as a
  // tab, or brings its tab forward when it is already open.
  const [handledRequest, setHandledRequest] = useState(0)
  if (agentTerminal && agentTerminal.id !== handledRequest) {
    setHandledRequest(agentTerminal.id)
    const id = `agent:${agentTerminal.chat}/${agentTerminal.name}`
    if (!tabs.some(tab => tab.id === id))
      setTabs([...tabs, { id, label: agentTerminal.name, agent: { chat: agentTerminal.chat, name: agentTerminal.name, label: agentTerminal.label } }])
    setActiveId(id)
  }
  const shells = tabs.filter(tab => !tab.agent)
  const addTerminal = () => {
    if (shells.length >= 8) return
    const usedNumbers = new Set(shells.map(tab => Number(tab.label.match(/\d+$/)?.[0])))
    let number = 1
    while (usedNumbers.has(number)) number += 1
    const id = crypto.randomUUID()
    setTabs(current => [...current, { id, label: `Terminal ${number}` }])
    setActiveId(id)
  }
  const closeTerminal = (id: string) => {
    if (tabs.length === 1) return
    const index = tabs.findIndex(tab => tab.id === id)
    const next = tabs.filter(tab => tab.id !== id)
    setTabs(next)
    if (activeId === id) setActiveId(next[Math.max(0, index - 1)].id)
  }
  return <section className="flex h-full min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden bg-[var(--color-surface-sidebar)]">
    <TooltipProvider delayDuration={250}>
      <Tabs value={activeId} onValueChange={setActiveId} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TabsList aria-label="Terminals" variant="panel" size="default" className="terminal-tabs relative flex !h-11 w-full min-w-0 !max-w-none shrink-0 items-stretch overflow-x-auto overscroll-x-contain !rounded-none !bg-[var(--color-surface-sidebar)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-0 after:h-px after:bg-[var(--color-border-subtle)]">
          <AnimatePresence initial={false}>
            {tabs.map(tab => <motion.div key={tab.id} className="flex h-full shrink-0 overflow-hidden border-t border-[var(--color-border-subtle)]"
              initial={{ width: 0, opacity: 0 }} animate={{ width: 'auto', opacity: 1 }} exit={{ width: 0, opacity: 0, pointerEvents: 'none' }}
              transition={{ duration: reducedMotion ? 0 : 0.26, ease: [0.22, 1, 0.36, 1] }}>
              <WorkspaceTab value={tab.id} label={tab.label} showTooltip={Boolean(tab.agent)} fullPath={tab.agent?.label} selected={activeId === tab.id} className={activeId === tab.id ? 'relative z-10' : undefined} onClose={tabs.length > 1 ? () => closeTerminal(tab.id) : undefined} />
            </motion.div>)}
          </AnimatePresence>
          <Tooltip><TooltipTrigger asChild>
            <button type="button" aria-label="New terminal" disabled={shells.length >= 8} onClick={addTerminal}
              className="grid h-full w-9 shrink-0 cursor-pointer place-items-center text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-25"><Plus size={15} /></button>
          </TooltipTrigger><TooltipContent side="bottom">New terminal</TooltipContent></Tooltip>
        </TabsList>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {tabs.map(tab => <div key={tab.id} className={`absolute inset-0 ${activeId === tab.id ? '' : 'hidden'}`}>
            {tab.agent
              ? <AgentTerminalSession active={active && activeId === tab.id} chat={tab.agent.chat} name={tab.agent.name} />
              : remote
                ? <RuntimeShellSession active={active && activeId === tab.id} />
                : <DesktopTerminalSession active={active && activeId === tab.id} />}
          </div>)}
        </div>
      </Tabs>
    </TooltipProvider>
  </section>
}

export function DesktopTerminalSession({ active, setupAction, onOutput, onExit }: {
  active: boolean
  setupAction?: 'install' | 'login'
  onOutput?: (data: Uint8Array) => void
  onExit?: (result: { code?: number | null; reason?: string | null; error?: string }) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const fit = useRef<() => void>(() => {})
  const terminalRef = useRef<Terminal | null>(null)
  const activeRef = useRef(active)
  const callbacks = useRef({ onOutput, onExit })
  useEffect(() => { callbacks.current = { onOutput, onExit } }, [onOutput, onExit])
  const [generation, setGeneration] = useState(0)
  const [status, setStatus] = useState('Starting shell…')
  const [closed, setClosed] = useState(false)

  useEffect(() => {
    if (!host.current) return
    let disposed = false
    let id: string | null = null
    let pendingAck = false
    let exited = false
    let inputQueue = Promise.resolve()
    setClosed(false)
    setStatus('Starting shell…')
    const terminal = new Terminal({
      fontSize: 12, fontFamily: 'monospace', cursorBlink: true,
      // The Windows host runs wsl.exe through ConPTY, not a Linux PTY.
      windowsPty: navigator.userAgent.includes('Windows') ? { backend: 'conpty' } : undefined,
      scrollback: 2000, theme: terminalTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'),
    })
    terminalRef.current = terminal
    const addon = new FitAddon()
    terminal.loadAddon(addon)
    terminal.open(host.current)
    const themeObserver = new MutationObserver(() => {
      terminal.options.theme = terminalTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    let fitTimer: ReturnType<typeof setTimeout> | null = null
    let fitFrame: number | null = null
    const resize = () => {
      if (disposed || !activeRef.current || !host.current?.clientWidth || !host.current.clientHeight) return
      try {
        addon.fit()
        terminal.refresh(0, terminal.rows - 1)
      } catch { /* hidden or unmounted */ }
    }
    const scheduleFit = () => {
      if (disposed) return
      if (fitTimer) clearTimeout(fitTimer)
      if (fitFrame !== null) cancelAnimationFrame(fitFrame)
      fitTimer = setTimeout(() => {
        fitTimer = null
        fitFrame = requestAnimationFrame(() => { fitFrame = null; resize() })
      }, 80)
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') scheduleFit()
    }
    fit.current = scheduleFit
    resize()
    const startSize = { cols: terminal.cols, rows: terminal.rows }
    const resizeQueue = createTerminalResizeQueue(
      size => id ? invoke('terminal_resize', { id, ...size }) : Promise.resolve(),
      error => { if (!disposed && id) setStatus(String(error)) },
      startSize,
    )
    const resizeSubscription = terminal.onResize(size => {
      if (id && activeRef.current) resizeQueue.resize(size)
    })
    const observer = new ResizeObserver(scheduleFit)
    observer.observe(host.current)
    window.addEventListener('focus', scheduleFit)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    const channel = new Channel<Output>()
    channel.onmessage = output => {
      if (disposed) return
      if (output.data.length) {
        callbacks.current.onOutput?.(new Uint8Array(output.data))
        terminal.write(new Uint8Array(output.data), () => {
        if (disposed) return
        if (id) void invoke('terminal_ack', { id }).catch(() => {})
        else pendingAck = true
      })
      }
      if (output.exited) {
        exited = true; id = null; setClosed(true); setStatus(setupAction ? 'Setup exited' : 'Shell exited')
        callbacks.current.onExit?.({ code: output.exit_code, reason: output.reason })
      }
    }
    const input = terminal.onData(data => {
      const session = id
      if (!session) return
      // Preserve keystroke ordering across IPC, and cap paste chunks to the
      // native command limit. The terminal itself handles ANSI and UTF-8.
      inputQueue = inputQueue.then(async () => {
        for (const chunk of data.match(/[\s\S]{1,4096}/gu) ?? []) {
          if (disposed) return
          await invoke('terminal_write', { id: session, data: chunk })
        }
      }).catch(error => { if (!disposed) setStatus(String(error)) })
    })
    // Let StrictMode's probe cleanup cancel startup before creating a native job.
    const startTimer = setTimeout(() => { void invoke<string>(setupAction ? 'provider_setup_start' : 'terminal_start', { ...startSize, output: channel, ...(setupAction ? { action: setupAction } : {}) })
      .then(session => {
        if (disposed || exited) { void invoke('terminal_close', { id: session }).catch(() => {}); return }
        id = session
        if (pendingAck) { pendingAck = false; void invoke('terminal_ack', { id }).catch(() => {}) }
        setStatus('')
        // Account for changes during shell startup even if fit emits no event.
        if (terminal.cols !== startSize.cols || terminal.rows !== startSize.rows) {
          resizeQueue.resize({ cols: terminal.cols, rows: terminal.rows })
        }
        scheduleFit()
        if (activeRef.current) terminal.focus()
      })
      .catch(error => { if (!disposed) { setStatus(String(error)); setClosed(true); callbacks.current.onExit?.({ error: String(error) }) } }) }, 0)
    return () => {
      disposed = true
      clearTimeout(startTimer)
      fit.current = () => {}
      observer.disconnect()
      themeObserver.disconnect()
      window.removeEventListener('focus', scheduleFit)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      if (fitTimer) clearTimeout(fitTimer)
      if (fitFrame !== null) cancelAnimationFrame(fitFrame)
      resizeSubscription.dispose()
      resizeQueue.dispose()
      input.dispose()
      terminal.dispose()
      terminalRef.current = null
      if (id) void invoke('terminal_close', { id }).catch(() => {})
    }
  }, [generation, setupAction])

  useEffect(() => {
    activeRef.current = active
    if (!active) return
    const frame = requestAnimationFrame(() => { fit.current(); terminalRef.current?.focus() })
    return () => cancelAnimationFrame(frame)
  }, [active])

  return <div className="relative flex h-full min-h-0 w-full flex-col">
    {status && <div role="status" className="absolute left-2 right-2 top-2 z-10 flex items-center gap-3 rounded bg-[var(--color-surface-sidebar)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
      <span>{status}</span>
      {closed && !setupAction && <button type="button" onClick={() => setGeneration(value => value + 1)} className="text-[var(--color-text-primary)]">Restart shell</button>}
    </div>}
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden p-2">
      <div ref={host} aria-label="Workspace terminal" className="h-full w-full min-h-0 min-w-0 overflow-hidden" />
    </div>
  </div>
}

/**
 * A shell on the current runtime: opened there when the tab opens, drawn as
 * the agent's terminals are, and closed with the tab.
 */
function RuntimeShellSession({ active }: { active: boolean }) {
  const [shell, setShell] = useState<{ chat: string; name: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let disposed = false
    let close: (() => Promise<void>) | null = null
    // The view sizes it once it attaches; this is only its first size.
    openRuntimeShell(24, 80).then(opened => {
      if (disposed) { void opened.close(); return }
      close = opened.close
      setShell({ chat: opened.chat, name: opened.name })
    }, reason => { if (!disposed) setError(`Could not open a terminal: ${reason instanceof Error ? reason.message : String(reason)}`) })
    return () => {
      disposed = true
      void close?.()
    }
  }, [])
  if (error) return <div role="alert" className="p-3 text-xs text-[var(--color-text-muted)]">{error}</div>
  if (!shell) return <div role="status" className="p-3 text-xs text-[var(--color-text-muted)]">Starting terminal…</div>
  return <AgentTerminalSession active={active} chat={shell.chat} name={shell.name} label="Terminal" />
}

/**
 * A terminal the agent started, drawn like the user's shells. A background
 * command only shows its output; a REPL also takes what is typed.
 */
export function AgentTerminalSession({ active, chat, name, label, onOutput, onExit }: {
  active: boolean
  chat: string
  name: string
  label?: string
  onOutput?: (chunk: Uint8Array) => void
  onExit?: (result: { code?: number | null; error?: string }) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const fit = useRef<() => void>(() => {})
  const terminalRef = useRef<Terminal | null>(null)
  const activeRef = useRef(active)
  const onOutputRef = useRef(onOutput)
  const onExitRef = useRef(onExit)
  const [status, setStatus] = useState('Connecting…')

  useEffect(() => {
    onOutputRef.current = onOutput
    onExitRef.current = onExit
  }, [onOutput, onExit])

  useEffect(() => {
    if (!host.current) return
    let disposed = false
    const terminal = new Terminal({
      fontSize: 12, fontFamily: 'monospace', scrollback: 5000,
      // A background command writes bare newlines (no terminal adds the \r).
      convertEol: true, disableStdin: true, cursorInactiveStyle: 'none',
      theme: terminalTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'),
    })
    terminalRef.current = terminal
    const addon = new FitAddon()
    terminal.loadAddon(addon)
    terminal.open(host.current)
    const themeObserver = new MutationObserver(() => {
      terminal.options.theme = terminalTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const connection = connectAgentTerminal(chat, name, {
      onStart: ({ interactive }) => {
        if (disposed) return
        terminal.options.disableStdin = !interactive
        terminal.options.cursorBlink = interactive
        setStatus('')
        if (interactive) {
          connection.resize(terminal.rows, terminal.cols)
          if (activeRef.current) terminal.focus()
        }
      },
      onOutput: data => {
        if (disposed) return
        terminal.write(data)
        onOutputRef.current?.(data)
      },
      onExit: code => {
        if (disposed) return
        terminal.options.disableStdin = true
        setStatus(`Exited with code ${code}`)
        onExitRef.current?.({ code })
      },
      onError: error => {
        if (disposed) return
        setStatus(/404/.test(error.message) ? 'This terminal has ended.' : error.message)
        onExitRef.current?.({ error: error.message })
      },
    })
    const resize = () => {
      if (disposed || !activeRef.current || !host.current?.clientWidth || !host.current.clientHeight) return
      try {
        addon.fit()
        terminal.refresh(0, terminal.rows - 1)
      } catch { /* hidden or unmounted */ }
    }
    // Like a shell tab: fit once the panel has settled, not mid-animation.
    let fitTimer: ReturnType<typeof setTimeout> | null = null
    let fitFrame: number | null = null
    const scheduleFit = () => {
      if (disposed) return
      if (fitTimer) clearTimeout(fitTimer)
      if (fitFrame !== null) cancelAnimationFrame(fitFrame)
      fitTimer = setTimeout(() => {
        fitTimer = null
        fitFrame = requestAnimationFrame(() => { fitFrame = null; resize() })
      }, 80)
    }
    fit.current = scheduleFit
    resize()
    const resizeSubscription = terminal.onResize(size => connection.resize(size.rows, size.cols))
    const input = terminal.onData(data => connection.write(data))
    const observer = new ResizeObserver(scheduleFit)
    observer.observe(host.current)
    return () => {
      disposed = true
      fit.current = () => {}
      connection.close()
      observer.disconnect()
      if (fitTimer) clearTimeout(fitTimer)
      if (fitFrame !== null) cancelAnimationFrame(fitFrame)
      themeObserver.disconnect()
      resizeSubscription.dispose()
      input.dispose()
      terminal.dispose()
      terminalRef.current = null
    }
  }, [chat, name])

  useEffect(() => {
    activeRef.current = active
    if (!active) return
    const frame = requestAnimationFrame(() => fit.current())
    return () => cancelAnimationFrame(frame)
  }, [active])

  return <div className="relative flex h-full min-h-0 w-full flex-col">
    {status && <div role="status" className="absolute left-2 right-2 top-2 z-10 rounded bg-[var(--color-surface-sidebar)] px-3 py-2 text-xs text-[var(--color-text-muted)]">{status}</div>}
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden p-2">
      <div ref={host} aria-label={label ?? `Agent terminal ${name}`} className="h-full w-full min-h-0 min-w-0 overflow-hidden" />
    </div>
  </div>
}
