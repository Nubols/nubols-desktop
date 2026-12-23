import { expect, mock, test } from 'bun:test'

const calls: string[] = []
let registered = () => {}
mock.module('@tauri-apps/api/core', () => ({
  Channel: class { onmessage = () => {} },
  invoke: (command: string) => {
    calls.push(command)
    return command === 'remote_request' ? new Promise<void>(resolve => { registered = resolve }) : Promise.resolve()
  },
}))

test('a request abandoned at once is cancelled only after the native side knows it', async () => {
  const { remoteTransport } = await import('../src/runtime/remote')
  const abort = new AbortController()
  const answer = remoteTransport('r').request('/runs/events', { signal: abort.signal }).catch((error: Error) => error.name)
  while (!calls.length) await Bun.sleep(1)
  abort.abort()
  expect(await answer).toBe('AbortError')
  await Bun.sleep(5)
  expect(calls).toEqual(['remote_request'])
  registered()
  await Bun.sleep(5)
  expect(calls).toEqual(['remote_request', 'cancel_remote'])
})
