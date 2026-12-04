import { createClient } from 'npm:@supabase/supabase-js@2.120.0'
import { deliverInvitation, invitationEmail } from './email.ts'

const url = Deno.env.get('SUPABASE_URL')!
const anon = Deno.env.get('SUPABASE_ANON_KEY')!
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const origin = Deno.env.get('INVITE_APP_ORIGIN') ?? ''
const apiKey = Deno.env.get('RESEND_API_KEY') ?? ''
const from = Deno.env.get('INVITE_FROM_EMAIL') ?? ''
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isId = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value)

async function limitedJson(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) throw new Error('Missing body')
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return JSON.parse(body + decoder.decode())
      bytes += chunk.value.byteLength
      if (bytes > 4096) { await reader.cancel(); throw new Error('Large body') }
      body += decoder.decode(chunk.value, { stream: true })
    }
  } finally { reader.releaseLock() }
}

Deno.serve(async request => {
  const requestOrigin = request.headers.get('origin')
  const headers = {
    ...(requestOrigin && requestOrigin === origin ? { 'Access-Control-Allow-Origin': origin } : {}),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Cache-Control': 'no-store', Vary: 'Origin',
  }
  const reply = (status: number, value: unknown) => Response.json(value, { status, headers })
  if (requestOrigin && requestOrigin !== origin) return reply(403, { error: 'Origin is not enabled.' })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return reply(405, { error: 'Use POST.' })
  const authorization = request.headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return reply(401, { error: 'Sign in required.' })
  const caller = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } })
  const { data: { user } } = await caller.auth.getUser(authorization.slice(7))
  if (!user) return reply(401, { error: 'Sign in required.' })
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin) || !apiKey || !from) {
    return reply(503, { error: 'Invitation email delivery has not been configured.' })
  }
  let body
  try { body = await limitedJson(request) } catch { return reply(400, { error: 'Invalid invitation request.' }) }
  if (!body || !isId(body.room)) return reply(400, { error: 'Choose a space.' })
  const emails: unknown = body.emails ?? []
  const members: unknown = body.members ?? []
  const resend: unknown = body.resend
  if (!Array.isArray(emails) || !Array.isArray(members) || emails.length + members.length > 10 ||
      !emails.every(email => typeof email === 'string' && email.length <= 254) || !members.every(isId) ||
      (resend !== undefined && (!isId(resend) || emails.length + members.length))) {
    return reply(400, { error: 'Choose up to 10 email addresses or workspace members.' })
  }
  const targets = isId(resend) ? [{ resend_id: resend }] : [
    ...[...new Set<string>(emails.map(email => email.trim().toLowerCase()))].map(target_email => ({ target_email })),
    ...[...new Set<string>(members)].map(target_member => ({ target_member })),
  ]
  if (!targets.length) return reply(400, { error: 'Add at least one recipient.' })
  const results = []
  for (const target of targets) {
    const { data, error } = await service.rpc('prepare_space_email_invite', { actor: user.id, room: body.room, ...target })
    if (error?.code === '42501') return reply(403, { error: 'Space manager required.' })
    if (error || !data) {
      results.push({ status: 'request_failed' })
      continue
    }
    if (data.status !== 'ready') { results.push({ status: data.status }); continue }
    const delivered = await deliverInvitation(apiKey, from, data.email, data.generation,
      invitationEmail(origin, data.token, data.inviter, data.space_name))
    const update = await service.rpc('record_space_email_delivery', { invite: data.id, revision: data.generation, delivered })
    if (!delivered || update.error) console.warn(JSON.stringify({ event: 'space_invite_delivery', result: delivered ? 'status_update_failed' : 'send_failed' }))
    results.push({ status: delivered ? 'sent' : 'failed' })
  }
  return reply(200, { results })
})
