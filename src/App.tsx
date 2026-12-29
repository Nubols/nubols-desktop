import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Machines } from './components/Machines'
import { configureHost, machinePreferences, machineProviderServices, setHostTransport } from './runtime/host'
import { runtimeKey, cloudAccount, cloudEnded, cloudName, rememberOpen, rememberShown, remoteTransport, shownMachines, restoreRuntimes, shareComputer, syncSharedComputer, type Remote } from './runtime/remote'
import { beginCloudLoginInBrowser, cloudLoginEnded, onCloudLoginConnected } from './runtime/cloudLogin'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { DesktopTitleBar } from './components/layout/DesktopTitleBar'
import { CONNECT_GROUP, NebulaBackground, PersonalDashboard, windowChromeStyle } from '@nebula/runtime-ui'
import { desktopWindowChrome } from './windowChrome'
import { WslSetup } from './components/WslSetup'
import { RemoteAccess } from './components/RemoteAccess'
import { WslEnvironmentSettings } from './components/WslEnvironmentSettings'
import { preloadWslEnvironment } from './runtime/wslEnvironmentStatus'
import { WSL_SELECTION_REQUIRED } from './wslEnvironment'
import { Button } from '@nebula/runtime-ui'
import { UpdateNotice } from './components/UpdateNotice'
import { UpdatesDialog } from './components/UpdatesPanel'
import { isWslMissing } from './wslStatus'
import { RuntimeUnavailable, runtimeUsageDataSource } from '@nebula/runtime-ui'
import type { Connection } from './runtime/remote'
import type { AgentTerminalRequest } from '@nebula/runtime-ui'
import { createDeferredRuntimeTransport, createLocalRuntimeTransport, type RuntimeTransport } from '@nebula/runtime-ui/transport'
import { MachineIcon, readMachineLook, saveMachineLook, saveOwnLook, useMachineLooks, useOwnMachine, type RuntimeWorkspaceProps, type SettingsMachine } from '@nebula/runtime-ui'
import { Terminal as TerminalIcon, LayoutDashboard, RefreshCw, Monitor, Server } from 'lucide-react'
import { configureDesktopRuntime } from './runtime/desktopRuntime'

const WorkspaceApp = lazy(() => import('@nebula/runtime-ui').then(module => ({ default: module.RuntimeWorkspace })))
const DesktopTerminal = lazy(() => import('./components/workspace/DesktopTerminal').then(module => ({ default: module.DesktopTerminal })))
const runtimeBaseUrl = import.meta.env.VITE_NUBOLS_API_BASE?.replace(/\/$/, '') || '/api'

/** The runtime a window waits for: resolved once it can be asked. */
function startupGate() {
  let resolve!: (transport: RuntimeTransport) => void
  const promise = new Promise<RuntimeTransport>(done => { resolve = done })
  return { resolve, transport: createDeferredRuntimeTransport(promise) }
}

/** One gate per runtime and start, kept while the app runs: going back to a runtime waits for nothing and finds what it remembered. */
function startupGates() {
  const gates = new Map<string, ReturnType<typeof startupGate>>()
  return (key: string) => {
    const gate = gates.get(key) ?? startupGate()
    gates.set(key, gate)
    return gate
  }
}

interface AppProps {
  startupError?: string
  transport?: RuntimeTransport
  workspaceProps?: Pick<
    RuntimeWorkspaceProps,
    'initialView' | 'initialChat' | 'initialAgentBuilder' | 'initialDeleteChat' | 'initialSettingsSection' | 'enableWelcome'
  >
}

/** What this app keeps for it is stored under this. */
const hostKey = (item: Connection) => JSON.stringify([item.address, item.workspace])

/** As in Settings, Machines. */
const lookOf = (item: Connection) => readMachineLook(machinePreferences(hostKey(item)))
const remoteIcon = (item: Connection) => <MachineIcon look={lookOf(item)} fallback={item.address === cloudName ? 'cloud' : 'server'} />

export default function App({ transport: suppliedTransport, workspaceProps, startupError }: AppProps) {
  const desktop = isTauri() || '__TAURI_INTERNALS__' in globalThis
  const [remote, setRemote] = useState<Remote | null>(null)
  const [connected, setConnected] = useState<Remote[]>([])
  // Until the runtimes open at the last quit are back, their list is not rewritten.
  const [restored, setRestored] = useState<{ unreachable: string[] } | null>(desktop ? null : { unreachable: [] })
  // Those that come back by themselves are listed while they do.
  const [returning] = useState(() => desktop ? shownMachines().map(item => ({ ...item, gate: startupGate() })) : [])
  const [selectedChat, setSelectedChat] = useState<string | null>(null)
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null)
  const [settingsRequest, setSettingsRequest] = useState<{ section: string; machine?: string } | null>(null)
  const chrome = desktopWindowChrome()
  const windows = desktop && navigator.userAgent.includes('Windows')
  const windowsWsl = windows && !remote
  // Only while the runtime cannot start: Settings, which has the same form, needs it running.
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
  const availability = runtimeError ? 'unavailable' : runtimeState
  const choosingEnvironment = windowsWsl && (needsEnvironment || (environmentOpen && availability === 'unavailable'))
  // The tools panel belongs to the workspace, which is not there without a runtime.
  const shownTools = availability === 'unavailable' || choosingEnvironment ? null : workspaceTools
  const localTransport = useMemo(
    () => desktopTransport ?? suppliedTransport ?? createLocalRuntimeTransport({ origin: runtimeBaseUrl }),
    [desktopTransport, suppliedTransport],
  )
  // This computer, by the name and icon it has; the app is always on it.
  const own = useOwnMachine(desktopTransport)
  const looks = useMachineLooks()
  const here = useMemo(() => ({ label: own.name || 'Local', icon: <MachineIcon look={own} fallback="laptop" /> }), [own])
  const runtimes = useMemo(() => {
    void looks // the icons below are read again
    return [
    ...(desktopTransport || suppliedTransport ? [{ id: 'local', ...here, transport: localTransport }] : []),
    ...connected.map(item => ({ id: runtimeKey(item), label: item.name, icon: remoteIcon(item), transport: remoteTransport(item.id) })),
    ...(restored ? [] : returning.filter(item => !connected.some(other => other.name === item.name))
      .map(item => ({ id: runtimeKey(item), label: item.name, icon: remoteIcon(item), transport: item.gate.transport, pending: true }))),
  ]
  }, [connected, restored, returning, desktopTransport, suppliedTransport, localTransport, here, looks])
  const localServices = useMemo(() => machineProviderServices(null, localTransport), [localTransport])
  const remoteMachines = useMemo(() => new Map(connected.map(item => {
    const transport = remoteTransport(item.id), key = hostKey(item)
    return [item.id, { transport, preferences: machinePreferences(key), providerHostServices: machineProviderServices(key, transport) }]
  })), [connected])
  const transport = useMemo(() => remote ? remoteTransport(remote.id) : localTransport, [remote, localTransport])
  // The workspace mounts at once on a transport that waits for the runtime,
  // so it shows its own loading skeletons while Nubols starts, then fills in.
  // Each runtime, and each retry after a failed start, gets its own gate.
  const [startAttempt, setStartAttempt] = useState(0)
  const startupKey = `${remote?.id ?? 'local'}:${startAttempt}`
  const [gateFor] = useState(startupGates)
  const startup = useMemo(() => remote ? { transport: remoteTransport(remote.id), resolve: () => {} } : gateFor(startupKey), [gateFor, startupKey, remote])
  useEffect(() => { setHostTransport(startup.transport) }, [startup])
  // Connecting already checked another runtime, so it is asked at once; the
  // check below still finds one that has gone away since.
  useEffect(() => { if (remote || (runtimeState === 'ready' && !runtimeError)) startup.resolve(transport) }, [remote, runtimeState, runtimeError, transport, startup])
  const usageDataSource = useMemo(() => runtimeUsageDataSource(startup.transport, remote ? 'desktop:' + remote.id : 'desktop:local'), [startup, remote])

  useEffect(() => {
    if (!desktop || suppliedTransport || remote || desktopTransport) return
    let cancelled = false
    void configureDesktopRuntime().then(next => {
      if (!cancelled) setDesktopTransport(next)
    }).catch(error => {
      if (!cancelled) { setRuntimeError(String(error)); setRuntimeState('unavailable') }
    })
    return () => { cancelled = true }
  }, [desktop, suppliedTransport, remote, desktopTransport])

  useEffect(() => {
    if (runtimeError) return
    if (desktop && !remote && !desktopTransport && !suppliedTransport) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort('timeout'), remote ? 15000 : 3500)
    void transport.request('/health', { signal: controller.signal })
      .then(response => { if (!controller.signal.aborted) setRuntimeState(response.ok ? 'ready' : 'unavailable') })
      .catch(() => { if (!controller.signal.aborted || controller.signal.reason === 'timeout') setRuntimeState('unavailable') })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [transport, checkAttempt, runtimeError, desktop, desktopTransport, suppliedTransport, remote])

  const retryRuntime = useCallback(async () => {
    setRuntimeState('checking')
    setStartAttempt(attempt => attempt + 1)
    setSettingsRequest(null)
    if (desktop && !remote) {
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
  }, [desktop, remote])

  const environmentApplied = useCallback(async () => {
    // Changed while another machine is in use: that one goes on.
    if (remote) return setDesktopTransport(await configureDesktopRuntime())
    setEnvironmentOpen(false)
    setRuntimeError(undefined)
    setDesktopTransport(null)
    await retryRuntime()
  }, [remote, retryRuntime, setEnvironmentOpen, setRuntimeError, setDesktopTransport])

  const switchRuntime = useCallback((next: Remote | null, chat: string | null = null, folder: string | null = null) => {
    setRuntimeError(undefined)
    setRuntimeState('checking')
    setWorkspaceTools(null)
    // The workspace remounts for the new runtime: a kept Settings request
    // would open Settings again there.
    setSettingsRequest(null)
    setEnvironmentOpen(false)
    configureHost(next ? hostKey(next) : null)
    if (next) setConnected(items => items.some(item => item.id === next.id) ? items : [...items, next])
    setSelectedChat(chat)
    setSelectedFolder(folder)
    setRemote(next)
  }, [setWorkspaceTools, setEnvironmentOpen])

  useEffect(() => {
    if (!desktop) return
    let live = true
    void restoreRuntimes().then(({ remotes, unreachable }) => {
      for (const item of remotes) returning.find(other => other.name === item.name)?.gate.resolve(remoteTransport(item.id))
      if (!live) return
      setConnected(items => [...items, ...remotes.filter(item => !items.some(other => other.name === item.name))])
      setRestored({ unreachable })
    })
    return () => { live = false }
  }, [desktop, returning])
  useEffect(() => { if (desktop && restored) { rememberOpen(connected, restored.unreachable); rememberShown(connected) } }, [desktop, connected, restored])

  // What Settings shows, for it to stay there when the workspace changes under it.
  const settingsShown = useRef<{ section: string; machine?: string } | null>(null)
  const settingsShownChanged = useCallback((at: typeof settingsShown.current) => { settingsShown.current = at }, [])
  // An approved Cloud sign-in switches to it, whatever is open.
  useEffect(() => {
    onCloudLoginConnected(remote => {
      const shown = settingsShown.current
      switchRuntime(remote)
      if (shown) setSettingsRequest(shown)
    })
    return () => onCloudLoginConnected(null)
  }, [switchRuntime])

  const cloudId = connected.find(item => item.address === cloudName)?.id
  // Settings, Machines names the account at once.
  useEffect(() => { if (cloudId) void cloudAccount(cloudId) }, [cloudId])
  // The account keeps the address; this corrects it after a new sign-in or a renamed computer.
  useEffect(() => { if (desktop && cloudId) void syncSharedComputer().catch(() => { /* Remote controls says why */ }) }, [desktop, cloudId])
  // Removing this computer on the website ends its sign-in: noticed on coming back to the app.
  const cloudCurrent = Boolean(cloudId) && remote?.id === cloudId
  useEffect(() => {
    if (!desktop || !cloudId) return
    let live = true
    const check = () => void cloudEnded(cloudId).then(ended => {
      if (!ended || !live) return
      cloudLoginEnded()
      setConnected(items => items.filter(item => item.id !== cloudId))
      if (!cloudCurrent) return
      switchRuntime(null)
      setSettingsRequest({ section: 'machines' })
    })
    window.addEventListener('focus', check)
    return () => { live = false; window.removeEventListener('focus', check) }
  }, [desktop, cloudId, cloudCurrent, switchRuntime])
  const phoneAccount = useMemo(() => desktop ? { signedIn: Boolean(cloudId), share: shareComputer } : undefined, [desktop, cloudId])

  // The sidebar's + opens Machines at Add machine, that once.
  const [machinesOpening, setMachinesOpening] = useState({ times: 0, add: false })
  const machinesOpened = useCallback(() => { setMachinesOpening(({ times }) => ({ times, add: false })) }, [setMachinesOpening])

  // Settings shows the code and waits; the browser opens where it is approved.
  function logIntoCloud() {
    void beginCloudLoginInBrowser()
    setSettingsRequest({ section: 'machines' })
  }

  async function disconnect(item: Remote) {
    await invoke('disconnect_remote', { id: item.id })
    setConnected(items => items.filter(other => other.id !== item.id))
    if (item.id === remote?.id) switchInSettings(null)
  }

  // Chosen in Settings, which stays open on the machine that is now in use.
  function switchInSettings(next: Remote | null) {
    switchRuntime(next)
    setSettingsRequest({ section: 'machines' })
  }

  // Settings shows any of them, whichever is in use.
  const machines: SettingsMachine[] = [{
    id: 'local', ...here, look: own, onLook: look => saveOwnLook(look, localTransport), environment: 'local', transport: remote ? localTransport : startup.transport,
    preferences: machinePreferences(null), providerHostServices: localServices,
    preload: windows ? preloadWslEnvironment : undefined,
    general: windows ? <WslEnvironmentSettings page={false} onApplied={environmentApplied} /> : undefined,
  }, ...connected.map((item): SettingsMachine => ({
    id: runtimeKey(item), label: item.name, icon: remoteIcon(item), environment: 'remote', ...remoteMachines.get(item.id)!,
    look: lookOf(item), onLook: look => saveMachineLook(machinePreferences(hostKey(item)), look),
    remoteControls: <RemoteAccess item={item} onRemove={() => disconnect(item)} />,
  }))]

  return (
    <div className="contents" style={desktop ? windowChromeStyle(chrome, { extraRightControls: shownTools ? 1 : 0 }) : undefined}>
      {desktop && <DesktopTitleBar chrome={chrome} workspaceTools={shownTools} dragRegion={choosingEnvironment || availability === 'unavailable'} />}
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
        <Suspense fallback={<div className="relative z-[2] h-[var(--runtime-viewport-height,100dvh)] w-full bg-transparent">
          {/* The workspace brings its own drag regions once it has loaded. */}
          {desktop && <div data-tauri-drag-region className="h-9" />}
        </div>}>
          <WorkspaceApp
            key={startupKey}
            environment={remote ? 'remote' : 'local'}
            additionalSettingsSections={desktop ? [{
              id: 'machines', label: 'Machines', accountMenuLabel: 'Machines', group: CONNECT_GROUP, icon: <Server size={15} />,
              content: <Machines key={machinesOpening.times} here={here} iconOf={remoteIcon} connected={connected} disconnect={disconnect} current={remote} onSwitch={switchInSettings} add={machinesOpening.add} onOpened={machinesOpened} />,
            }] : undefined}
            settingsRequest={settingsRequest}
            onSettingsShown={settingsShownChanged}
            enableWelcome={desktop && !remote}
            phoneAccount={phoneAccount}
            onCloudLogin={desktop && !cloudId ? logIntoCloud : undefined}
            initialChat={selectedChat}
            initialFolder={selectedFolder}
            runtimeDirectory={desktop ? {
              id: remote ? runtimeKey(remote) : 'local',
              label: remote?.name ?? here.label,
              icon: remote ? remoteIcon(remote) : here.icon,
              device: here,
              // Fixed order: switching runtime does not move them in the sidebar.
              order: runtimes.map(item => item.id),
              manage: () => setSettingsRequest({ section: 'machines' }),
              add: () => { setMachinesOpening(({ times }) => ({ times: times + 1, add: true })); setSettingsRequest({ section: 'machines' }) },
              select: id => {
                if (id === 'local') return switchRuntime(null)
                const owner = connected.find(item => runtimeKey(item) === id)
                if (owner) switchRuntime(owner)
              },
              startIn: (id, folder) => {
                if (id === 'local') return switchRuntime(null, null, folder)
                const owner = connected.find(item => runtimeKey(item) === id)
                if (owner) switchRuntime(owner, null, folder)
              },
              machines,
              peers: runtimes.filter(item => item.id !== (remote ? runtimeKey(remote) : 'local')),
              open: (id, chat) => {
                if (id === 'local') return switchRuntime(null, chat)
                const owner = connected.find(item => runtimeKey(item) === id)
                if (owner) switchRuntime(owner, chat)
              },
            } : undefined}
            {...workspaceProps}
            transport={startup.transport}
            identityMenuItems={desktop ? [{ label: 'Updates', icon: <RefreshCw size={14} />, onSelect: () => setUpdatesOpen(true) }, ...(windows ? [{ label: 'Linux environment', icon: <Monitor size={14} />, onSelect: () => setSettingsRequest({ section: 'general', machine: 'local' }) }] : [])] : undefined}
            externalNavigation={desktop ? [{
              id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard size={13} />,
              background: dashboardOverShader ? 'shader' : 'plain', onSelect: () => {},
              content: ({ openChat, active }) => <PersonalDashboard active={active} dataSource={usageDataSource} onOpenSession={openChat} onBackgroundChange={setDashboardOverShader} />,
            }, {
              // On another runtime its shells run there, through the Runtime API.
              id: 'terminal', label: 'Terminal', icon: <TerminalIcon size={13} />,
              rightPanel: true, onSelect: () => {},
              content: ({ active, agentTerminal }: { active: boolean; agentTerminal?: AgentTerminalRequest | null }) => <Suspense fallback={null}><DesktopTerminal active={active} agentTerminal={agentTerminal} remote={Boolean(remote)} /></Suspense>,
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
