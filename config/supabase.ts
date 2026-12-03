import { Buffer } from 'node:buffer'

export type SupabaseClientConfig = { url: string; publishableKey: string }

function isPublicKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true
  // Keep support for existing local and hosted projects using the legacy anon JWT.
  const jwt = /^[\w-]+\.([\w-]+)\.[\w-]+$/.exec(key)
  if (!jwt) return false
  try {
    return JSON.parse(Buffer.from(jwt[1], 'base64url').toString('utf8'))?.role === 'anon'
  } catch {
    return false
  }
}

function parseUrl(value: string, allowLocal: boolean): URL | undefined {
  try {
    const url = new URL(value)
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return
    if (url.protocol === 'https:' && !url.port && /^[a-z0-9-]+\.supabase\.co$/i.test(url.hostname)) return url
    if (allowLocal && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url
  } catch {
    return
  }
}

export function resolveSupabaseConfig(file: unknown, env: Record<string, string | undefined>): SupabaseClientConfig | null {
  if (!file || typeof file !== 'object' || !('url' in file) || !('publishableKey' in file) ||
      Object.keys(file).length !== 2 || typeof file.url !== 'string' || typeof file.publishableKey !== 'string') {
    throw new Error('supabase.client.json must contain exactly two string fields: url and publishableKey.')
  }

  const fromFile = Boolean(file.url.trim() || file.publishableKey.trim())
  const url = (fromFile ? file.url : env.VITE_SUPABASE_URL ?? '').trim()
  const publishableKey = (fromFile ? file.publishableKey : env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim()
  if (!url && !publishableKey) return null

  const source = fromFile ? 'supabase.client.json' : 'VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY'
  const parsed = parseUrl(url, !fromFile)
  if (!parsed || !isPublicKey(publishableKey) || (fromFile && !publishableKey.startsWith('sb_publishable_'))) {
    throw new Error(`${source} requires a Supabase project URL and public client key. Use a key beginning with sb_publishable_ in the JSON file.`)
  }

  return { url: parsed.origin, publishableKey }
}
