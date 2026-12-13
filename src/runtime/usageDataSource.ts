import type { ChatSession, PersonalDashboardOverview, UsageDataSource, UsageSummary } from '@nebula/runtime-ui'
import type { RuntimeTransport } from '@nebula/runtime-ui/transport'

async function readJson<T>(response: Response): Promise<T> {
  if (response.status === 404) throw new Error('Update your Nubols runtime to use the personal dashboard.')
  if (!response.ok) throw new Error(`Could not load usage (HTTP ${response.status}).`)
  return response.json() as Promise<T>
}

export function localUsageDataSource(transport: RuntimeTransport, remote?: string): UsageDataSource {
  return {
    cacheKey: remote ? 'desktop:' + remote : 'desktop:local',
    async load(days, signal) {
      const personal = await readJson<UsageSummary>(await transport.request(`/usage?days=${days}`, { signal }))
      if (personal.scope !== 'local' || personal.rangeDays !== days) throw new Error('The runtime returned an incompatible usage summary.')
      return { personal }
    },
    async loadOverview(signal): Promise<PersonalDashboardOverview> {
      const [chats, models] = await Promise.all([
        transport.request('/chats', { signal }).then(readJson<{ chats: ChatSession[] }>),
        transport.request('/models', { signal }).then(readJson<{ providers?: { id: string; configured: boolean }[] }>),
      ])
      return {
        sessions: chats.chats.length,
        availableSessionIds: chats.chats.map(chat => chat.name),
        activeRuns: chats.chats.filter(chat => chat.run && ['running', 'needs_input', 'queued'].includes(chat.run.status)).length,
        connectedProviders: (models.providers ?? []).filter(provider => provider.configured).map(provider => provider.id),
      }
    },
    async clear() {
      await readJson(await transport.request('/usage', { method: 'DELETE' }))
    },
  }
}
