import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

const secret = Deno.env.get('MEDIA_CLEANUP_SECRET')
const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

async function matches(value: string) {
  if (!secret || secret.length < 32) return false
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  const [a, b] = await Promise.all([digest(value), digest(secret)])
  return a.reduce((mismatch, byte, index) => mismatch | (byte ^ b[index]), 0) === 0
}
Deno.serve(async request => {
  if (request.method !== 'POST' || !(await matches(request.headers.get('x-cleanup-secret') ?? ''))) return new Response(null, { status: 403 })
  const { data, error } = await client.rpc('claim_media_cleanup')
  if (error) return new Response('Cleanup query failed', { status: 500 })
  if (!data.length) return Response.json({ examined: 0 })
  const { error: deletion } = await client.storage.from('jewgle-media').remove(data.map((row: { object_path: string }) => row.object_path))
  if (deletion) return new Response('Storage removal failed', { status: 502 })
  const { error: finish } = await client.rpc('finish_media_cleanup', { file_ids: data.map((row: { id: string }) => row.id) })
  return finish ? new Response('Cleanup reconciliation failed', { status: 500 }) : Response.json({ examined: data.length })
})
