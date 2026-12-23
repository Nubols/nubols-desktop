import { defineConfig, type Plugin, type UserConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'node:url'
import { spawn, type ChildProcess } from 'node:child_process'

const configDir = fileURLToPath(new URL('.', import.meta.url))
const defaultRuntimeOrigin = process.env.NUBOLS_RUNTIME_ORIGIN?.replace(/\/$/, '') || 'http://127.0.0.1:7777'

let ownedRuntime: ChildProcess | null = null
let ownedOrigin = ''

function readNebulaToken() {
  const configuredToken = process.env.NUBOLS_HTTP_TOKEN?.trim()
  if (configuredToken) return configuredToken

  try {
    return readFileSync(path.join(homedir(), '.nubols', 'http-token'), 'utf8').trim()
  } catch {
    return ''
  }
}

type RuntimeState = 'usable' | 'foreign' | 'down'

// A runtime is usable only if our token is accepted: /health answers without
// one, so another app's runtime on the same port (Nubols Desktop's, say) would
// look healthy and then refuse every request.
async function probeRuntime(origin: string): Promise<RuntimeState> {
  const token = readNebulaToken()
  try {
    const response = await fetch(`${origin}/agents`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: AbortSignal.timeout(750),
    })
    if (response.ok) return 'usable'
    return response.status === 401 || response.status === 403 ? 'foreign' : 'down'
  } catch {
    return 'down'
  }
}

function resolveRuntimeCommand() {
  const configured = process.env.NUBOLS_BIN?.trim()
  if (configured) return configured

  const siblingBinary = path.resolve(configDir, '../nubols-agent/nubols')
  return existsSync(siblingBinary) ? siblingBinary : 'nubols'
}

function resolveRuntimeWorkspace(command: string) {
  const configured = process.env.NUBOLS_WORKSPACE?.trim()
  if (configured) return path.resolve(configured)
  return path.isAbsolute(command) ? path.dirname(command) : process.cwd()
}

async function freePort(): Promise<number> {
  const { createServer } = await import('node:net')
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

/** The origin of a runtime this server can use, starting one when needed. */
async function ensureRuntime(): Promise<string> {
  // Vite reloads this config when it changes; keep the runtime already started.
  if (ownedRuntime && ownedRuntime.exitCode === null && await probeRuntime(ownedOrigin) === 'usable') return ownedOrigin
  const state = await probeRuntime(defaultRuntimeOrigin)
  if (state === 'usable') {
    console.info(`[nubols] using runtime at ${defaultRuntimeOrigin}`)
    return defaultRuntimeOrigin
  }
  // Another runtime holds the default port with a different token: run our
  // own next to it instead of failing every request.
  let origin = defaultRuntimeOrigin
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (state === 'foreign') {
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    env.NUBOLS_HTTP_PORT = String(port)
    console.info(`[nubols] the runtime at ${defaultRuntimeOrigin} belongs to another app; starting one on port ${port}`)
  }

  const command = resolveRuntimeCommand()
  const workspace = resolveRuntimeWorkspace(command)
  const child = spawn(command, ['--serve'], {
    cwd: workspace,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })
  ownedRuntime = child
  // Stop it with the dev server however that ends (Ctrl+C, kill, restart).
  process.once('exit', stopOwnedRuntime)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => { stopOwnedRuntime(); process.exit(130) })

  let spawnErrorMessage = ''
  child.once('error', error => { spawnErrorMessage = error.message })

  const deadline = Date.now() + 7000
  while (Date.now() < deadline) {
    if (spawnErrorMessage) break
    if (child.exitCode !== null) break
    if (await probeRuntime(origin) === 'usable') {
      console.info(`[nubols] started ${command} --serve in ${workspace} (${origin})`)
      ownedOrigin = origin
      return origin
    }
    await new Promise(resolve => setTimeout(resolve, 150))
  }

  ownedRuntime = null
  if (child.exitCode === null) child.kill('SIGTERM')
  const detail = spawnErrorMessage ? `: ${spawnErrorMessage}` : ''
  console.warn(`[nubols] could not start the local runtime${detail}`)
  return origin
}

function stopOwnedRuntime() {
  if (!ownedRuntime || ownedRuntime.exitCode !== null) return
  ownedRuntime.kill('SIGTERM')
  ownedRuntime = null
}

function runtimeLauncher() {
  const attach = (server: { httpServer?: { once: (event: string, listener: () => void) => void } | null }) => {
    server.httpServer?.once('close', stopOwnedRuntime)
  }

  return {
    name: 'nubols-runtime-launcher',
    configureServer: attach,
    configurePreviewServer: attach,
  }
}

// Live UI development: NUBOLS_UI_SOURCE=../nubols-frontend compiles the shared
// UI from its source (with hot reload) instead of the pinned package archive.
// Development servers only; builds always use the pinned archive.
const uiEntries: Record<string, string> = {
  '': 'src/runtime/index.ts',
  '/transport': 'src/runtime/transport.ts',
  '/testing': 'src/runtime/mockRuntime.ts',
  '/brand': 'src/components/ui/NebulaMark.tsx',
  '/shader': 'src/components/shader/NebulaBackground.tsx',
  '/theme': 'src/theme/theme.ts',
  '/code': 'src/components/ui/code-block.tsx',
  '/primitives': 'src/runtime/primitives.ts',
  '/workspace': 'src/runtime/workspace.ts',
  '/dashboard': 'src/dashboard/index.ts',
  '/styles.css': 'src/index.css',
}

function uiSourceRoot(command: string) {
  const configured = process.env.NUBOLS_UI_SOURCE?.trim()
  if (!configured || command !== 'serve') return null
  return path.resolve(configDir, configured)
}

function uiSourceAliases(command: string) {
  const root = uiSourceRoot(command)
  if (!root) return []
  if (!existsSync(path.join(root, 'src/runtime/index.ts'))) {
    throw new Error(`NUBOLS_UI_SOURCE=${root} is not a nubols-frontend checkout`)
  }
  console.info(`[nubols] shared UI from source: ${root}`)
  return Object.entries(uiEntries).map(([subpath, file]) => ({
    find: new RegExp(`^@nebula/runtime-ui${subpath.replace('.', '\\.')}$`),
    replacement: path.join(root, file),
  }))
}

// The host's stylesheet scans the pinned UI archive for its class names. With
// the UI from source it must scan that instead: a class only the source has
// would otherwise lose to the host's own copy of a class it overrides.
function uiSourceStyles(command: string): Plugin[] {
  const root = uiSourceRoot(command)
  if (!root) return []
  const host = path.join(configDir, 'src/index.css').replaceAll('\\', '/').toLowerCase()
  return [{
    name: 'nubols-ui-source-styles',
    enforce: 'pre',
    transform(code, id) {
      if (id.split('?')[0].toLowerCase() !== host) return
      return code.replace(/@source "[^"]*runtime-ui\/dist";/, `@source ${JSON.stringify(path.join(root, 'src').replaceAll('\\', '/'))};`)
    },
  }]
}

export default defineConfig(async ({ mode, command, isPreview }) => {
  const inspector = []
  if (command === 'serve' && !isPreview && process.env.NUBOLS_INSPECT_RAW_UI === '1') {
    const tool = new URL('../nubols-frontend/scripts/raw-ui-inspector-vite.mjs', import.meta.url)
    const { rawUiInspector } = await import(/* @vite-ignore */ tool.href)
    const source = uiSourceRoot(command)
    inspector.push(rawUiInspector([
      { name: 'nubols-desktop/src', path: path.join(configDir, 'src') },
      ...(source ? [{ name: 'nubols-frontend/src', path: path.join(source, 'src'), exclude: ['components/ui'] }] : []),
    ]))
  }
  // The browser preview talks to a local runtime through /api; Tauri builds do not.
  const runtimeOrigin = mode !== 'desktop' && (command === 'serve' || isPreview) ? await ensureRuntime() : defaultRuntimeOrigin
  return {
  resolve: {
    alias: uiSourceAliases(command),
    // One React for the host and the UI source (it has its own node_modules).
    dedupe: ['react', 'react-dom'],
  },
  plugins: [
    ...inspector,
    ...(mode === 'desktop' ? [] : [runtimeLauncher()]),
    react(),
    ...uiSourceStyles(command),
    tailwindcss(),
  ],
  server: {
    // Tauri polls http://127.0.0.1:5173/; bind IPv4 explicitly so Windows
    // doesn't leave Vite listening only on ::1 (localhost).
    host: mode === 'desktop' ? '127.0.0.1' : undefined,
    // Rust build output holds tens of thousands of folders; watching it makes
    // startup crawl. Neither it nor the frontend's dependencies are app source.
    watch: { ignored: ['**/src-tauri/target/**', '**/src-tauri/gen/**', '**/nubols-frontend/node_modules/**', '**/nubols-frontend/dist/**'] },
    // Source mode serves files from the frontend checkout too.
    fs: uiSourceRoot(command) ? { allow: [configDir, uiSourceRoot(command)!] } : undefined,
    proxy: {
      '/api': {
        target: runtimeOrigin,
        changeOrigin: false,
        rewrite: requestPath => requestPath.replace(/^\/api/, ''),
        configure: proxy => {
          proxy.on('proxyReq', proxyRequest => {
            const token = readNebulaToken()
            if (token) proxyRequest.setHeader('Authorization', `Bearer ${token}`)
          })
          proxy.on('proxyRes', (proxyResponse, _request, response) => {
            // SSE responses are intentionally long-lived. When a browser tab
            // changes chats or reloads, explicitly tear down the corresponding
            // upstream response instead of leaving a half-open proxy socket in
            // the Vite/Bun dev server until the next backend heartbeat.
            response.once('close', () => {
              if (!proxyResponse.complete) proxyResponse.destroy()
            })
          })
        },
      },
    },
  },
} satisfies UserConfig
})
