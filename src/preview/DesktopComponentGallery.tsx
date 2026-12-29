import { useState } from 'react'
import {
  Badge, Button, Card, ContextSelect, Field, Input, LinkButton, SegmentedControl, Switch,
} from '@nebula/runtime-ui/primitives'
import { setBorderPreference, useBorderPreference, useThemePreference } from '@nebula/runtime-ui/theme'

const themes = [
  { value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' },
] as const
const borderOptions = [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }] as const
const screens = [
  { value: 'workspace', label: 'Desktop workspace' },
  { value: 'session', label: 'Chat and composer' },
  { value: 'appearance', label: 'Settings · Appearance' },
  { value: 'providers', label: 'Settings · Providers' },
  { value: 'models', label: 'Settings · Sessions' },
  { value: 'general', label: 'Settings · General' },
  { value: 'workspace-settings', label: 'Settings · Workspace' },
  { value: 'agents', label: 'Agents' },
  { value: 'capabilities', label: 'Capabilities' },
  { value: 'approval', label: 'Tool approval' },
  { value: 'events', label: 'Chat events' },
  { value: 'dialog', label: 'Delete session confirmation' },
  { value: 'terminal', label: 'Terminal' },
  { value: 'terminal-exited', label: 'Terminal · exited' },
  { value: 'updates', label: 'Updates dialog' },
  { value: 'wsl', label: 'Windows Subsystem for Linux setup' },
]
const widths = [{ value: 'full', label: 'Full width' }, { value: '768', label: '768 px' }, { value: '375', label: '375 px' }]
const screenUrl = (value: string) => '/?desktop-gallery-screen=' + value

export default function DesktopComponentGallery() {
  const { preference: theme, setPreference: setTheme } = useThemePreference()
  const { preference: borders } = useBorderPreference()
  const [screen, setScreen] = useState('appearance')
  const [width, setWidth] = useState('full')
  const [colorTokens] = useState(() => Array.from(getComputedStyle(document.documentElement))
    .filter(token => token.startsWith('--color-')).sort())
  const href = screenUrl(screen)
  return (
    <main className="mx-auto max-w-[1520px] space-y-8 px-4 py-8 sm:px-8">
      <header className="space-y-4">
        <h1 className="text-3xl font-semibold">Desktop UI components</h1>
        <div className="grid max-w-sm grid-cols-2 gap-4">
          <SegmentedControl ariaLabel="Preview theme" options={themes} value={theme} onValueChange={setTheme} />
          <SegmentedControl ariaLabel="Preview borders" options={borderOptions} value={borders} onValueChange={setBorderPreference} />
        </div>
      </header>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Workspace screens</h2>
        <div className="flex flex-wrap gap-2">
          <div className="w-64 max-w-full"><ContextSelect ariaLabel="Desktop screen" options={screens} value={screen} onChange={setScreen} contentWidth="w-64 max-w-[calc(100vw-2rem)] max-h-72 overflow-y-auto" side="bottom" /></div>
          <div className="w-32"><ContextSelect ariaLabel="Screen width" options={widths} value={width} onChange={setWidth} side="bottom" /></div>
          <LinkButton href={href} target="_blank" rel="noopener">Open screen</LinkButton>
        </div>
        <iframe key={screen} src={href} title={screens.find(item => item.value === screen)?.label} className="mx-auto block h-[min(80vh,820px)] w-full rounded-[var(--radius-surface)] ring-1 ring-[var(--color-border-default)]" style={{ maxWidth: width === 'full' ? undefined : Number(width) }} />
      </section>
      <details className="space-y-3">
        <summary className="cursor-pointer text-lg font-semibold">Primitive reference</summary>
        <Card className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary">Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="danger">Danger</Button>
            <Button disabled>Disabled</Button>
            <Badge tone="success">Running</Badge>
            <Switch aria-label="Example switch" defaultChecked />
          </div>
          <Field label="Name"><Input placeholder="Example name" /></Field>
        </Card>
      </details>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Color variables</h2>
        <Card>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {colorTokens.map(token => (
              <li key={token} className="flex min-w-0 items-center gap-2">
                <span className="size-7 shrink-0 rounded border border-[var(--color-border-strong)]" style={{ backgroundColor: 'var(' + token + ')' }} />
                <code className="break-all text-xs">{token}</code>
              </li>
            ))}
          </ul>
        </Card>
      </section>
    </main>
  )
}
