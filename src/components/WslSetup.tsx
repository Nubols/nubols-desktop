import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@nebula/runtime-ui'
import { RefreshCw } from 'lucide-react'

import { WSL_MISSING_PREFIX } from '../wslStatus'

/**
 * Shown on Windows when WSL is not installed. One button runs
 * `wsl --install --no-distribution` (one administrator prompt); Nubols brings
 * its own Linux image and sets it up on the next start.
 */
export function WslSetup({ error, onRetry, onChoose }: { error: string; onRetry: () => void; onChoose: () => void }) {
  const [state, setState] = useState<'idle' | 'installing' | 'installed' | 'failed'>('idle')
  const [message, setMessage] = useState('')
  const install = async () => {
    setState('installing')
    try {
      await invoke('install_wsl')
      setState('installed')
    } catch (failure) {
      setMessage(String(failure))
      setState('failed')
    }
  }
  return (
    <div className="relative z-[2] flex h-[var(--runtime-viewport-height,100dvh)] w-full items-center justify-center px-6">
      <div className="w-full max-w-[var(--content-width-narrow)] rounded-[var(--radius-surface)] bg-[var(--color-surface-glass)] p-4 shadow-[var(--shadow-surface)] backdrop-blur-[var(--blur-overlay)]">
        <h1 className="text-lg font-medium text-white/90">Set up Windows Subsystem for Linux</h1>
        <p className="mt-2 text-[13px] leading-6 text-white/55">{error.slice(WSL_MISSING_PREFIX.length)}</p>
        <p className="mt-2 text-[13px] leading-6 text-white/45">
          {state === 'installed'
            ? 'WSL is installed. If Windows asked you to restart, restart now and open Nubols again; otherwise continue.'
            : 'Install it once. Windows asks for administrator approval, and may need a restart. Nubols then sets up its own Linux environment automatically.'}
        </p>
        {state === 'failed' && <p role="alert" className="mt-2 text-[13px] leading-6 text-[var(--color-status-danger,#f87171)]">{message}</p>}
        <div className="mt-5 flex gap-2">
          {state !== 'installed' && (
            <Button variant="primary" onClick={() => { void install() }} disabled={state === 'installing'}>
              {state === 'installing' ? 'Installing…' : 'Install WSL'}
            </Button>
          )}
          <Button variant={state === 'installed' ? 'primary' : 'secondary'} onClick={onRetry} disabled={state === 'installing'}>
            <RefreshCw size={13} />
            Continue
          </Button>
          <Button variant="secondary" onClick={onChoose} disabled={state === 'installing'}>Run without WSL</Button>
        </div>
      </div>
    </div>
  )
}
