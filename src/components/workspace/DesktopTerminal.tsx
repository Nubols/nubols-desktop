import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { Terminal, type ILinkHandler } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { Plus } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Tabs, TabsList } from '@nebula/runtime-ui'
import { WorkspaceTab } from '@nebula/runtime-ui'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@nebula/runtime-ui'
import { connectAgentTerminal, openRuntimeShell, type AgentTerminalConnection, type AgentTerminalRequest } from '@nebula/runtime-ui'
import type { RuntimeTransport } from '@nebula/runtime-ui/transport'
import { createTerminalResizeQueue } from './terminalResizeQueue'
import { terminalTheme } from './terminalTheme'
import { openUrl } from '@tauri-apps/plugin-opener'

interface Output { data: number[]; exited: boolean; exit_code?: number | null; reason?: string | null }

/** A tab: one of the user's shells, or a terminal the agent started. */
type TerminalTab = { id: string; label: string; agent?: { chat: string; name: string; label: string } }

// The packaged UI of 0.3.3 takes no options yet; the next one does.
const openRuntimeShellWith = openRuntimeShell as (rows: number, columns: number, options?: { cwd?: string; securityMode?: 'full' })
  => ReturnType<typeof openRuntimeShell>

/** Opens a link a program prints in the browser. Pointing at it shows the real address, since its text can say anything. */
const linksOf = (host: HTMLElement): ILinkHandler => ({
  activate: (_event, url) => { void openUrl(url).catch(() => {}) },
  hover: (_event, url) => { host.title = url },
  leave: () => { host.title = '' },
})

const onWindows = navigator.userAgent.includes('Windows')

/**
 * The terminal panel. On Linux and macOS this computer's shells are native
 * terminals. Everywhere else the runtime runs them: on another runtime
 * (`remote`) because they belong there, and on Windows because wsl.exe goes
 * through ConPTY, which re-wraps the prompt behind bash's back, so every
 * narrower panel printed the prompt twice.
 */
export function DesktopTerminal({ active, agentTerminal, remote = false }: { active: boolean; agentTerminal?: AgentTerminalRequest | null; remote?: boolean }) {
  const [tabs, setTabs] = useState<TerminalTab[]>([{ id: 'terminal-1', label: 'Terminal 1' }])
  const [activeId, setActiveId] = useState('terminal-1')
  const reducedMotion = useReducedMotion()
  const runtimeShells = remote || onWindows
  // The runtime runs at most six terminals per session.
  const maxShells = runtimeShells ? 6 : 8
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
    if (shells.length >= maxShells) return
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
            {tabs.map(tab => <motion.div key={tab.id} className="flex h-full shrink-0 overflow-hidden"
              initial={{ width: 0, opacity: 0 }} animate={{ width: 'auto', opacity: 1 }} exit={{ width: 0, opacity: 0, pointerEvents: 'none' }}
              transition={{ duration: reducedMotion ? 0 : 0.26, ease: [0.22, 1, 0.36, 1] }}>
              <WorkspaceTab value={tab.id} label={tab.label} showTooltip={Boolean(tab.agent)} fullPath={tab.agent?.label} selected={activeId === tab.id} className={activeId === tab.id ? 'relative z-10' : undefined} onClose={tabs.length > 1 ? () => closeTerminal(tab.id) : undefined} />
            </motion.div>)}
          </AnimatePresence>
          <Tooltip><TooltipTrigger asChild>
            <button type="button" aria-label="New terminal" disabled={shells.length >= maxShells} onClick={addTerminal}
              className="grid h-full w-9 shrink-0 cursor-pointer place-items-center text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-25"><Plus size={15} /></button>
          </TooltipTrigger><TooltipContent side="bottom">New terminal</TooltipContent></Tooltip>
        </TabsList>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {tabs.map(tab => <div key={tab.id} className={`absolute inset-0 ${activeId === tab.id ? '' : 'hidden'}`}>
            {tab.agent
              ? <AgentTerminalSession active={active && activeId === tab.id} chat={tab.agent.chat} name={tab.agent.name} />
              : runtimeShells
                ? <RuntimeShellSession active={active && activeId === tab.id} local={!remote} />
                : <DesktopTerminalSession active={active && activeId === tab.id} />}
          </div>)}
        </div>
      </Tabs>
    </TooltipProvider>
  </section>
}

export function DesktopTerminalSession({ active, setupAction, setupProvider = 'claude', onOutput, onExit }: {
  active: boolean
  setupAction?: 'install' | 'login'
  setupProvider?: 'claude' | 'antigravity'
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
  const [status, setStatus] = useState('')
  const [ready, setReady] = useState(false)
  const [closed, setClosed] = useState(false)

  useEffect(() => {
    if (!host.current) return
    let disposed = false
    let id: string | null = null
    let pendingAck = false
    let exited = false
    let inputQueue = Promise.resolve()
    setClosed(false)
    setStatus('')
    setReady(false)
    const terminal = new Terminal({
      fontSize: 12, fontFamily: 'monospace', cursorBlink: true, linkHandler: linksOf(host.current),
      // The Windows host runs wsl.exe through ConPTY, not a Linux PTY.
      windowsPty: onWindows ? { backend: 'conpty' } : undefined,
      scrollback: 2000, theme: terminalTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'),
    })
    terminalRef.current = terminal
    const addon = new FitAddon()
    terminal.loadAddon(addon)
    terminal.open(host.current)
    const themeObserver = new MutationObserver(() => {
      terminal.options.theme = terminalTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] })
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
        setReady(true)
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
    const startTimer = setTimeout(() => { void invoke<string>(setupAction ? 'provider_setup_start' : 'terminal_start', { ...startSize, output: channel, ...(setupAction ? { provider: setupProvider, action: setupAction } : {}) })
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
  }, [generation, setupAction, setupProvider])

  useEffect(() => {
    activeRef.current = active
    if (!active) return
    const frame = requestAnimationFrame(() => { fit.current(); terminalRef.current?.focus() })
    return () => cancelAnimationFrame(frame)
  }, [active])

  return <TerminalFrame host={host} label="Workspace terminal" ready={ready || closed} status={status}
    onRestart={closed && !setupAction ? () => setGeneration(value => value + 1) : undefined} />
}

/**
 * A terminal and its notices. The panel stays empty until the shell prints its
 * prompt, which then fades in; only a slow one says that it is waiting.
 */
function TerminalFrame({ host, label, ready, status, onRestart }: {
  host: RefObject<HTMLDivElement | null>
  label: string
  ready: boolean
  status: string
  onRestart?: () => void
}) {
  return <div className="relative flex h-full min-h-0 w-full flex-col">
    {!ready && !status && <p role="status" className="terminal-slow-start pointer-events-none absolute left-3 top-2 text-xs text-[var(--color-text-muted)]">Waiting for output…</p>}
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden p-2">
      <div ref={host} aria-label={label} className={`h-full w-full min-h-0 min-w-0 overflow-hidden transition-opacity duration-200 motion-reduce:transition-none ${ready ? 'opacity-100' : 'opacity-0'}`} />
    </div>
    {status && <div role="status" className="flex shrink-0 items-center gap-3 border-t border-[var(--color-border-subtle)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
      <span className="min-w-0">{status}</span>
      {onRestart && <button type="button" onClick={onRestart} className="shrink-0 text-[var(--color-text-primary)]">Restart shell</button>}
    </div>}
  </div>
}

/**
 * A shell on the current runtime: opened there when the tab opens, at the size
 * the panel has, and closed with the tab. This computer's shells open in the
 * workspace, without the sandbox agents may have.
 */
const openShell = async (local: boolean, rows: number, cols: number) => openRuntimeShellWith(rows, cols,
  local ? { cwd: await invoke<string>('terminal_workspace').catch(() => undefined), securityMode: 'full' } : {})

function RuntimeShellSession({ active, local }: { active: boolean; local: boolean }) {
  const [generation, setGeneration] = useState(0)
  const open = useCallback((rows: number, cols: number) => openShell(local, rows, cols), [local])
  return <TerminalSession key={generation} active={active} label="Workspace terminal" open={open} onRestart={() => setGeneration(value => value + 1)} />
}

/**
 * A terminal the agent started, drawn like the user's shells. A background
 * command only shows its output; a REPL also takes what is typed.
 */
export function AgentTerminalSession({ chat, name, label, transport, ...props }: {
  /** Its machine, when that is not the one in use. */
  transport?: RuntimeTransport
  active: boolean
  chat: string
  name: string
  label?: string
  onOutput?: (chunk: Uint8Array) => void
  onExit?: (result: { code?: number | null; error?: string }) => void
}) {
  const open = useCallback(async () => ({ chat, name, transport }), [chat, name, transport])
  return <TerminalSession {...props} open={open} label={label ?? `Agent terminal ${name}`} />
}

type OpenTerminal = (rows: number, cols: number) => Promise<{ chat: string; name: string; transport?: RuntimeTransport; close?: () => Promise<void> }>

/** Draws a runtime terminal: `open` names it, or starts it at the panel's size. */
function TerminalSession({ active, open, label, onOutput, onExit, onRestart }: {
  active: boolean
  open: OpenTerminal
  label: string
  onOutput?: (chunk: Uint8Array) => void
  onExit?: (result: { code?: number | null; error?: string }) => void
  onRestart?: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const fit = useRef<() => void>(() => {})
  const terminalRef = useRef<Terminal | null>(null)
  const activeRef = useRef(active)
  const onOutputRef = useRef(onOutput)
  const onExitRef = useRef(onExit)
  const onRestartRef = useRef(onRestart)
  const [status, setStatus] = useState('')
  const [ready, setReady] = useState(false)
  const [ended, setEnded] = useState(false)

  useEffect(() => {
    onOutputRef.current = onOutput
    onExitRef.current = onExit
    onRestartRef.current = onRestart
  }, [onOutput, onExit, onRestart])

  useEffect(() => {
    if (!host.current) return
    let disposed = false
    const terminal = new Terminal({
      fontSize: 12, fontFamily: 'monospace', scrollback: 5000, linkHandler: linksOf(host.current),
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
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] })
    let connection: AgentTerminalConnection | null = null
    let close: (() => Promise<void>) | undefined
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
    const fail = (message: string) => {
      if (disposed) return
      setReady(true)
      setEnded(true)
      setStatus(message)
      onExitRef.current?.({ error: message })
    }
    const attach = (chat: string, name: string, transport?: RuntimeTransport) => {
      const opened = connectAgentTerminal(chat, name, {
        onStart: ({ interactive }) => {
          if (disposed) return
          terminal.options.disableStdin = !interactive
          terminal.options.cursorBlink = interactive
          // A command that prints nothing yet still shows its (empty) screen.
          if (!interactive) setReady(true)
          if (interactive) {
            opened.resize(terminal.rows, terminal.cols)
            if (activeRef.current) terminal.focus()
          }
        },
        onOutput: data => {
          if (disposed) return
          setReady(true)
          terminal.write(data)
          onOutputRef.current?.(data)
        },
        onExit: code => {
          if (disposed) return
          terminal.options.disableStdin = true
          setReady(true)
          setEnded(true)
          setStatus(onRestartRef.current ? 'Shell exited' : `Exited with code ${code}`)
          onExitRef.current?.({ code })
        },
        onError: error => fail(/404/.test(error.message) ? 'This terminal has ended.' : error.message),
      }, transport)
      connection = opened
    }
    // Let StrictMode's probe cleanup cancel the start before it opens a shell.
    const startTimer = setTimeout(() => {
      open(terminal.rows, terminal.cols).then(opened => {
        if (disposed) { void opened.close?.(); return }
        close = opened.close
        attach(opened.chat, opened.name, opened.transport)
      }, reason => fail(`Could not open a terminal: ${reason instanceof Error ? reason.message : String(reason)}`))
    }, 0)
    const resizeSubscription = terminal.onResize(size => connection?.resize(size.rows, size.cols))
    const input = terminal.onData(data => connection?.write(data))
    const observer = new ResizeObserver(scheduleFit)
    observer.observe(host.current)
    return () => {
      disposed = true
      fit.current = () => {}
      clearTimeout(startTimer)
      connection?.close()
      void close?.()
      observer.disconnect()
      if (fitTimer) clearTimeout(fitTimer)
      if (fitFrame !== null) cancelAnimationFrame(fitFrame)
      themeObserver.disconnect()
      resizeSubscription.dispose()
      input.dispose()
      terminal.dispose()
      terminalRef.current = null
    }
  }, [open])

  useEffect(() => {
    activeRef.current = active
    if (!active) return
    const frame = requestAnimationFrame(() => fit.current())
    return () => cancelAnimationFrame(frame)
  }, [active])

  return <TerminalFrame host={host} label={label} ready={ready} status={status} onRestart={ended ? onRestart : undefined} />
}
