import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import { checkStorageApi } from './storage-api-checks.mjs'

function localConfig() {
  const status = execFileSync(process.env.SUPABASE_CLI || 'supabase', ['status', '--output', 'env'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  })
  const settings = Object.fromEntries([...status.matchAll(/^(\w+)="([^"\n]*)"$/gm)].map(([, key, value]) => [key, value]))
  for (const endpoint of [settings.API_URL, settings.DB_URL]) {
    assert.ok(endpoint && ['127.0.0.1', 'localhost'].includes(new URL(endpoint).hostname), 'The live suite is restricted to a disposable local stack')
  }
  return settings
}
const expected = async operation => {
  const result = await operation
  assert.equal(result.error?.message, undefined)
  return result.data
}
function awaitChange(client, table, filter, event, matches) {
  let receive
  let fail
  let statusResolve
  const data = new Promise((resolve, reject) => { receive = resolve; fail = reject })
  const subscribed = new Promise(resolve => { statusResolve = resolve })
  // Attach a rejection handler immediately while subscription initialization completes.
  void data.catch(() => {})
  const timeout = setTimeout(() => { statusResolve(); fail(new Error('No authorized Realtime event for ' + table)) }, 12000)
  const channel = client.channel('integration:' + crypto.randomUUID())
    .on('postgres_changes', { schema: 'public', table, event, filter }, change => {
      if (matches(change.new)) { clearTimeout(timeout); receive(change.new) }
    })
    .subscribe((state, error) => {
      if (state === 'SUBSCRIBED') statusResolve()
      if (['CHANNEL_ERROR', 'TIMED_OUT'].includes(state)) { clearTimeout(timeout); statusResolve(); fail(error || new Error(state)) }
    })
  return { channel, subscribed, data, dispose: () => clearTimeout(timeout) }
}

test('live local Supabase Auth, PostgreSQL, Realtime, Edge upload and private Storage', { timeout: 65000 }, async t => {
  const env = localConfig()
  const api = env.API_URL
  const anonKey = env.ANON_KEY || env.PUBLISHABLE_KEY
  const serviceKey = env.SERVICE_ROLE_KEY || env.SECRET_KEY
  const make = key => createClient(api, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const operator = make(serviceKey)
  const db = new Client({ connectionString: env.DB_URL })
  await db.connect()
  t.after(async () => { await db.end() })
  assert.equal((await db.query('select count(*)::int as count from private.accounts')).rows[0].count, 0, 'Use a freshly migrated local database for this test')
  const password = 'Local-fixture-' + crypto.randomUUID()
  async function identity(name) {
    const email = name + '@jewgle.test'
    const { user } = await expected(operator.auth.admin.createUser({ email, password, email_confirm: true }))
    const { id } = user
    await db.query("insert into auth.identities (id,user_id,provider_id,provider,identity_data,created_at,updated_at) values(gen_random_uuid(),$1,$2,'google',$3,now(),now())", [
      id, 'integration-' + name, JSON.stringify({ sub: 'integration-' + name, email, email_verified: true, name, picture: 'https://lh3.googleusercontent.com/test' }),
    ])
    const client = make(anonKey)
    const { session } = await expected(client.auth.signInWithPassword({ email, password }))
    await client.realtime.setAuth(session.access_token)
    t.after(async () => { await client.removeAllChannels(); client.realtime.disconnect() })
    return { client, id, accessToken: session.access_token, email }
  }
  const [admin, alice, bob, charlie, outsider] = await Promise.all(['admin','alice','bob','charlie','outsider'].map(identity))
  await db.query('select private.bootstrap_admin($1)', [admin.id])
  const general = await expected(admin.client.rpc('create_space', {
    space_name: 'Integration test space', space_icon: '#', details: '', default_join: false,
  }))
  const invite = account => expected(operator.rpc('prepare_space_email_invite', {
    actor: admin.id, room: general, target_email: account.email,
  }))
  const aliceInvite = await invite(alice)
  assert.equal((await expected(charlie.client.rpc('accept_space_email_invite', { token: aliceInvite.token }))).status, 'wrong_account')
  assert.equal((await expected(alice.client.rpc('accept_space_email_invite', { token: aliceInvite.token }))).status, 'accepted')
  const recipientInvite = await invite(bob)
  const results = await Promise.all([
    expected(bob.client.rpc('accept_space_email_invite', { token: recipientInvite.token })),
    expected(bob.client.rpc('respond_to_space_email_invite', { invite: recipientInvite.id })),
  ])
  assert.deepEqual(results.map(item => item.status).sort(), ['accepted', 'already_accepted'])
  const reader = bob
  const rejected = charlie
  assert.equal(await expected(reader.client.rpc('membership')), 'member')
  assert.equal(await expected(rejected.client.rpc('membership')), 'invite')
  assert.ok((await reader.client.rpc('create_invite', { maximum: 1, expires: new Date().toISOString() })).error)
  const id = crypto.randomUUID()
  const incoming = awaitChange(reader.client, 'messages', 'conversation_id=eq.' + general, 'INSERT', row => row.id === id)
  t.after(incoming.dispose)
  await incoming.subscribed
  const message = await expected(alice.client.rpc('send_message', { room: general, message: id, content: 'Persistent live message' }))
  assert.equal(message.id, id)
  assert.equal((await incoming.data).body, 'Persistent live message')
  const unread = (await expected(reader.client.rpc('room_summary'))).find(item => item.conversation_id === general)
  assert.equal(Number(unread.unread), 1)
  await expected(reader.client.rpc('mark_read', { room: general, through_message: id }))
  assert.equal(Number((await expected(reader.client.rpc('room_summary'))).find(item => item.conversation_id === general).unread), 0)
  const readerAgain = make(anonKey)
  await expected(readerAgain.auth.signInWithPassword({ email: reader.email, password }))
  assert.equal((await expected(readerAgain.rpc('message_page', { room: general })))[0].id, id)
  await readerAgain.auth.signOut({ scope: 'local' })
  const reaction = awaitChange(alice.client, 'message_reactions', 'conversation_id=eq.' + general, 'INSERT', row => row.message_id === id && row.user_id === reader.id)
  t.after(reaction.dispose)
  await reaction.subscribed
  await expected(reader.client.rpc('set_reaction', { message: id, symbol: '👍', enabled: true }))
  assert.equal((await reaction.data).emoji, '👍')
  const reply = await expected(reader.client.rpc('send_message', { room: general, message: crypto.randomUUID(), content: 'Thread reply', parent: id }))
  assert.equal((await expected(alice.client.rpc('message_page', { room: general, parent: id })))[0].id, reply.id)

  const privateRoom = await expected(alice.client.rpc('start_conversation', { recipient_ids: [reader.id], group_title: null }))
  const file = await readFile(new URL('../public/icon-192.png', import.meta.url))
  const form = new FormData()
  form.append('file', new Blob([file], { type: 'image/png' }), 'live.png')
  form.append('room', privateRoom)
  form.append('caption', 'Local live integration')
  const upload = await fetch(api + '/functions/v1/media', {
    method: 'POST', body: form, headers: { Authorization: 'Bearer ' + alice.accessToken, apikey: anonKey },
  })
  const asset = await upload.json()
  assert.equal(upload.status, 201, JSON.stringify(asset))
  const mediaKey = asset.object_path
  assert.ok((await reader.client.storage.from('jewgle-media').download(mediaKey)).error, 'A pending upload is private to its owner')
  await expected(alice.client.rpc('send_message', { room: privateRoom, message: crypto.randomUUID(), content: 'Private live artifact', attachment_ids: [asset.id] }))
  const downloaded = await expected(reader.client.storage.from('jewgle-media').download(mediaKey))
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), file)
  for (const account of [admin, rejected, outsider]) {
    assert.deepEqual(await expected(account.client.rpc('search_messages', { query: 'artifact' })), [])
    assert.ok((await account.client.storage.from('jewgle-media').download(mediaKey)).error, 'An out-of-room caller cannot fetch a known file path')
  }
  assert.equal((await expected(reader.client.rpc('media_page', { room: privateRoom, category_value: 'image' })))[0].caption, 'Local live integration')
  // Pre-upgrade groups remain available for storage checks.
  const group = (await db.query("insert into conversations(kind,title,created_by) values('group','Storage test group',$1) returning id", [admin.id])).rows[0].id
  await db.query('insert into conversation_members(conversation_id,user_id) select $1,unnest($2::uuid[])', [group, [admin.id, alice.id, reader.id]])
  const direct = await expected(admin.client.rpc('start_conversation', { recipient_ids: [alice.id], group_title: null }))
  await checkStorageApi({
    operator, admin, member: alice, outsider, space: general, group, direct,
    reserve: (actor, room, name, size) => expected(operator.rpc('reserve_upload', { actor: actor.id, room, original_name: name, size_bytes: size })),
    cancel: (actor, file_id) => expected(actor.client.rpc('cancel_upload', { file_id })),
    publish: (actor, room, asset) => expected(actor.client.rpc('send_message', { room, message: crypto.randomUUID(), content: '', attachment_ids: [asset] })),
    getUploadedAt: async id => (await db.query('select uploaded_at from message_attachments where id=$1', [id])).rows[0].uploaded_at,
    confirm: (actor, file_id) => expected(operator.rpc('confirm_media_upload', { actor: actor.id, file_id })),
    expire: id => db.query("update message_attachments set expiry=now()-interval '1 second' where id=$1", [id]),
    getAvatarPath: async id => (await db.query('select avatar_path from profiles where id=$1', [id])).rows[0].avatar_path,
  })
  await expected(admin.client.rpc('admin_member', { account: reader.id, operation: 'ban' }))
  assert.deepEqual(await expected(reader.client.rpc('message_page', { room: general })), [])
  assert.ok((await reader.client.storage.from('jewgle-media').download(mediaKey)).error, 'The existing token cannot read storage after a ban')
  const privateSpace = await expected(admin.client.rpc('create_space', { space_name: 'Invitation test', space_icon: '#', details: '', default_join: false }))
  const disabledInvite = await expected(operator.rpc('prepare_space_email_invite', {
    actor: admin.id, room: privateSpace, target_email: reader.email,
  }))
  assert.equal((await expected(reader.client.rpc('accept_space_email_invite', { token: disabledInvite.token }))).status, 'disabled')
})
