import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { forgetWslEnvironment, lastWslEnvironment, readWslEnvironment } from '../runtime/wslEnvironmentStatus'
import { Button, ContextSelect, FormMessage, Input, SegmentedControl, SettingsPage, SettingsRow, SettingsRows } from '@nebula/runtime-ui'
import { environmentChoice, firstDistro, launchMode, MANAGED, ownDistributions, sameWslEnvironment, type LaunchMode, type WslEnvironmentStatus } from '../wslEnvironment'

const userOf = (status: WslEnvironmentStatus | null) => status?.selection.mode === 'existing' ? status.selection.user ?? '' : ''
const MODES = [{ value: 'folder', label: 'Match the folder' }, { value: 'windows', label: 'Always Windows' }, { value: 'wsl', label: 'Always WSL' }] as const
const DESCRIPTIONS: Record<LaunchMode, string> = {
  folder: 'Sessions in Windows folders run in PowerShell, and those in WSL folders run in that distribution.',
  windows: 'Every session runs in PowerShell, also in WSL folders, which are slower to read from Windows. Sessions that run in WSL are hidden until you change this back.',
  wsl: 'Every session runs in Linux, also in Windows folders. Sessions that run on Windows are hidden until you change this back.',
}

/** Windows host UI only; shared by a runtime that cannot start and Settings, General. */
export function WslEnvironmentSettings({ onApplied, onClose, page = true }: {
  onApplied: () => Promise<void>
  onClose?: () => void
  /** Alone, or as a part of the General settings page. */
  page?: boolean
}) {
  const [first] = useState(lastWslEnvironment)
  const [status, setStatus] = useState(first)
  const [mode, setMode] = useState<LaunchMode>(first ? launchMode(first.selection) : 'folder')
  const [distro, setDistro] = useState(() => first ? firstDistro(first) : '')
  const [user, setUser] = useState(() => userOf(first))
  // Once something is chosen here, the answer no longer changes it.
  const touched = useRef(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    void readWslEnvironment().then(next => {
      if (!active) return
      setStatus(next)
      setError('')
      if (touched.current) return
      setMode(launchMode(next.selection))
      setDistro(firstDistro(next))
      setUser(userOf(next))
    }).catch(failure => { if (active) setError(String(failure)) })
    return () => { active = false }
  }, [attempt])
  const choice = environmentChoice(mode, distro, user)
  // Always WSL needs a distribution to run in.
  const none = Boolean(status) && mode === 'wsl' && !distro
  const unchanged = status && sameWslEnvironment(status.selection, choice)
  const apply = async () => {
    if (!confirming) { setConfirming(true); return }
    setBusy(true); setError('')
    try {
      await invoke('wsl_environment_save', { environment: choice })
      forgetWslEnvironment()
      await onApplied()
    } catch (failure) { setError(String(failure)); setConfirming(false) }
    finally { setBusy(false) }
  }
  const muted = 'mobile-secondary text-ui-sm leading-5 text-[var(--color-text-muted)]'
  const title = 'Where sessions run'
  const description = 'On Windows itself, or in Linux through WSL.'
  const content = <>
    {(status || !error) && <fieldset disabled={busy || !status} className={status ? 'min-w-0 disabled:opacity-60' : 'min-w-0'}><SettingsRows>
      <div className="space-y-3 py-3.5">
        <SegmentedControl ariaLabel="Where sessions run" options={MODES} value={mode} onValueChange={value => { touched.current = true; setMode(value); setConfirming(false) }} className={status ? undefined : 'invisible'} />
        <p className={muted}>{DESCRIPTIONS[mode]}</p>
      </div>
      {mode === 'wsl' && distro && <SettingsRow label="Distribution" description={distro === MANAGED ? 'Installed by an earlier version. It keeps working, but Nubols no longer updates it.' : 'Uses your tools, home folder and sign-ins there. Nubols never replaces it.'}>
        <div className="w-full sm:w-64"><ContextSelect value={distro} ariaLabel="WSL distribution" side="bottom" contentWidth="w-64"
          options={[...ownDistributions(status?.distributions ?? []).map(name => ({ value: name, label: name })), ...(status?.managed ? [{ value: MANAGED, label: 'Installed by Nubols' }] : [])]}
          onChange={value => { touched.current = true; setDistro(value); setConfirming(false) }} /></div>
      </SettingsRow>}
      {mode === 'wsl' && distro && distro !== MANAGED && <SettingsRow label="Linux user" htmlFor="wsl-user" description="Leave blank for the distribution’s default user.">
        <Input id="wsl-user" value={user} autoComplete="off" spellCheck={false} placeholder="Default user" className="sm:w-64" onChange={event => { touched.current = true; setUser(event.target.value); setConfirming(false) }} />
      </SettingsRow>}
    </SettingsRows></fieldset>}
    <div className="space-y-4">
      <p className={muted}>Windows and each distribution keep their own settings and sign-ins. Nothing is copied or deleted when you switch. Sandbox mode works only in WSL.</p>
      {none && <FormMessage role="status">No WSL distribution is installed. Run <code>wsl --install</code> in PowerShell, then open this page again.</FormMessage>}
      {status?.warning && mode === 'wsl' && !none && <FormMessage role="status">{status.warning}</FormMessage>}
      {error && <FormMessage tone="danger" role="alert">{error}</FormMessage>}
      {confirming && <FormMessage tone="warning" role="alert">Switching stops the current Agent, running tasks, terminals and setup jobs. Your files remain. Continue?</FormMessage>}
      <div className="flex flex-wrap justify-end gap-2">
        {onClose && !confirming && <Button size="small" variant="secondary" disabled={busy} onClick={onClose}>Back</Button>}
        {confirming && <Button size="small" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>}
        {status ? <Button size="small" variant="primary" disabled={busy || none || Boolean(unchanged)} onClick={() => { void apply() }}>
          {busy ? 'Checking and switching…' : confirming ? 'Stop work and switch' : 'Apply'}
        </Button> : <Button size="small" variant="secondary" disabled={!error} onClick={() => setAttempt(value => value + 1)}>{error ? 'Retry' : 'Loading…'}</Button>}
      </div>
    </div>
  </>
  return page ? <SettingsPage title={title} description={description}>{content}</SettingsPage>
    : <SettingsRows title={title} description={description}><div className="space-y-4">{content}</div></SettingsRows>
}
