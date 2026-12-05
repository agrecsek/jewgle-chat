import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { test, expect } from '@playwright/test'
import { emojiChoices } from '../../src/emoji.ts'

const appOrigin = 'http://localhost:4173'
const buildPath = resolve('node_modules/.cache/jewgle-browser')
const image = await readFile(resolve('public/icon-192.png'))
const pdf = (() => {
  const drawing = '0.2 0.4 0.7 rg 24 24 150 160 re f'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 220] /Resources << >> /Contents 4 0 R >>',
    '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + '\nendstream',
  ]
  let file = '%PDF-1.4\n'
  const offsets = objects.map((body, index) => {
    const position = file.length
    file += (index + 1) + ' 0 obj\n' + body + '\nendobj\n'
    return position
  })
  const table = file.length
  file += 'xref\n0 5\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
  file += 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + table + '\n%%EOF\n'
  return Buffer.from(file)
})()
const me = 'f44a83c8-9dbb-483d-8852-a1663669b92a'
const member = 'e5a98ff0-4412-4967-b89d-8f1ab7013f72'
const third = '025110cc-87d5-416d-8c34-1796b4e72f0f'
const general = '41739cd3-fc88-4bd8-b486-9295b9f3a768'
const projects = '8188a3e9-42a0-4a05-bca0-3e6db9c1636d'
const welcome = 'f2d8de00-3927-4437-a7df-d0e5d41d8570'
const invitationToken = 'a'.repeat(64)
const legacyGroup = '16554573-99b1-4a4d-8c8f-746d85e0b29f'
const initialDM = '1210dd80-5137-4419-bf2c-e6a33f8c81ab'
const inboxFixture = [
  { id: 'pending-a', space_name: 'Photo club', inviter: 'Maya Chen', expires_at: '2026-12-20T00:00:00Z' },
  { id: 'pending-b', space_name: 'Planning', inviter: 'Ari Kim', expires_at: '2026-12-21T00:00:00Z' },
]
const now = () => new Date().toISOString()
const entry = (id, body, sender = me, parent = null, room = general) => ({
  id, conversation_id: room, parent_id: parent, sender_id: sender, body,
  mention_ids: [], created_at: now(), edited_at: null, deleted_at: null,
})
const fixtureUser = { id: me, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'google' }, user_metadata: {} }

async function setup(page, signedIn = true, { emptySpaces = false, role = 'admin', failFirstUpload = false, failFirstInvitation = false, invitationStatus = 'accepted', ownsSpace = true, spaceRole = 'member', failFirstSend = false, beforeSend, inbox = [], redirectJoin = false, oauth = false, existingChats = false, unreadState = false, mutedRooms = [], soundPreference = true } = {}) {
  const spaces = emptySpaces ? [] : [
    { id: general, name: 'Photo club', icon: '#aura', description: '', join_by_default: false },
    { id: projects, name: 'Planning', icon: '👨‍👩‍👧‍👦', description: '', join_by_default: false },
  ]
  const owners = new Map(spaces.map(space => [space.id, ownsSpace ? me : member]))
  let membership = role
  const pending = [...inbox]
  const payload = Buffer.from(JSON.stringify({ sub: me, exp: Math.floor(Date.now() / 1000) + 3600, role: 'authenticated' })).toString('base64url')
  const session = { access_token: 'eyJhbGciOiJIUzI1NiJ9.' + payload + '.test', refresh_token: 'fixture-session',
    user: fixtureUser, expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer' }
  const chats = existingChats ? [
    { id: initialDM, kind: 'direct', title: null, created_by: me, archived_at: null, deleted_at: null },
    { id: legacyGroup, kind: 'group', title: 'Old group', created_by: me, archived_at: null, deleted_at: null },
  ] : []
  const roomMembers = spaces.flatMap(space => [me, member].map(user_id => ({
    conversation_id: space.id, user_id, removed_at: null, muted: false, pinned: false, space_role: user_id === me ? spaceRole : 'member',
  })))
  for (const room of chats) for (const user_id of room.kind === 'direct' ? [me, member] : [me, member, third]) {
    roomMembers.push({ conversation_id: room.id, user_id, removed_at: null, muted: false, pinned: false, space_role: 'member' })
  }
  for (const membership of roomMembers) if (membership.user_id === me && mutedRooms.includes(membership.conversation_id)) membership.muted = true
  const readState = new Map()
  const reactions = []
  const people = [{ id: me, display_name: 'Sam Lee' }, { id: member, display_name: 'Maya Chen' }, { id: third, display_name: 'Ari Kim' }]
  const archived = new Set()
  const messages = [entry(welcome, 'Weekend photo walk?', member)]
  if (existingChats) messages.push(entry(crypto.randomUUID(), 'Old direct history', member, null, initialDM),
    entry(crypto.randomUUID(), 'Old group history', member, null, legacyGroup))
  const files = []
  if (unreadState) messages.push(entry(crypto.randomUUID(), '**Historical bold**', member, null, projects))
  const requests = []
  const listeners = new Map()
  function publish(table, record, type = 'UPDATE') {
    for (const { changes, send } of listeners.values()) {
      const ids = changes.filter(item => item.table === table && (item.event === '*' || item.event === type)
        && (!item.filter || item.filter === 'conversation_id=eq.' + record.conversation_id || item.filter === 'user_id=eq.' + record.user_id)).map(item => item.id)
      if (ids.length) send('postgres_changes', { ids, data: { type, table, schema: 'public', record, old_record: {}, columns: [], commit_timestamp: now() } })
    }
  }
  requests.incoming = (room, sender = member, id = crypto.randomUUID(), type = 'INSERT') => {
    const message = entry(id, 'Incoming ' + id, sender, null, room)
    if (type === 'INSERT' && !messages.some(item => item.id === id)) messages.push(message)
    publish('messages', message, type)
    return id
  }
  requests.read = room => {
    readState.set(room, now())
    publish('message_reads', { conversation_id: room, user_id: me })
  }
  requests.renameSpace = name => {
    spaces[0].name = name
    publish('spaces', spaces[0])
  }
  requests.removeFromSpace = () => {
    const membership = roomMembers.find(item => item.conversation_id === general && item.user_id === me)
    membership.removed_at = now()
    publish('conversation_members', membership)
  }
  function leaveDirect(room, user) {
    const chat = chats.find(item => item.id === room)
    const row = roomMembers.find(item => item.conversation_id === room && item.user_id === user)
    row.removed_at = row.left_at = now()
    chat.direct_closed_at = now()
    publish('conversation_members', row)
    publish('conversations', chat)
  }
  requests.otherParticipantLeaves = () => leaveDirect(initialDM, member)
  let failSend = failFirstSend
  let failInvitation = failFirstInvitation
  const invitations = []
  let failUpload = failFirstUpload
  await page.route(appOrigin + '/**', async route => {
    const url = new URL(route.request().url())
    if (redirectJoin && ['/join', '/auth/callback'].includes(url.pathname)) {
      return route.fulfill({ status: 308, headers: { Location: '/' + url.search } })
    }
    const cleanPaths = { '/': '/index.html', '/join': '/index.html', '/auth/callback': '/index.html', '/privacy': '/privacy.html', '/terms': '/terms.html' }
    const pathname = cleanPaths[url.pathname] ?? url.pathname
    const file = resolve(buildPath, '.' + pathname)
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.wav': 'audio/wav' }
    if (!file.startsWith(buildPath + '/')) return route.abort()
    const body = await readFile(file).catch(() => null)
    return body ? route.fulfill({ body, contentType: types[extname(file)] ?? 'application/octet-stream' }) : route.fulfill({ status: 404 })
  })
  await page.routeWebSocket('wss://fixture.supabase.co/**', ws => {
    ws.onMessage(data => {
      const parsed = JSON.parse(data.toString())
      const array = Array.isArray(parsed)
      const message = array ? { join_ref: parsed[0], ref: parsed[1], topic: parsed[2], event: parsed[3], payload: parsed[4] } : parsed
      if (!['phx_join', 'heartbeat', 'phx_leave'].includes(message.event)) return
      const changes = message.payload?.config?.postgres_changes?.map((change, index) => ({ ...change, id: index + 1 })) ?? []
      const payload = { status: 'ok', response: { postgres_changes: changes } }
      if (message.event === 'phx_join') listeners.set(message.topic, {
        changes,
        send: (event, payload) => ws.send(JSON.stringify(array ? [message.join_ref, null, message.topic, event, payload]
          : { join_ref: message.join_ref, ref: null, topic: message.topic, event, payload })),
      })
      if (message.event === 'phx_leave') listeners.delete(message.topic)
      ws.send(JSON.stringify(array ? [message.join_ref, message.ref, message.topic, 'phx_reply', payload] : { join_ref: message.join_ref, ref: message.ref, topic: message.topic, event: 'phx_reply', payload }))
    })
  })
  await page.route('https://fixture.supabase.co/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.split('/').at(-1)
    const cors = { 'Access-Control-Allow-Origin': appOrigin, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS' }
    const reply = data => route.fulfill({ headers: cors, json: data })
    if (request.method() === 'OPTIONS') return route.fulfill({ headers: cors, status: 204 })
    if (url.pathname.startsWith('/storage/')) {
      const attachment = files[Number(path)]
      const pdfFile = attachment?.media_type === 'application/pdf'
      return route.fulfill({ headers: cors, contentType: pdfFile ? 'application/pdf' : 'image/png', body: pdfFile ? pdf : image })
    }
    if (url.pathname === '/functions/v1/space-invitations') {
      const args = request.postDataJSON()
      requests.push({ name: 'space-invitations', args })
      const status = failInvitation ? 'failed' : 'sent'
      failInvitation = false
      if (args.resend) invitations[0].delivery = status
      else for (const email of args.emails) invitations.push({ id: crypto.randomUUID(), recipient: email, status: 'pending', delivery: status, expires_at: now() })
      return reply({ results: [{ status }] })
    }
    if (url.pathname === '/functions/v1/media') {
      if (failUpload) {
        failUpload = false
        return route.fulfill({ headers: cors, status: 409, json: { error: 'Upload could not be stored. Try again.' } })
      }
      const body = request.postDataBuffer().toString('latin1')
      const filename = /filename="([^"]+)"/.exec(body)?.[1] ?? 'Uploaded.png'
      const caption = /name="caption"\r\n\r\n([^\r]+)/.exec(body)?.[1] ?? ''
      const pdfFile = filename.endsWith('.pdf')
      const file = { id: String(files.length + 1), object_path: 'sample/' + files.length, filename, category: pdfFile ? 'document' : 'image', media_type: pdfFile ? 'application/pdf' : 'image/png',
        bytes: image.length, created_at: now(), caption, pixelated: false, uploader_id: me, removed_at: null, message_id: null }
      files.push(file)
      return reply(file)
    }
    if (oauth && path === 'authorize') {
      const callback = new URL(url.searchParams.get('redirect_to'))
      callback.searchParams.set('code', 'fixture-pkce')
      return route.fulfill({ status: 302, headers: { ...cors, Location: callback.href } })
    }
    if (oauth && path === 'token') {
      requests.push({ name: 'exchange_pkce', args: request.postDataJSON() })
      return reply(session)
    }
    if (url.pathname.startsWith('/auth/')) return reply(fixtureUser)
    if (url.pathname.includes('/rpc/')) {
      const args = request.postDataJSON()
      requests.push({ name: path, args })
      if (path === 'membership') return reply(membership)
      if (path === 'space_member_candidates') return reply(people)
      if (path === 'set_notification_sounds') {
        soundPreference = args.enabled
        publish('user_settings', { user_id: me, notification_sounds: soundPreference, desktop_notifications: false })
        return reply(null)
      }
      if (path === 'conversation_preferences') {
        const member = roomMembers.find(item => item.conversation_id === args.room && item.user_id === me)
        if (typeof args.mute === 'boolean') member.muted = args.mute
        publish('conversation_members', member)
        return reply(null)
      }
      if (path === 'mark_read' && unreadState) {
        const stamp = messages.find(item => item.id === args.through_message)?.created_at
        if (stamp && stamp > (readState.get(args.room) ?? '')) readState.set(args.room, stamp)
        return reply(null)
      }
      if (path === 'set_reaction') {
        const found = reactions.find(item => item.message_id === args.message && item.emoji === args.symbol)
        if (found) found.active = args.enabled
        else reactions.push({ message_id: args.message, user_id: me, emoji: args.symbol, active: args.enabled })
        return reply(null)
      }
      if (path === 'create_space') {
        const id = crypto.randomUUID()
        owners.set(id, me)
        spaces.push({ id, name: args.space_name, icon: args.space_icon, description: args.details, join_by_default: args.default_join })
        for (const user_id of [me, ...args.initial_members]) roomMembers.push({ conversation_id: id, user_id, removed_at: null, muted: false, pinned: false, space_role: 'member' })
        return reply(id)
      }
      if (path === 'leave_direct_conversation') {
        leaveDirect(args.room, me)
        return reply(null)
      }
      if (path === 'convert_group_to_space') {
        const chat = chats.splice(chats.findIndex(item => item.id === args.room), 1)[0]
        spaces.push({ id: chat.id, name: args.space_name, icon: '#', description: '', join_by_default: false })
        owners.set(chat.id, chat.created_by)
        return reply(chat.id)
      }
      if (path === 'start_conversation') {
        const id = crypto.randomUUID()
        chats.push({ id, kind: 'direct', title: null, created_by: me, archived_at: null, deleted_at: null })
        for (const user_id of [me, ...args.recipient_ids]) roomMembers.push({ conversation_id: id, user_id, removed_at: null, muted: false, pinned: false })
        return reply(id)
      }
      if (path === 'edit_space_details') {
        const space = spaces.find(item => item.id === args.room)
        Object.assign(space, { name: args.space_name, description: args.details })
        publish('spaces', space)
        return reply(null)
      }
      if (path === 'set_space_role') {
        roomMembers.find(item => item.conversation_id === args.room && item.user_id === args.account).space_role = args.new_role
        return reply(null)
      }
      if (path === 'transfer_space_ownership') {
        const former = owners.get(args.room)
        owners.set(args.room, args.account)
        roomMembers.find(item => item.conversation_id === args.room && item.user_id === former).space_role = 'manager'
        return reply(null)
      }
      if (path === 'leave_space') {
        roomMembers.find(item => item.conversation_id === args.room && item.user_id === me).removed_at = now()
        return reply(null)
      }
      if (path === 'manage_space') {
        const index = spaces.findIndex(item => item.id === args.room)
        if (args.operation === 'archive') archived.add(args.room)
        if (args.operation === 'restore') archived.delete(args.room)
        if (args.operation === 'delete') {
          spaces.splice(index, 1)
          for (const item of roomMembers.filter(item => item.conversation_id === args.room)) item.removed_at = now()
        }
        if (args.operation === 'update') spaces[index].name = args.space_name
        return reply(args.room)
      }
      if (path === 'change_space_member') {
        const existing = roomMembers.find(item => item.conversation_id === args.room && item.user_id === args.account)
        if (existing) existing.removed_at = args.add_member ? null : now()
        return reply(null)
      }
      if (path === 'message_page') return reply(messages.filter(item => item.conversation_id === args.room && item.parent_id === args.parent && (!args.before_time || item.created_at < args.before_time)).reverse())
      if (path === 'send_message' || path === 'send_message_with_quote') {
        if (beforeSend) await beforeSend(args)
        if (failSend) {
          failSend = false
          return route.fulfill({ status: 400, headers: cors, json: { message: 'Send rejected by test server.' } })
        }
        const sent = { ...entry(args.message, args.content, me, args.parent, args.room), quoted_message_id: args.quote ?? null }
        messages.push(sent)
        for (const file of files) if (args.attachment_ids.includes(file.id)) file.message_id = sent.id
        return reply(sent)
      }
      if (path === 'find_message') return reply(messages.filter(item => item.id === args.message && item.conversation_id === args.room))
      if (path === 'message_quote_previews') return reply(messages.filter(item => args.quoted_ids.includes(item.id) && item.conversation_id === args.room && !item.deleted_at).map(item => ({
        id: item.id, sender_id: item.sender_id, excerpt: item.body.slice(0, 240), has_attachment: files.some(file => file.message_id === item.id),
      })))
      if (path === 'remove_message') {
        const removed = messages.find(item => item.id === args.message)
        Object.assign(removed, { deleted_at: now(), body: '' })
        publish('messages', removed)
        return reply(null)
      }
      if (path === 'search_messages') return reply(messages.filter(item => item.body.toLowerCase().includes(args.query.toLowerCase())))
      if (path === 'thread_counts') return reply([{ parent_id: welcome, replies: messages.filter(item => item.parent_id === welcome).length }])
      if (path === 'media_page') return reply(files.filter(file => file.message_id && (args.category_value === 'all' || args.category_value === 'image')))
      if (path === 'admin_members') return reply([])
      if (path === 'admin_storage') return reply([{ used_bytes: 0, budget_bytes: 891289600, shared_files: [] }])
      if (path === 'space_email_invitations') return reply(invitations)
      if (path === 'revoke_space_email_invite') {
        invitations.find(invitation => invitation.id === args.invite).status = 'revoked'
        return reply(true)
      }
      if (path === 'my_space_email_invitations') return reply(pending)
      if (path === 'respond_to_space_email_invite') {
        const index = pending.findIndex(item => item.id === args.invite)
        if (index === -1) return reply({ status: 'invalid_token' })
        const [chosen] = pending.splice(index, 1)
        if (args.decline) return reply({ status: 'declined' })
        if (membership === 'invite') membership = 'member'
        return reply({ status: 'accepted', role: membership, space_id: chosen.space_name === 'Planning' ? projects : general })
      }
      if (path === 'accept_space_email_invite') {
        if (invitationStatus === 'accepted' && membership === 'invite') membership = 'member'
        return reply({ status: invitationStatus, space_id: projects, role: membership })
      }
      if (path === 'room_summary') {
        if (!unreadState) return reply([{ conversation_id: general, unread: 0, read_at: now(), last_message: now() }])
        return reply([...spaces, ...chats].map(({ id }) => {
          const roomMessages = messages.filter(item => item.conversation_id === id && !item.parent_id && !item.deleted_at)
          const read_at = readState.get(id) ?? null
          return { conversation_id: id, unread: roomMessages.filter(item => item.sender_id !== me && (!read_at || item.created_at > read_at)).length,
            read_at, last_message: roomMessages.at(-1)?.created_at ?? null }
        }))
      }
      return reply(null)
    }
    if (path === 'conversations') return reply([...spaces.map(space => ({ id: space.id, kind: 'space', title: space.name, created_by: owners.get(space.id), deleted_at: null, archived_at: archived.has(space.id) ? now() : null })), ...chats])
    if (path === 'spaces') return reply(spaces)
    if (path === 'profiles') return reply(people.map(person => ({ ...person, status: '', availability: 'online', avatar_url: null, avatar_path: null })))
    if (path === 'conversation_members') return reply(roomMembers.filter(item => !item.removed_at || item.left_at))
    if (path === 'app_settings') return reply({ registrations_open: true, image_bytes: 5242880, file_bytes: 10485760, video_bytes: 26214400,
      attachments_per_message: 5, storage_budget: 891289600, allowed_extensions: ['png', 'gif', 'webp', 'txt', 'pdf'] })
    if (path === 'message_attachments') return reply(files.filter(file => file.message_id))
    if (path === 'message_reactions') return reply(reactions.filter(item => item.active))
    if (path === 'user_settings') return reply({ desktop_notifications: false, notification_sounds: soundPreference })
    return reply([])
  })
  if (signedIn) await page.addInitScript(session => {
    localStorage.setItem('sb-fixture-auth-token', JSON.stringify(session))
  }, session)
  return requests
}

test('Google sign-in page, invitation capture and light/dark states', async ({ page }) => {
  await setup(page, false)
  await page.goto(appOrigin + '/join#invite=' + invitationToken)
  await expect(page.getByRole('heading', { name: 'You’re invited.' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeEnabled()
  await expect(page).toHaveURL(appOrigin + '/join')
  await page.getByRole('button', { name: 'Use dark mode' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByLabel('Invitation code')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible()
  expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(390)
})

test('desktop sends messages, opens a thread, searches and sends a space invitation', async ({ page }) => {
  const requests = await setup(page)
  await page.goto(appOrigin)
  await expect(page.getByText('Weekend photo walk?')).toBeVisible()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('I can bring a camera')
  await composer.press('Enter')
  await expect(page.getByRole('article').getByText('I can bring a camera', { exact: true })).toBeVisible()
  await expect(composer).toHaveValue('')
  await page.getByRole('article').filter({ hasText: 'Weekend photo walk?' }).hover()
  await page.getByRole('article').filter({ hasText: 'Weekend photo walk?' }).getByRole('button', { name: 'Reply in thread' }).click()
  await expect(page.getByRole('region', { name: 'Thread' })).toBeVisible()
  const reply = page.getByRole('region', { name: 'Thread' }).getByRole('textbox', { name: 'Message', exact: true })
  await reply.fill('Meet around noon?')
  await reply.press('Enter')
  await expect(page.getByRole('article').getByText('Meet around noon?', { exact: true })).toBeVisible()
  expect(requests.some(call => call.name === 'send_message' && call.args.parent === welcome)).toBe(true)
  await page.getByRole('button', { name: 'Close thread' }).click()
  const search = page.getByRole('searchbox', { name: 'Search messages' })
  await search.fill('camera')
  await search.press('Enter')
  await expect(page.getByText('Results for')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Administration' }).click()
  await page.getByLabel('Invitation space').selectOption(general)
  await page.getByLabel('Email addresses').fill('guest@example.com')
  await page.getByRole('button', { name: 'Send invitations' }).click()
  await expect(page.getByText('Invitation sent.')).toBeVisible()
  await expect(page.getByText('guest@example.com')).toBeVisible()
})

test('space owner selects a workspace member and retries or revokes a failed invitation', async ({ page }) => {
  const requests = await setup(page, true, { role: 'member', failFirstInvitation: true })
  await page.goto(appOrigin)
  await page.getByRole('button', { name: 'Add people', exact: true }).click()
  await page.getByLabel('Find workspace members').fill('may')
  await page.getByRole('button', { name: 'Maya Chen', exact: true }).click()
  await page.getByLabel('Email addresses').fill('first@example.com, second@example.com')
  await page.getByRole('button', { name: 'Send invitations' }).click()
  await expect(page.getByText('Email delivery failed. Use Retry beside the invitation.')).toBeVisible()
  expect(requests.find(item => item.name === 'space-invitations').args).toEqual({
    room: general, emails: ['first@example.com', 'second@example.com'], members: [member],
  })
  const invitation = page.getByRole('listitem').filter({ hasText: 'first@example.com' })
  await invitation.getByRole('button', { name: 'Retry' }).click()
  await expect(invitation.getByText(/Pending · Sent/)).toBeVisible()
  await invitation.getByRole('button', { name: 'Revoke' }).click()
  await page.getByRole('button', { name: 'Confirm revocation' }).click()
  await expect(invitation.getByText('Revoked')).toBeVisible()
})

test('opening an email invitation takes the authenticated recipient to the invited space', async ({ page }) => {
  const requests = await setup(page, true, { role: 'member' })
  await page.goto(appOrigin + '/join#invite=' + invitationToken)
  await expect(page).toHaveURL(appOrigin + '/?space=' + projects)
  await expect(page.getByRole('region', { name: 'Planning' })).toBeVisible()
  expect(requests.find(item => item.name === 'accept_space_email_invite').args).toEqual({ token: invitationToken })
})

test('opening an invitation with the wrong Google account offers account switching', async ({ page }) => {
  await setup(page, true, { role: 'member', invitationStatus: 'wrong_account' })
  await page.goto(appOrigin + '/join#invite=' + invitationToken)
  await expect(page.getByRole('heading', { name: 'Could not join the space.' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Use a different Google account' })).toBeVisible()
})

test('mobile clipboard and drag-and-drop attachments, gallery, zoom, and back navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const requests = await setup(page)
  await page.goto(appOrigin)
  await page.getByRole('button', { name: 'Photo club', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Use camera' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Message', exact: true }).evaluate((node, base64) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], 'clipboard.png', { type: 'image/png' }))
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: transfer, cancelable: true }))
  }, image.toString('base64'))
  await page.locator('.composer').evaluate((node, base64) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], 'drop.png', { type: 'image/png' }))
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer, cancelable: true }))
  }, image.toString('base64'))
  await page.getByLabel('Caption for clipboard.png').fill('From the board')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('From the board', { exact: true })).toBeVisible()
  expect(requests.some(call => call.name === 'send_message' && call.args.content === '' && call.args.attachment_ids.length === 2)).toBe(true)
  await page.getByRole('button', { name: 'Files and media' }).click()
  await page.getByRole('button', { name: 'Images', exact: true }).click()
  const gallery = page.getByRole('dialog', { name: 'Files & media' })
  await gallery.getByRole('button', { name: 'Preview clipboard.png' }).click()
  const viewer = page.getByRole('dialog', { name: 'clipboard.png' })
  await expect(viewer.getByRole('img', { name: 'From the board' })).toBeVisible()
  await viewer.getByRole('button', { name: 'Zoom in' }).click()
  await expect(viewer.getByText('125%')).toBeVisible()
  const next = viewer.getByRole('button', { name: 'Next image' })
  await (await next.isEnabled() ? next : viewer.getByRole('button', { name: 'Previous image' })).click()
  await expect(page.getByRole('dialog', { name: 'drop.png' })).toBeVisible()
  await page.getByRole('dialog', { name: 'drop.png' }).getByRole('button', { name: 'Close', exact: true }).click()
  await gallery.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Back to conversations' }).click()
  await expect(page.getByRole('button', { name: 'Planning', exact: false })).toBeVisible()
  expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(390)
})

test('PDF opens as a rendered canvas', async ({ page }) => {
  await setup(page)
  await page.goto(appOrigin)
  await expect(page.getByText('Weekend photo walk?')).toBeVisible()
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'Map.pdf', mimeType: 'application/pdf', buffer: pdf })
  await page.getByRole('button', { name: 'Send message' }).click()
  await page.getByRole('button', { name: 'Preview Map.pdf' }).click()
  await expect(page.getByRole('img', { name: 'Page 1 of 1' })).toBeVisible()
  await expect(page.locator('iframe, object, embed')).toHaveCount(0)
})

test('signed-out visitors can open both legal pages and keep their selected theme', async ({ page }) => {
  await setup(page, false)
  const serviceRequests = []
  page.on('request', request => {
    if (new URL(request.url()).hostname === 'fixture.supabase.co') serviceRequests.push(request.url())
  })
  await page.goto(appOrigin)
  await expect(page.getByRole('link', { name: 'Privacy Policy' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Terms of Service' })).toBeVisible()
  await page.getByRole('button', { name: 'Use dark mode' }).click()
  await page.getByRole('link', { name: 'Privacy Policy' }).click()
  await expect(page).toHaveURL(appOrigin + '/privacy')
  await expect(page).toHaveTitle('Privacy Policy | Jewgle Chat')
  await expect(page.getByRole('heading', { name: 'Contact the administrator or request deletion' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: 'Use light mode' }).click()
  await page.getByRole('link', { name: 'Terms of Service' }).click()
  await expect(page).toHaveURL(appOrigin + '/terms')
  await expect(page.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(serviceRequests).toEqual([])
  await page.getByRole('navigation', { name: 'Legal' }).getByRole('link', { name: 'Jewgle Chat home' }).click()
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeEnabled()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('public legal text and homepage links are present with JavaScript disabled', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } })
  try {
    const page = await context.newPage()
    await setup(page, false)
    await page.goto(appOrigin + '/privacy')
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
    await expect(page.getByText(/Member sign-in does not request access to Gmail, Google Drive, or Google Contacts/)).toBeVisible()
    expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(390)
    await page.goto(appOrigin + '/terms')
    await expect(page.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeVisible()
    await page.goto(appOrigin)
    await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy')
    await expect(page.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms')
  } finally {
    await context.close()
  }
})

test('a regular member creates and manages the first space from an empty workspace', async ({ page }) => {
  const requests = await setup(page, true, { emptySpaces: true, role: 'member' })
  await page.goto(appOrigin)
  await expect(page.getByText('No spaces yet')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'No conversations yet' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Administration' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Create a space', exact: true }).click()
  const create = page.getByRole('dialog', { name: 'Create a space' })
  await create.getByLabel('Name', { exact: true }).fill('Trail club')
  await create.getByLabel('Icon').fill('⛰')
  await create.getByLabel('Description').fill('Plan the next hike')
  await create.getByLabel('Maya Chen').check()
  await create.getByLabel('Add new members automatically').check()
  await expect(create.getByText(/Adds future workspace members/)).toBeVisible()
  await create.getByRole('button', { name: 'Create space', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Trail club', exact: true })).toBeVisible()
  expect(requests.find(call => call.name === 'create_space').args).toEqual({
    space_name: 'Trail club', space_icon: '⛰', details: 'Plan the next hike', default_join: true, initial_members: [member],
  })
  await page.getByRole('button', { name: 'Conversation settings' }).click()
  await page.getByRole('button', { name: 'Manage space', exact: true }).click()
  const manage = page.getByRole('dialog', { name: 'Manage space' })
  await expect(manage.locator('.space-role-pill').getByText('Owner', { exact: true })).toBeVisible()
  await manage.getByLabel('Name', { exact: true }).fill('Weekend trails')
  await manage.getByRole('button', { name: 'Save space' }).click()
  await expect(manage.getByText('Space saved.')).toBeVisible()
  await manage.getByRole('button', { name: 'Archive' }).click()
  await expect(manage.getByRole('button', { name: 'Restore' })).toBeVisible()
  await manage.getByRole('button', { name: 'Restore' }).click()
  await expect(manage.getByText('Space restored.')).toBeVisible()
  await manage.getByRole('button', { name: 'Delete space' }).click()
  const deletion = page.getByRole('dialog', { name: 'Delete space?' })
  await expect(deletion.getByText(/Messages and files will remain stored/)).toBeVisible()
  await deletion.getByRole('button', { name: 'Cancel' }).click()
  await expect(deletion).toHaveCount(0)
  await expect(manage).toBeVisible()
  await manage.getByRole('button', { name: 'Delete space' }).click()
  await deletion.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(page.getByText('No spaces yet')).toBeVisible()
  await expect(manage).toHaveCount(0)
})

test('a failed attachment can be retried and sent once', async ({ page }) => {
  const requests = await setup(page, true, { failFirstUpload: true })
  await page.goto(appOrigin)
  await expect(page.getByText('Weekend photo walk?')).toBeVisible()
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'retry.png', mimeType: 'image/png', buffer: image })
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Upload could not be stored. Try again.')).toBeVisible()
  expect(requests.filter(call => call.name === 'send_message')).toHaveLength(0)
  await page.getByRole('button', { name: 'Retry attachment' }).click()
  await expect(page.getByText('Uploaded', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByRole('button', { name: 'Preview retry.png' })).toBeVisible()
  expect(requests.filter(call => call.name === 'send_message')).toHaveLength(1)
})

test('owner can manage roles and transfer before leaving, while a manager cannot delete', async ({ page }) => {
  const requests = await setup(page, true, { role: 'member' })
  await page.goto(appOrigin)
  const settings = page.getByRole('button', { name: 'Conversation settings' })
  await settings.click()
  await page.getByRole('button', { name: 'Leave space', exact: true }).click()
  await expect(page.getByText(/Transfer ownership before leaving/)).toBeVisible()
  await page.getByRole('dialog', { name: 'Leave space' }).getByRole('button', { name: 'Manage space' }).click()
  const manage = page.getByRole('dialog', { name: 'Manage space' })
  const maya = manage.getByRole('listitem').filter({ hasText: 'Maya Chen' })
  await expect(maya.locator('.avatar')).toBeVisible()
  await expect(maya.getByRole('button', { name: 'Maya Chen role: Member' })).toBeVisible()
  const memberPill = maya.getByRole('button', { name: 'Maya Chen role: Member' })
  await memberPill.click()
  await expect(page.getByRole('button', { name: 'Member', exact: true })).toHaveAttribute('aria-current', 'true')
  const radius = await memberPill.evaluate(node => globalThis.getComputedStyle(node).borderRadius)
  expect(radius).toBe('999px')
  await page.getByRole('button', { name: 'Manager', exact: true }).click()
  await expect(maya.getByRole('button', { name: 'Maya Chen role: Manager' })).toBeVisible()
  await maya.getByRole('button', { name: 'Maya Chen role: Manager' }).click()
  await page.getByRole('button', { name: 'Owner', exact: true }).click()
  await manage.getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(maya.locator('.space-role-pill').getByText('Owner', { exact: true })).toBeVisible()
  await expect(manage.locator('.space-role-pill').getByText('Manager', { exact: true })).toBeVisible()
  await expect(manage.getByRole('button', { name: 'Delete space' })).toHaveCount(0)
  await expect(manage.getByRole('button', { name: 'Add people' })).toBeVisible()
  await manage.getByRole('button', { name: 'Close', exact: true }).click()
  await settings.click()
  await page.getByRole('button', { name: 'Leave space', exact: true }).click()
  const leave = page.getByRole('dialog', { name: 'Leave space' })
  await leave.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('region', { name: 'Photo club' })).toBeVisible()
  await settings.click()
  await page.getByRole('button', { name: 'Leave space', exact: true }).click()
  await leave.getByRole('button', { name: 'Confirm leave' }).click()
  await expect(page.getByRole('button', { name: 'Photo club', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Planning' })).toBeVisible()
  expect(requests.filter(call => call.name === 'leave_space')).toHaveLength(1)
})

test('regular member can edit details and receives realtime changes and access removal', async ({ page }) => {
  const requests = await setup(page, true, { role: 'member', ownsSpace: false })
  await page.goto(appOrigin)
  await page.getByRole('button', { name: 'Conversation settings' }).click()
  await expect(page.getByRole('button', { name: 'Manage space' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Conversation settings' }).click()
  await page.getByRole('button', { name: 'Edit space details' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit space details' })
  await expect(edit.getByLabel('Icon')).toHaveCount(0)
  await edit.getByLabel('Name', { exact: true }).fill('Sunrise walks')
  await edit.getByLabel('Description', { exact: true }).fill('Bring a camera')
  await edit.getByRole('button', { name: 'Save details' }).click()
  await expect(edit.getByText('Space details saved.')).toBeVisible()
  await edit.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Sunrise walks' })).toBeVisible()
  requests.renameSpace('Sunset walks')
  await expect(page.getByRole('region', { name: 'Sunset walks' })).toBeVisible()
  requests.removeFromSpace()
  await expect(page.getByRole('button', { name: 'Sunset walks' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Planning' })).toBeVisible()
})

test('New chat allows one direct recipient and real spaces while preserving and converting old groups', async ({ page }) => {
  const requests = await setup(page, true, { role: 'member', emptySpaces: true, existingChats: true })
  await page.goto(appOrigin)
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' })
  const start = page.locator('.sidebar-top').getByRole('button', { name: 'New chat', exact: true })
  await start.click()
  const chat = page.getByRole('dialog', { name: 'New chat' })
  await chat.getByRole('button', { name: 'New space' }).click()
  const create = page.getByRole('dialog', { name: 'Create a space' })
  await create.getByLabel('Name', { exact: true }).fill('An actual space')
  await create.getByRole('button', { name: 'Create space' }).click()
  await expect(nav.getByRole('button', { name: 'An actual space' })).toBeVisible()
  await start.click()
  await chat.getByRole('radio', { name: 'Maya Chen' }).check()
  await chat.getByRole('radio', { name: 'Ari Kim' }).check()
  await expect(chat.getByRole('radio', { name: 'Maya Chen' })).not.toBeChecked()
  await expect(chat.getByLabel('Group name')).toHaveCount(0)
  await chat.getByRole('button', { name: 'Start conversation' }).click()
  await expect(nav.getByRole('button', { name: 'Ari Kim', exact: true })).toBeVisible()
  expect(requests.find(call => call.name === 'start_conversation').args.recipient_ids).toEqual([third])

  await nav.getByRole('button', { name: 'Old group', exact: true }).click()
  await expect(page.getByText('Old group history')).toBeVisible()
  await page.getByRole('button', { name: 'Conversation settings' }).click()
  await page.getByRole('button', { name: 'Convert to space' }).click()
  const conversion = page.getByRole('dialog', { name: 'Convert to space' })
  await conversion.getByLabel('Space name').fill('Converted group')
  await conversion.getByRole('button', { name: 'Confirm conversion' }).click()
  await expect(nav.getByRole('button', { name: 'Converted group' })).toBeVisible()
  await expect(page.getByText('Old group history')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add people' })).toBeVisible()
  expect(requests.find(call => call.name === 'convert_group_to_space').args.room).toBe(legacyGroup)
})

test('custom text and multi-codepoint emoji stay in square space icons in both themes and responsive navigation', async ({ page }) => {
  await setup(page)
  await page.goto(appOrigin)
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' })
  const photo = nav.getByRole('button', { name: 'Photo club' }).locator('.room-icon')
  const emoji = nav.getByRole('button', { name: 'Planning' }).locator('.room-icon')
  async function fits(icon) {
    await expect(icon).toBeVisible()
    const dimensions = await icon.evaluate(el => {
      const outer = el.getBoundingClientRect()
      const inner = el.firstElementChild.getBoundingClientRect()
      return { square: outer.width === outer.height, contained: inner.left >= outer.left && inner.right <= outer.right
        && inner.top >= outer.top && inner.bottom <= outer.bottom, clipped: globalThis.getComputedStyle(el).overflow === 'hidden' }
    })
    expect(dimensions).toEqual({ square: true, contained: true, clipped: true })
  }
  await expect(photo.locator('.room-glyph')).toHaveText('#a…')
  await expect(emoji.locator('.room-glyph')).toHaveText('👨‍👩‍👧‍👦')
  await fits(photo)
  await fits(emoji)
  await fits(page.locator('.room-header .room-icon'))
  await page.getByRole('button', { name: 'Use dark mode' }).click()
  await page.getByRole('button', { name: 'Toggle navigation' }).click()
  await fits(photo)
  await fits(emoji)
  await page.setViewportSize({ width: 390, height: 844 })
  await fits(photo)
  await fits(emoji)
  await nav.getByRole('button', { name: 'Planning' }).click()
  await fits(page.locator('.room-header .room-icon'))
  expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(390)
})

test('quoted replies render, persist, jump to originals and handle deleted sources', async ({ page }) => {
  const requests = await setup(page)
  await page.goto(appOrigin)
  const source = page.getByRole('article').filter({ hasText: 'Weekend photo walk?' })
  await source.hover()
  await source.getByRole('button', { name: 'Message options' }).click()
  await source.locator('.popover').getByRole('button', { name: 'Quote in reply' }).click()
  const draft = page.locator('.composer-quote')
  await expect(draft.getByText('Maya Chen')).toBeVisible()
  await expect(draft.getByText('Weekend photo walk?')).toBeVisible()
  await draft.getByRole('button', { name: 'Cancel quote' }).click()
  await expect(draft).toHaveCount(0)
  await source.hover()
  await source.getByRole('button', { name: 'Quote in reply' }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('Quoted answer')
  await page.getByRole('button', { name: 'Send message' }).click()
  const response = page.getByRole('article').filter({ hasText: 'Quoted answer' })
  await expect(response.getByRole('button', { name: 'Jump to quoted message' })).toBeVisible()
  await expect(composer).toBeFocused()
  expect(requests.find(item => item.name === 'send_message_with_quote').args).toMatchObject({ parent: null, quote: welcome })
  await page.reload()
  await response.getByRole('button', { name: 'Jump to quoted message' }).click()
  await expect(page.locator('#message-' + welcome)).toHaveClass(/highlight/)
  await page.locator('#message-' + welcome).hover()
  await page.locator('#message-' + welcome).getByRole('button', { name: 'Message options' }).click()
  await page.getByRole('button', { name: 'Remove message', exact: true }).click()
  await page.locator('#message-' + welcome).getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(response.getByText('Quoted message unavailable')).toBeVisible()
  await expect(response.getByText('Weekend photo walk?')).toHaveCount(0)
})

test('thread quote keeps parent and quote distinct and can reference a file-only message', async ({ page }) => {
  const requests = await setup(page)
  await page.goto(appOrigin)
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'trip.png', mimeType: 'image/png', buffer: image })
  await page.getByRole('button', { name: 'Send message' }).click()
  const original = page.getByRole('article').filter({ has: page.getByRole('button', { name: 'Preview trip.png' }) })
  await original.hover()
  await original.getByRole('button', { name: 'Reply in thread' }).click()
  const thread = page.getByRole('region', { name: 'Thread', exact: true })
  await thread.locator('.thread-original').hover()
  await thread.getByRole('button', { name: 'Quote in reply' }).click()
  await expect(thread.locator('.composer-quote').getByText('Attachment', { exact: true })).toBeVisible()
  const composer = thread.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('About this photo')
  await composer.press('Enter')
  await expect(composer).toBeFocused()
  await expect(thread.getByRole('button', { name: 'Jump to quoted message' }).getByText('Attachment', { exact: true })).toBeVisible()
  const { args } = requests.find(item => item.name === 'send_message_with_quote')
  expect(args.parent).toBe(args.quote)
  await thread.getByRole('button', { name: 'Jump to quoted message' }).click()
  await expect(thread.locator('.thread-original .highlight')).toBeVisible()
})

test('composer keeps drafts on failure and restores focus after keyboard and button sends', async ({ page }) => {
  const requests = await setup(page, true, { failFirstSend: true })
  await page.goto(appOrigin)
  const source = page.locator('#message-' + welcome)
  await source.hover()
  await source.getByRole('button', { name: 'Quote in reply' }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('First line')
  await composer.press('Shift+Enter')
  await page.keyboard.type('Second line')
  await expect(composer).toHaveValue('First line\nSecond line')
  await composer.press('Enter')
  await expect(page.getByText('Send rejected by test server.')).toBeVisible()
  await expect(page.locator('.composer-quote')).toBeVisible()
  await expect(composer).toHaveValue('First line\nSecond line')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(composer).toHaveValue('')
  await expect(composer).toBeFocused()
  await expect(page.locator('.composer-quote')).toHaveCount(0)
  await page.keyboard.type('Next message')
  await composer.press('Enter')
  await expect(page.getByRole('article').getByText('Next message', { exact: true })).toBeVisible()
  await expect(composer).toHaveValue('')
  await expect(composer).toBeFocused()
  const sends = requests.filter(call => call.name === 'send_message_with_quote')
  expect(sends[0].args.message).toBe(sends[1].args.message)
  expect(sends[1].args.quote).toBe(welcome)
  expect(sends[1].args.content).toBe('First line\nSecond line')
})

test('a successful send leaves focus in a dialog opened while sending', async ({ page }) => {
  let release
  const waiting = new Promise(resolve => { release = resolve })
  await setup(page, true, { beforeSend: () => waiting })
  await page.goto(appOrigin)
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('Sent in background')
  await composer.press('Enter')
  await expect(composer).toHaveAttribute('readonly', '')
  await page.getByRole('button', { name: 'Account settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Account settings' })
  const name = dialog.getByLabel('Display name')
  await name.focus()
  release()
  await expect(composer).toHaveValue('')
  await expect(name).toBeFocused()
})

test('tapping Send for an attachment on mobile does not open the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  await page.goto(appOrigin)
  await page.getByRole('button', { name: 'Photo club', exact: true }).click()
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'mobile.png', mimeType: 'image/png', buffer: image })
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByRole('button', { name: 'Preview mobile.png' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).not.toBeFocused()
})

test('a forwarded Cloudflare fragment survives a simulated Google PKCE sign-in for a new member', async ({ page }) => {
  const requests = await setup(page, false, { role: 'invite', redirectJoin: true, oauth: true })
  await page.goto(appOrigin + '/join#invite=' + invitationToken)
  await expect(page).toHaveURL(appOrigin + '/')
  await expect(page.getByRole('heading', { name: 'You’re invited.' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign in with Google' }).click()
  await expect(page.getByRole('region', { name: 'Planning' })).toBeVisible()
  await expect(page).toHaveURL(appOrigin + '/?space=' + projects)
  expect(requests.find(item => item.name === 'exchange_pkce').args.auth_code).toBe('fixture-pkce')
  expect(requests.find(item => item.name === 'accept_space_email_invite').args.token).toBe(invitationToken)
})

test('an existing session can redeem a redirected link or open another invite fragment in the same tab', async ({ page }) => {
  const requests = await setup(page, true, { role: 'member', redirectJoin: true })
  await page.goto(appOrigin + '/')
  await expect(page.getByRole('region', { name: 'Photo club' })).toBeVisible()
  await page.goto(appOrigin + '/join#invite=' + invitationToken)
  await expect(page.getByRole('region', { name: 'Planning' })).toBeVisible()
  await expect(page).toHaveURL(appOrigin + '/?space=' + projects)
  expect(requests.filter(item => item.name === 'accept_space_email_invite')).toHaveLength(1)
  const secondToken = 'b'.repeat(64)
  await page.evaluate(token => { globalThis.location.hash = 'invite=' + token }, secondToken)
  await expect.poll(() => requests.filter(item => item.name === 'accept_space_email_invite').map(item => item.args.token)).toEqual([invitationToken, secondToken])
  await expect(page).toHaveURL(appOrigin + '/?space=' + projects)
})

test('direct sign-in shows multiple verified invitations and supports decline and join', async ({ page }) => {
  const requests = await setup(page, true, { role: 'invite', inbox: inboxFixture })
  await page.goto(appOrigin)
  await expect(page.getByRole('heading', { name: 'Your invitations' })).toBeVisible()
  const list = page.getByRole('list', { name: 'Pending space invitations' })
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await list.getByRole('listitem').filter({ hasText: 'Photo club' }).getByRole('button', { name: 'Decline invitation' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(list.getByText('Ari Kim', { exact: false })).toBeVisible()
  await list.getByRole('button', { name: 'Join space' }).click()
  await expect(page.getByRole('region', { name: 'Planning' })).toBeVisible()
  expect(requests.filter(item => item.name === 'respond_to_space_email_invite').map(item => item.args)).toEqual([
    { invite: 'pending-a', decline: true }, { invite: 'pending-b', decline: false },
  ])
})

test('active members can open pending invitations from the account menu', async ({ page }) => {
  await setup(page, true, { role: 'member', inbox: [inboxFixture[1]] })
  await page.goto(appOrigin)
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('button', { name: 'Your invitations (1)' }).click()
  const inbox = page.getByRole('dialog', { name: 'Your invitations' })
  await inbox.getByRole('button', { name: 'Join space' }).click()
  await expect(page.getByRole('region', { name: 'Planning' })).toBeVisible()
  await expect(inbox).toHaveCount(0)
})

for (const [status, copy] of [['expired', 'This invitation has expired.'], ['revoked', 'This invitation was revoked.']]) {
  test('invitation reports ' + status + ' and keeps account switching available', async ({ page }) => {
    await setup(page, true, { role: 'invite', invitationStatus: status, redirectJoin: true })
    await page.goto(appOrigin + '/join#invite=' + invitationToken)
    await expect(page.getByRole('alert')).toContainText(copy)
    await expect(page.getByRole('button', { name: 'Use a different Google account' })).toBeVisible()
  })
}

test('DM departure preserves history for the remaining participant and both leave menus confirm', async ({ page }) => {
  const requests = await setup(page, true, { role: 'member', existingChats: true })
  await page.goto(appOrigin)
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' })
  await nav.getByRole('button', { name: 'Maya Chen', exact: true }).click()
  await expect(page.getByText('Old direct history')).toBeVisible()
  await page.getByRole('button', { name: 'Conversation settings' }).click()
  await expect(page.getByRole('button', { name: 'Delete conversation' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Leave conversation', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: 'Leave conversation' })
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirmation).toHaveCount(0)

  requests.otherParticipantLeaves()
  await expect(page.getByText(/Maya Chen left the conversation/)).toBeVisible()
  await expect(page.getByText('Old direct history')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Files and media' })).toBeVisible()
  await nav.getByRole('button', { name: 'Maya Chen', exact: true }).click({ button: 'right' })
  await page.getByRole('button', { name: 'Leave conversation', exact: true }).click()
  await confirmation.getByRole('button', { name: 'Confirm leave' }).click()
  await expect(nav.getByRole('button', { name: 'Maya Chen', exact: true })).toHaveCount(0)
  expect(requests.find(item => item.name === 'leave_direct_conversation').args.room).toBe(initialDM)

  await page.locator('.sidebar-top').getByRole('button', { name: 'New chat' }).click()
  const chat = page.getByRole('dialog', { name: 'New chat' })
  await chat.getByRole('radio', { name: 'Maya Chen' }).check()
  await chat.getByRole('button', { name: 'Start conversation' }).click()
  await expect(page.getByRole('region', { name: 'Maya Chen' })).toBeVisible()
  await expect(page.getByText('Old direct history')).toHaveCount(0)
})

test('regular members see role pills without controls in dark mode', async ({ page }) => {
  await setup(page, true, { role: 'member', ownsSpace: false })
  await page.goto(appOrigin)
  await page.getByRole('button', { name: 'Use dark mode' }).click()
  await page.getByRole('button', { name: '2 members', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Photo club members' })
  await expect(dialog.locator('.space-role-pill')).toHaveCount(2)
  await expect(dialog.getByText('Owner', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: / role: / })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /Options for/ })).toHaveCount(0)
})

async function mockAudio(page, blocked = false) {
  await page.addInitScript(blocked => {
    const stats = { blocked, starts: 0, resumes: 0 }
    globalThis.testAudio = stats
    globalThis.AudioContext = class {
      state = 'suspended'
      destination = {}
      async resume() {
        stats.resumes++
        if (stats.blocked) throw new Error('Autoplay not allowed')
        this.state = 'running'
      }
      async decodeAudioData() { return {} }
      createBufferSource() { return { connect() {}, disconnect() {}, start() { stats.starts++ } } }
      async close() { this.state = 'closed' }
    }
  }, blocked)
}

const favicon = page => page.locator('#workspace-favicon')
const soundCount = page => page.evaluate(() => globalThis.testAudio.starts)
const summaryCount = requests => requests.filter(row => row.name === 'room_summary').length

test('simulated audio waits for a permitted gesture and filters historical, muted, own, edited and duplicate messages', async ({ page }) => {
  await mockAudio(page, true)
  const requests = await setup(page, true, { existingChats: true, unreadState: true, mutedRooms: [general, initialDM] })
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.document, 'hidden', { get: () => true })
    globalThis.document.hasFocus = () => false
  })
  await page.goto(appOrigin)
  await expect(favicon(page)).toHaveAttribute('href', '/jewgle-unread.png')
  expect(await soundCount(page)).toBe(0)
  const settings = page.getByRole('button', { name: 'Account settings' })
  await settings.click()
  const dialog = page.getByRole('dialog', { name: 'Account settings' })
  await expect(dialog.getByLabel('Notification sounds')).toBeChecked()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  let previous = summaryCount(requests)
  requests.incoming(projects)
  await expect.poll(() => summaryCount(requests)).toBeGreaterThan(previous)
  expect(await soundCount(page)).toBe(0)
  await page.evaluate(() => { globalThis.testAudio.blocked = false })
  await settings.click()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  previous = summaryCount(requests)
  requests.incoming(general)
  requests.incoming(initialDM)
  requests.incoming(projects, me)
  requests.incoming(projects, member, crypto.randomUUID(), 'UPDATE')
  requests.incoming(projects, member, crypto.randomUUID(), 'DELETE')
  await expect.poll(() => summaryCount(requests)).toBeGreaterThan(previous)
  expect(await soundCount(page)).toBe(0)
  const fresh = requests.incoming(projects)
  await expect.poll(() => soundCount(page)).toBe(1)
  previous = summaryCount(requests)
  requests.incoming(projects, member, fresh)
  requests.incoming(projects)
  await expect.poll(() => summaryCount(requests)).toBeGreaterThan(previous)
  expect(await soundCount(page)).toBe(1)

  await settings.click()
  await dialog.getByLabel('Notification sounds').uncheck()
  await expect(dialog.getByLabel('Notification sounds')).toBeEnabled()
  expect(requests.find(row => row.name === 'set_notification_sounds').args).toEqual({ enabled: false })
  await page.reload()
  await settings.click()
  await expect(dialog.getByLabel('Notification sounds')).not.toBeChecked()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  previous = summaryCount(requests)
  requests.incoming(projects)
  await expect.poll(() => summaryCount(requests)).toBeGreaterThan(previous)
  expect(await soundCount(page)).toBe(0)
  expect(requests.filter(row => row.name === 'mark_read')).toHaveLength(0)
})

test('same-browser tabs deduplicate simulated audio with shared message claims', async ({ page, context }) => {
  const second = await context.newPage()
  await mockAudio(page)
  await mockAudio(second)
  const [firstEvents, secondEvents] = await Promise.all([
    setup(page, true, { existingChats: true }), setup(second, true, { existingChats: true }),
  ])
  await Promise.all([page.goto(appOrigin), second.goto(appOrigin)])
  for (const tab of [page, second]) {
    await tab.getByRole('button', { name: 'Account settings' }).click()
    await tab.getByRole('dialog', { name: 'Account settings' }).getByRole('button', { name: 'Close', exact: true }).click()
  }
  const id = firstEvents.incoming(initialDM)
  secondEvents.incoming(initialDM, member, id)
  await expect.poll(async () => (await soundCount(page)) + (await soundCount(second))).toBe(1)
})

test('the real Chromium Web Audio engine plays decoded samples from the bundled chime', async ({ page }) => {
  await page.addInitScript(() => {
    const create = globalThis.AudioContext.prototype.createBufferSource
    globalThis.AudioContext.prototype.createBufferSource = function () {
      const source = create.call(this)
      const start = source.start.bind(source)
      const analyser = this.createAnalyser()
      analyser.fftSize = 1024
      source.connect(analyser)
      analyser.connect(this.destination)
      source.start = () => {
        start()
        const samples = new Float32Array(analyser.fftSize)
        const timer = globalThis.setInterval(() => {
          analyser.getFloatTimeDomainData(samples)
          if (samples.some(sample => Math.abs(sample) > .01)) globalThis.renderedNotificationSound = true
        }, 12)
        source.addEventListener('ended', () => { globalThis.clearInterval(timer); analyser.disconnect() })
      }
      return source
    }
  })
  const requests = await setup(page)
  await page.goto(appOrigin)
  const loadedAudio = page.waitForResponse('**/message-chime.wav')
  await page.getByRole('button', { name: 'Account settings' }).click()
  await loadedAudio
  await page.getByRole('dialog', { name: 'Account settings' }).getByRole('button', { name: 'Close', exact: true }).click()
  requests.incoming(projects)
  await expect.poll(() => page.evaluate(() => globalThis.renderedNotificationSound)).toBe(true)
})

test('favicon initializes and clears from read state while muted conversations retain their unread count', async ({ page }) => {
  const requests = await setup(page, true, { existingChats: true, unreadState: true, mutedRooms: [initialDM, legacyGroup] })
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.document, 'hidden', { get: () => true })
    globalThis.document.hasFocus = () => false
  })
  await page.goto(appOrigin)
  await expect(favicon(page)).toHaveAttribute('href', '/jewgle-unread.png')
  requests.incoming(general)
  await expect(page.getByRole('button', { name: /Photo club, [12] unread/ })).toBeVisible()
  requests.read(projects)
  await expect(page.getByRole('button', { name: 'Planning', exact: true })).toBeVisible()
  await expect(favicon(page)).toHaveAttribute('href', '/jewgle-unread.png')
  requests.read(general)
  await expect(favicon(page)).toHaveAttribute('href', '/jewgle.png')
  await expect(page.getByRole('button', { name: 'Maya Chen, 1 unread', exact: true })).toBeVisible()
  requests.incoming(projects)
  await expect(favicon(page)).toHaveAttribute('href', '/jewgle-unread.png')
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible()
  await expect(favicon(page)).toHaveAttribute('href', '/jewgle.png')
})

test('the full emoji palette inserts at the cursor and reactions keep historical bold rendering', async ({ page }) => {
  const requests = await setup(page, true, { unreadState: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(appOrigin)
  await page.getByRole('button', { name: /Planning/ }).click()
  await expect(page.locator('article strong')).toHaveText('Historical bold')
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveCount(0)
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('a z')
  await composer.evaluate(node => node.setSelectionRange(1, 1))
  const picker = page.getByRole('group', { name: 'Emoji picker' })
  for (const [index, [, name]] of emojiChoices.entries()) {
    await page.getByRole('button', { name: 'Insert emoji' }).click()
    if (index === 0) {
      await expect(picker.getByRole('button')).toHaveCount(50)
      const bounds = await picker.boundingBox()
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(844)
    }
    await picker.getByRole('button', { name, exact: true }).click()
    await expect(composer).toBeFocused()
  }
  await expect(composer).toHaveValue('a' + emojiChoices.map(([symbol]) => symbol).join('') + ' z')
  const historical = page.getByRole('article').filter({ hasText: 'Historical bold' })
  await historical.hover()
  await historical.getByRole('button', { name: 'Add reaction' }).click()
  const reactions = page.getByRole('group', { name: 'Emoji reactions' })
  await expect(reactions.getByRole('button')).toHaveCount(50)
  await reactions.getByRole('button', { name: 'Moai' }).click()
  await expect.poll(() => requests.filter(row => row.name === 'set_reaction').length).toBe(1)
  await expect(historical.getByRole('button', { name: '🗿 1 reactions' })).toBeVisible()
  expect(requests.find(row => row.name === 'set_reaction').args.symbol).toBe('🗿')
})
