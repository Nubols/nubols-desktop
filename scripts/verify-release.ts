import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const root = resolve(import.meta.dir, '..')
const pin = JSON.parse(readFileSync(resolve(root, 'release/runtime.json'), 'utf8'))
if (!/^[a-f0-9]{40}$/.test(pin.agentRevision)) throw new Error('Pin a full agent revision')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const archive = `vendor/nebula-runtime-ui-${pin.uiVersion}.tgz`
if (pkg.dependencies['@nebula/runtime-ui'] !== `file:${archive}`) throw new Error('Release UI pin differs from the installed dependency')
const hash = createHash('sha256').update(readFileSync(resolve(root, archive))).digest('hex')
if (hash !== pin.uiSha256) throw new Error('Release UI archive integrity mismatch')
if (Bun.argv[2]) {
  const runtime = JSON.parse(readFileSync(resolve(Bun.argv[2]), 'utf8'))
  if (runtime.build.revision !== pin.agentRevision || runtime.build.dirty || runtime.api_version !== pin.runtimeApiVersion) throw new Error('Bundled runtime differs from its clean pinned release revision')
}
if (Bun.argv[3]) {
  const runtimeHash = createHash('sha256').update(readFileSync(resolve(Bun.argv[3]))).digest('hex')
  if (runtimeHash !== pin.runtimeSha256) throw new Error('Pinned runtime artifact integrity mismatch')
}
if (Bun.argv[4]) {
  const windowsHash = createHash('sha256').update(readFileSync(resolve(Bun.argv[4]))).digest('hex')
  if (windowsHash !== pin.windowsRuntimeSha256) throw new Error('Pinned Windows runtime artifact integrity mismatch')
}
console.log(`Verified desktop release: UI ${pin.uiVersion}, agent ${pin.agentRevision}`)
