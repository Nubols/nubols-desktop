import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { forgetWslEnvironment, lastWslEnvironment, readWslEnvironment } from '../runtime/wslEnvironmentStatus'
import { Button, ContextSelect, FormMessage, Input, SettingsPage, SettingsRow, SettingsRows } from '@nebula/runtime-ui'
import { environmentChoice, sameWslEnvironment, type WslEnvironmentStatus } from '../wslEnvironment'

const existingOf = (status: WslEnvironmentStatus | null) => status?.selection?.mode === 'existing' ? status.selection : null
const distroOf = (status: WslEnvironmentStatus | null) => existingOf(status)?.distro ?? status?.distributions.find(name => name === 'Ubuntu') ?? status?.distributions[0] ?? ''

/** Windows host UI only; shared by first launch and Settings, General. */
export function WslEnvironmentSettings({ onApplied, onClose, page = true }: {
  onApplied: () => Promise<void>
  onClose?: () => void
  /** Alone, or as a part of the General settings page. */
  page?: boolean
}) {
  const [first] = useState(lastWslEnvironment)
  const [status, setStatus] = useState(first)
  const [mode, setMode] = useState<'managed' | 'existing'>(first?.selection?.mode ?? 'managed')
  const [distro, setDistro] = useState(() => distroOf(first))
  const [user, setUser] = useState(() => existingOf(first)?.user ?? '')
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
      setMode(next.selection?.mode ?? 'managed')
      setDistro(distroOf(next))
      setUser(existingOf(next)?.user ?? '')
    }).catch(failure => { if (active) setError(String(failure)) })
    return () => { active = false }
  }, [attempt])
  const choice = environmentChoice(mode, distro, user)
  const unchanged = status && sameWslEnvironment(status.selection, choice)
  const apply = async () => {
    if (status?.selection && !confirming) { setConfirming(true); return }
    setBusy(true); setError('')
    try {
      await invoke('wsl_environment_save', { environment: choice })
      forgetWslEnvironment()
      await onApplied()
    } catch (failure) { setError(String(failure)); setConfirming(false) }
    finally { setBusy(false) }
  }
  const muted = 'mobile-secondary text-ui-sm leading-5 text-[var(--color-text-muted)]'
  const title = 'Linux environment'
  const description = 'Where Nubols runs on Windows. Only the environment managed by Nubols is tested and supported.'
  const content = <>
    {(status || !error) && <fieldset disabled={busy || !status} className={status ? 'min-w-0 disabled:opacity-60' : 'min-w-0'}><SettingsRows>
      <SettingsRow label="Environment" description={mode === 'managed'
        ? 'Nubols prepares and maintains its own WSL 2 distribution. Your workspace and managed Claude installation stay outside its virtual disk.'
        : 'Use your own Linux tools, home directory and provider sign-ins. Compatibility is not guaranteed. Nubols checks basic requirements and never replaces or unregisters this distribution.'}>
        <div className={status ? 'w-full sm:w-64' : 'invisible w-full sm:w-64'}><ContextSelect value={mode} ariaLabel="Linux environment" side="bottom" contentWidth="w-64"
          options={[{ value: 'managed', label: 'Managed by Nubols' }, { value: 'existing', label: 'Existing WSL distribution' }]}
          onChange={value => { touched.current = true; setMode(value); setConfirming(false) }} /></div>
      </SettingsRow>
      {mode === 'existing' && <>
        {status?.distributions.length ? <SettingsRow label="WSL distribution">
          <div className="w-full sm:w-64"><ContextSelect value={distro} ariaLabel="WSL distribution" side="bottom" contentWidth="w-64" options={status.distributions.map(name => ({ value: name, label: name }))}
            onChange={value => { touched.current = true; setDistro(value); setConfirming(false) }} /></div>
        </SettingsRow> : <p role="status" className={`${muted} py-3.5`}>No installed distributions found. Install a WSL 2 distribution or choose Managed by Nubols.</p>}
        <SettingsRow label="Linux user" htmlFor="wsl-user" description="Leave blank to use this distribution’s default user. Existing tools and sign-ins belong to the selected Linux user.">
          <Input id="wsl-user" value={user} autoComplete="off" spellCheck={false} placeholder="Default user" className="sm:w-64" onChange={event => { touched.current = true; setUser(event.target.value); setConfirming(false) }} />
        </SettingsRow>
      </>}
    </SettingsRows></fieldset>}
    <div className="space-y-4">
      <p className={muted}>The Windows workspace stays in place. Linux tools and Claude sign-ins can differ between environments. Credentials are not copied.</p>
      {status?.warning && <FormMessage role="status">{status.warning}</FormMessage>}
      {error && <FormMessage tone="danger" role="alert">{error}</FormMessage>}
      {confirming && <FormMessage tone="warning" role="alert">Switching stops the current Agent, running tasks, terminals and setup jobs. Your files remain. Continue?</FormMessage>}
      <div className="flex flex-wrap justify-end gap-2">
        {onClose && !confirming && <Button size="small" variant="secondary" disabled={busy} onClick={onClose}>Back</Button>}
        {confirming && <Button size="small" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>}
        {status ? <Button size="small" variant="primary" disabled={busy || Boolean(unchanged) || (mode === 'existing' && !distro)} onClick={() => { void apply() }}>
          {busy ? 'Checking and switching…' : confirming ? 'Stop work and switch' : status.selection ? 'Apply' : 'Continue'}
        </Button> : <Button size="small" variant="secondary" disabled={!error} onClick={() => setAttempt(value => value + 1)}>{error ? 'Retry' : 'Loading…'}</Button>}
      </div>
    </div>
  </>
  return page ? <SettingsPage title={title} description={description}>{content}</SettingsPage>
    : <SettingsRows title={title} description={description}><div className="space-y-4">{content}</div></SettingsRows>
}
