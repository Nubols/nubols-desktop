import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { DesktopTitleBar } from './components/layout/DesktopTitleBar'
import { NebulaBackground, PersonalDashboard, windowChromeStyle } from '@nebula/runtime-ui'
import { desktopWindowChrome } from './windowChrome'
import { WslSetup } from './components/WslSetup'
import { WslEnvironmentSettings } from './components/WslEnvironmentSettings'
import { WSL_SELECTION_REQUIRED } from './wslEnvironment'
import { Button } from '@nebula/runtime-ui'
import { UpdateNotice } from './components/UpdateNotice'
import { UpdatesDialog } from './components/UpdatesPanel'
import { isWslMissing } from './wslStatus'
import { RuntimeUnavailable } from '@nebula/runtime-ui'
import { createDeferredRuntimeTransport, createLocalRuntimeTransport, type RuntimeTransport } from '@nebula/runtime-ui/transport'
import type { RuntimeWorkspaceProps } from '@nebula/runtime-ui'
import { Terminal as TerminalIcon, LayoutDashboard, RefreshCw, Monitor } from 'lucide-react'
import { configureDesktopRuntime } from './runtime/desktopRuntime'
import { localUsageDataSource } from './runtime/usageDataSource'

const WorkspaceApp = lazy(() => import('@nebula/runtime-ui').then(module => ({ default: module.RuntimeWorkspace })))
const DesktopTerminal = lazy(() => import('./components/workspace/DesktopTerminal').then(module => ({ default: module.DesktopTerminal })))
const runtimeBaseUrl = import.meta.env.VITE_NUBOLS_API_BASE?.replace(/\/$/, '') || '/api'

/** The runtime this window waits for: resolved once it answers /health. */
function startupGate(attempt: number) {
  let resolve!: (transport: RuntimeTransport) => void
  const promise = new Promise<RuntimeTransport>(done => { resolve = done })
  return { attempt, resolve, transport: createDeferredRuntimeTransport(promise) }
}

interface AppProps {
  startupError?: string
  transport?: RuntimeTransport
  workspaceProps?: Pick<
    RuntimeWorkspaceProps,
    'initialView' | 'initialChat' | 'initialAgentBuilder' | 'initialDeleteChat' | 'initialSettingsSection' | 'enableWelcome'
  >
}

export default function App({ transport: suppliedTransport, workspaceProps, startupError }: AppProps) {
  const desktop = isTauri() || '__TAURI_INTERNALS__' in globalThis
  const chrome = desktopWindowChrome()
  const windowsWsl = desktop && navigator.userAgent.includes('Windows')
  const [environmentOpen, setEnvironmentOpen] = useState(false)
  const [updatesOpen, setUpdatesOpen] = useState(false)
  const [runtimeState, setRuntimeState] = useState<'checking' | 'ready' | 'unavailable'>('checking')
  const [checkAttempt, setCheckAttempt] = useState(0)
  const [runtimeError, setRuntimeError] = useState(startupError)
  const [desktopTransport, setDesktopTransport] = useState<RuntimeTransport | null>(null)
  const [backgroundVisible, setBackgroundVisible] = useState(true)
  const [dashboardOverShader, setDashboardOverShader] = useState(true)
  const [workspaceTools, setWorkspaceTools] = useState<{ open: boolean; toggle: () => void } | null>(null)
  const needsEnvironment = windowsWsl && Boolean(runtimeError?.startsWith(WSL_SELECTION_REQUIRED))
  const choosingEnvironment = windowsWsl && (environmentOpen || needsEnvironment)
  const availability = runtimeError ? 'unavailable' : runtimeState
  const transport = useMemo(
    () => desktopTransport ?? suppliedTransport ?? createLocalRuntimeTransport({ origin: runtimeBaseUrl }),
    [desktopTransport, suppliedTransport],
  )
  // The workspace mounts at once on a transport that waits for the runtime:
  // while Nubols starts it shows its own loading skeletons, then fills in.
  // A retry after a failed start mounts it again on a new gate.
  const [startup, setStartup] = useState(() => startupGate(0))
  useEffect(() => { if (runtimeState === 'ready' && !runtimeError) startup.resolve(transport) }, [runtimeState, runtimeError, transport, startup])
  const usageDataSource = useMemo(() => localUsageDataSource(startup.transport), [startup])

  useEffect(() => {
    if (!desktop || suppliedTransport) return
    let cancelled = false
    void configureDesktopRuntime().then(next => {
      if (!cancelled) setDesktopTransport(next)
    }).catch(error => {
      if (!cancelled) { setRuntimeError(String(error)); setRuntimeState('unavailable') }
    })
    return () => { cancelled = true }
  }, [desktop, suppliedTransport])

  useEffect(() => {
    if (runtimeError) return
    if (desktop && !desktopTransport && !suppliedTransport) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 3500)
    void transport.request('/health', { signal: controller.signal })
      .then(response => setRuntimeState(response.ok ? 'ready' : 'unavailable'))
      .catch(() => setRuntimeState('unavailable'))
      .finally(() => window.clearTimeout(timeout))
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [transport, checkAttempt, runtimeError, desktop, desktopTransport, suppliedTransport])

  const retryRuntime = useCallback(async () => {
    setRuntimeState('checking')
    setStartup(current => startupGate(current.attempt + 1))
    if (desktop) {
      try {
        setDesktopTransport(await configureDesktopRuntime())
        setRuntimeError(undefined)
      } catch (error) {
        setRuntimeError(String(error))
        setRuntimeState('unavailable')
        return
      }
    }
    setCheckAttempt(attempt => attempt + 1)
  }, [desktop])

  const environmentApplied = useCallback(async () => {
    setEnvironmentOpen(false)
    setRuntimeError(undefined)
    setDesktopTransport(null)
    await retryRuntime()
  }, [retryRuntime, setEnvironmentOpen, setRuntimeError, setDesktopTransport])

  return (
    <div className="contents" style={desktop ? windowChromeStyle(chrome, { extraRightControls: workspaceTools ? 1 : 0 }) : undefined}>
      {desktop && <DesktopTitleBar chrome={chrome} workspaceTools={workspaceTools} dragRegion={choosingEnvironment || availability === 'unavailable'} />}
      {desktop && <UpdateNotice />}
      {updatesOpen && <UpdatesDialog onClose={() => setUpdatesOpen(false)} />}
      {backgroundVisible && <NebulaBackground fade={0} variant="classic" palette="graphite" resolutionScale={0.5} />}
      {backgroundVisible && (
        <>
          <div
            aria-hidden="true"
            className="runtime-shader-vignette pointer-events-none fixed inset-0 z-[1]"
          />
          <div
            aria-hidden="true"
            className="shader-bottom-fade pointer-events-none fixed inset-x-0 bottom-0 z-[1]"
          />
        </>
      )}
      {choosingEnvironment ? <div className="relative z-[2] flex h-[var(--runtime-viewport-height,100dvh)] items-center justify-center overflow-y-auto px-6 py-16">
        <div className="w-full max-w-lg rounded-[var(--radius-surface)] bg-[var(--color-surface-overlay)] p-5">
          <WslEnvironmentSettings onApplied={environmentApplied} onClose={needsEnvironment ? undefined : () => setEnvironmentOpen(false)} />
        </div>
      </div> : availability !== 'unavailable' ? (
        <Suspense fallback={<div className="relative z-[2] h-[var(--runtime-viewport-height,100dvh)] w-full bg-transparent" />}>
          <WorkspaceApp
            key={startup.attempt}
            additionalSettingsSections={windowsWsl ? [{
              id: 'linux-environment', label: 'Linux environment', group: 'Desktop', icon: <Monitor size={14} />,
              content: <WslEnvironmentSettings onApplied={environmentApplied} />,
            }] : undefined}
            enableWelcome={desktop}
            {...workspaceProps}
            transport={startup.transport}
            identityMenuItems={desktop ? [{ label: 'Updates', icon: <RefreshCw size={14} />, onSelect: () => setUpdatesOpen(true) }, ...(windowsWsl ? [{ label: 'Linux environment', icon: <Monitor size={14} />, onSelect: () => setEnvironmentOpen(true) }] : [])] : undefined}
            externalNavigation={desktop ? [{
              id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard size={13} />,
              background: dashboardOverShader ? 'shader' : 'plain', onSelect: () => {},
              content: ({ openChat, active }) => <PersonalDashboard active={active} dataSource={usageDataSource} onOpenSession={openChat} onBackgroundChange={setDashboardOverShader} />,
            }, {
              id: 'terminal', label: 'Terminal', icon: <TerminalIcon size={13} />,
              rightPanel: true, onSelect: () => {},
              content: ({ active }) => <Suspense fallback={<div className="p-3 text-xs">Starting terminal…</div>}><DesktopTerminal active={active} /></Suspense>,
            }] : undefined}
            onBackgroundVisibilityChange={setBackgroundVisible}
            onWorkspaceToolsChange={desktop ? setWorkspaceTools : undefined}
          />
        </Suspense>
      ) : (
        isWslMissing(runtimeError)
          ? <WslSetup error={runtimeError ?? ''} onRetry={retryRuntime} />
          : <RuntimeUnavailable checking={false} onRetry={retryRuntime} error={runtimeError}
              actions={windowsWsl ? <Button variant="secondary" onClick={() => setEnvironmentOpen(true)}>Linux environment</Button> : undefined} />
      )}
    </div>
  )
}
