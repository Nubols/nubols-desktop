/** Only provider-generated HTTPS authorization links can launch a browser automatically. */
export function claudeAuthorizationUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    if (!['claude.ai', 'console.anthropic.com', 'platform.claude.com'].includes(url.hostname)) return null
    if (url.pathname !== '/oauth/authorize') return null
    return url.href
  } catch { return null }
}

export function createClaudeLinkReader(onUrl: (url: string, first: boolean) => void) {
  const decoder = new TextDecoder()
  let pending = ''
  const seen = new Set<string>()
  return (bytes: Uint8Array) => {
    // eslint-disable-next-line no-control-regex -- Strip ANSI controls from actual PTY bytes.
    pending = (pending + decoder.decode(bytes, { stream: true })).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(-16384)
    const end = pending.lastIndexOf('\n')
    if (end < 0) return
    const lines = pending.slice(0, end + 1)
    pending = pending.slice(end + 1)
    // A clickable link (OSC 8) carries its address beside the text it shows: read the address once.
    // eslint-disable-next-line no-control-regex -- Matches the escape codes themselves.
    const text = lines.replace(/\x1b\]8;[^;]*;([^\x07\x1b]+)(?:\x07|\x1b\\)[^]*?\x1b\]8;;(?:\x07|\x1b\\)/g, ' $1 ')
    // eslint-disable-next-line no-control-regex -- A control byte ends a URL in terminal output.
    for (const match of text.matchAll(/https:\/\/[^\s<>"'\x00-\x1f\x7f]+/g)) {
      const url = claudeAuthorizationUrl(match[0])
      if (!url || seen.has(url) || seen.size >= 64) continue
      seen.add(url)
      onUrl(url, seen.size === 1)
    }
  }
}
