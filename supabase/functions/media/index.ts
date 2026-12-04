import { createClient } from 'npm:@supabase/supabase-js@2.120.0'
import { validContent } from './file-validation.ts'

const url = Deno.env.get('SUPABASE_URL')!
const anon = Deno.env.get('SUPABASE_ANON_KEY')!
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const origins = new Set((Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map(origin => origin.trim()).filter(Boolean))

function logFailure(requestId: string, stage: string, error: { message?: string; code?: unknown; status?: unknown; statusCode?: unknown }) {
  const message = error.message?.toLowerCase() ?? ''
  const reason = message.includes('does not match an active upload reservation') ? 'reservation_unavailable'
    : message.includes('does not match its upload reservation') ? 'metadata_mismatch'
    : message.includes('upload access revoked') ? 'access_revoked'
    : message.includes('storage budget') ? 'quota'
    : message.includes('invalid avatar') ? 'invalid_avatar'
    : message.includes('commit could not be verified') ? 'commit_unverified'
    : /already exists|duplicate/.test(message) ? 'object_exists'
    : message.includes('database error') ? 'database_error'
    : 'other'
  const status = Number(error.statusCode ?? error.status)
  const code = typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code
    : /database error, code: ([0-9a-z]{5})\b/.exec(message)?.[1].toUpperCase()
  console.error(JSON.stringify({ event: 'media_upload_failed', requestId, stage, reason, code,
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined }))
}


Deno.serve(async request => {
  const origin = request.headers.get('origin')
  const headers = {
    ...(origin && origins.has(origin) ? { 'Access-Control-Allow-Origin': origin } : {}),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  }
  const reply = (status: number, value: object) => new Response(JSON.stringify(value), { status, headers })
  if (origin && !origins.has(origin)) return reply(403, { error: 'Origin is not enabled' })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return reply(405, { error: 'Use POST' })
  const authorization = request.headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return reply(401, { error: 'Sign in required' })
  const caller = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } })
  const { data: { user } } = await caller.auth.getUser(authorization.slice(7))
  if (!user) return reply(401, { error: 'Sign in required' })
  const { data: role } = await caller.rpc('membership')
  if (role !== 'member' && role !== 'admin') return reply(403, { error: 'Membership required' })
  const requestId = crypto.randomUUID()
  const maxRequest = 53_477_376
  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > maxRequest) return reply(413, { error: 'Request is too large' })
  try {
    if (!request.body) return reply(400, { error: 'Missing upload' })
    let received = 0
    const bounded = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength
        if (received > maxRequest) controller.error(new RangeError('Request is too large'))
        else controller.enqueue(chunk)
      },
    }))
    const parsed = new Response(bounded, { headers: { 'Content-Type': request.headers.get('content-type') ?? '' } })
    const form = await parsed.formData()
    const file = form.get('file')
    if (!(file instanceof File) || file.size < 1 || file.size > 52_428_800) return reply(400, { error: 'Invalid file or size' })
    const contents = new Uint8Array(await file.arrayBuffer())
    if (form.get('avatar') === '1') {
      if (contents.length > 131_072 || !validContent(contents, 'image/webp', file.name)) return reply(400, { error: 'Invalid avatar' })
      const { data: oldProfile, error: profileError } = await caller.from('profiles').select('avatar_revision').eq('id', user.id).single()
      if (profileError) {
        logFailure(requestId, 'avatar_read', profileError)
        return reply(409, { error: 'Avatar could not be stored', requestId })
      }
      const { error } = await service.storage.from('jewgle-avatars').upload(user.id + '.webp', contents, { upsert: true, contentType: 'image/webp', cacheControl: '0' })
      if (error) {
        logFailure(requestId, 'avatar_write', error)
        return reply(409, { error: 'Avatar could not be stored', requestId })
      }
      const { data: newProfile, error: confirmationError } = await caller.from('profiles').select('avatar_revision').eq('id', user.id).single()
      if (confirmationError || !newProfile?.avatar_revision || newProfile.avatar_revision === oldProfile.avatar_revision) {
        logFailure(requestId, 'avatar_confirm', confirmationError ?? { message: 'Commit could not be verified' })
        return reply(409, { error: 'Avatar could not be stored', requestId })
      }
      return reply(200, { ok: true })
    }
    const room = String(form.get('room') ?? '')
    if (!/^[0-9a-f-]{36}$/.test(room)) return reply(400, { error: 'Invalid conversation' })
    // The database derives the authoritative MIME type. Only validated bytes reach Storage.
    const { data: asset, error } = await service.rpc('reserve_upload', {
      actor: user.id, room, original_name: file.name, size_bytes: contents.length,
      caption_text: String(form.get('caption') ?? '').slice(0, 300), pixel_style: form.get('pixelated') === '1',
    })
    if (error) return reply(error.code === '42501' ? 403 : 400, { error: error.message })
    if (!validContent(contents, asset.media_type, asset.filename)) {
      await caller.rpc('cancel_upload', { file_id: asset.id })
      return reply(415, { error: 'File content does not match its extension' })
    }
    const { error: storageError } = await service.storage.from('jewgle-media').upload(asset.object_path, contents, {
      contentType: asset.media_type, cacheControl: '0', upsert: false,
    })
    const confirmation = storageError ? null : await service.rpc('confirm_media_upload', { actor: user.id, file_id: asset.id })
    const failure = storageError ?? confirmation?.error
    if (failure || typeof confirmation?.data !== 'string') {
      logFailure(requestId, storageError ? 'attachment_write' : 'attachment_confirm', failure ?? { message: 'Commit could not be verified' })
      const { error: cancellationError } = await caller.rpc('cancel_upload', { file_id: asset.id })
      if (cancellationError) logFailure(requestId, 'reservation_cancel', cancellationError)
      return reply(409, { error: 'Upload could not be stored. Try again.', requestId })
    }
    return reply(201, { ...asset, uploaded_at: confirmation.data })
  } catch {
    return reply(400, { error: 'Could not read the upload' })
  }
})
