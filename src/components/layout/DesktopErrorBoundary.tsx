import { Component, type ReactNode } from 'react'
import { AppErrorBoundary } from '@nebula/runtime-ui'
import { DesktopTitleBar } from './DesktopTitleBar'
import { desktopWindowChrome } from '../../windowChrome'

function Failed({ error }: { error: Error }): ReactNode {
  throw error
}

/**
 * The shared crash screen, with the window's own buttons. The app draws the
 * title bar, so when it fails the window could not be moved or closed.
 */
export class DesktopErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <>
        <DesktopTitleBar plain chrome={desktopWindowChrome()} />
        <AppErrorBoundary><Failed error={this.state.error} /></AppErrorBoundary>
      </>
    )
  }
}
