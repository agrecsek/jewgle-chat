import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { test, expect } from '@playwright/test'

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
const general = '41739cd3-fc88-4bd8-b486-9295b9f3a768'
const projects = '8188a3e9-42a0-4a05-bca0-3e6db9c1636d'
const welcome = 'f2d8de00-3927-4437-a7df-d0e5d41d8570'
const invitationToken = 'a'.repeat(64)
const now = () => new Date().toISOString()
const entry = (id, body, sender = me, parent = null) => ({
  id, conversation_id: general, parent_id: parent, sender_id: sender, body,
  mention_ids: [], created_at: now(), edited_at: null, deleted_at: null,
})
const fixtureUser = { id: me, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'google' }, user_metadata: {} }

async function setup(page, signedIn = true, { emptySpaces = false, role = 'admin', failFirstUpload = false, failFirstInvitation = false, invitationStatus = 'accepted' } = {}) {
  const spaces = emptySpaces ? [] : [
    { id: general, name: 'Photo club', icon: '#', description: '', join_by_default: false },
    { id: projects, name: 'Planning', icon: '✦', description: '', join_by_default: false },
  ]
  const roomMembers = spaces.flatMap(space => [me, member].map(user_id => ({
    conversation_id: space.id, user_id, removed_at: null, muted: false, pinned: false,
  })))
  const people = [{ id: me, display_name: 'Sam Lee' }, { id: member, display_name: 'Maya Chen' }]
  const archived = new Set()
  const messages = [entry(welcome, 'Weekend photo walk?', member)]
  const files = []
  const requests = []
  let failInvitation = failFirstInvitation
  const invitations = []
  let failUpload = failFirstUpload
  await page.route(appOrigin + '/**', async route => {
    const url = new URL(route.request().url())
    const cleanPaths = { '/': '/index.html', '/join': '/index.html', '/auth/callback': '/index.html', '/privacy': '/privacy.html', '/terms': '/terms.html' }
    const pathname = cleanPaths[url.pathname] ?? url.pathname
    const file = resolve(buildPath, '.' + pathname)
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' }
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
      const changes = message.payload?.config?.postgres_changes?.map((change, index) => ({ ...change, id: index })) ?? []
      const payload = { status: 'ok', response: { postgres_changes: changes } }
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
    if (url.pathname.startsWith('/auth/')) return reply(fixtureUser)
    if (url.pathname.includes('/rpc/')) {
      const args = request.postDataJSON()
      requests.push({ name: path, args })
      if (path === 'membership') return reply(role)
      if (path === 'space_member_candidates') return reply(people)
      if (path === 'create_space') {
        const id = '78afd879-8113-46f4-901b-f888b424f39e'
        spaces.push({ id, name: args.space_name, icon: args.space_icon, description: args.details, join_by_default: args.default_join })
        for (const user_id of [me, ...args.initial_members]) roomMembers.push({ conversation_id: id, user_id, removed_at: null, muted: false, pinned: false })
        return reply(id)
      }
      if (path === 'manage_space') {
        const index = spaces.findIndex(item => item.id === args.room)
        if (args.operation === 'archive') archived.add(args.room)
        if (args.operation === 'restore') archived.delete(args.room)
        if (args.operation === 'delete') spaces.splice(index, 1)
        if (args.operation === 'update') spaces[index].name = args.space_name
        return reply(args.room)
      }
      if (path === 'change_space_member') {
        const existing = roomMembers.find(item => item.conversation_id === args.room && item.user_id === args.account)
        if (existing) existing.removed_at = args.add_member ? null : now()
        return reply(null)
      }
      if (path === 'message_page') return reply(messages.filter(item => item.conversation_id === args.room && item.parent_id === args.parent).reverse())
      if (path === 'send_message') {
        const sent = entry(args.message, args.content, me, args.parent)
        messages.push(sent)
        for (const file of files) if (args.attachment_ids.includes(file.id)) file.message_id = sent.id
        return reply(sent)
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
      if (path === 'accept_space_email_invite') return reply({ status: invitationStatus, space_id: projects, role })
      if (path === 'room_summary') return reply([{ conversation_id: general, unread: 0, read_at: now(), last_message: now() }])
      return reply(null)
    }
    if (path === 'conversations') return reply(spaces.map(space => ({ id: space.id, kind: 'space', title: space.name, created_by: me, deleted_at: null, archived_at: archived.has(space.id) ? now() : null })))
    if (path === 'spaces') return reply(spaces)
    if (path === 'profiles') return reply(people.map(person => ({ ...person, status: '', availability: 'online', avatar_url: null, avatar_path: null })))
    if (path === 'conversation_members') return reply(roomMembers.filter(item => !item.removed_at))
    if (path === 'app_settings') return reply({ registrations_open: true, image_bytes: 5242880, file_bytes: 10485760, video_bytes: 26214400,
      attachments_per_message: 5, storage_budget: 891289600, allowed_extensions: ['png', 'gif', 'webp', 'txt', 'pdf'] })
    if (path === 'message_attachments') return reply(files.filter(file => file.message_id))
    if (path === 'user_settings') return reply({ desktop_notifications: false })
    return reply([])
  })
  if (signedIn) {
    const payload = Buffer.from(JSON.stringify({ sub: me, exp: Math.floor(Date.now() / 1000) + 3600, role: 'authenticated' })).toString('base64url')
    await page.addInitScript(({ fixtureUser, payload }) => {
      localStorage.setItem('sb-fixture-auth-token', JSON.stringify({
        access_token: 'eyJhbGciOiJIUzI1NiJ9.' + payload + '.test', refresh_token: 'fixture-session',
        user: fixtureUser, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer',
      }))
    }, { fixtureUser, payload })
  }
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
  await expect(manage.getByText('Owner', { exact: true })).toBeVisible()
  await manage.getByLabel('Name', { exact: true }).fill('Weekend trails')
  await manage.getByRole('button', { name: 'Save space' }).click()
  await expect(manage.getByText('Space saved.')).toBeVisible()
  await manage.getByRole('button', { name: 'Archive' }).click()
  await expect(manage.getByRole('button', { name: 'Restore' })).toBeVisible()
  await manage.getByRole('button', { name: 'Restore' }).click()
  await expect(manage.getByText('Space restored.')).toBeVisible()
  await manage.getByRole('button', { name: 'Delete space' }).click()
  await expect(manage.getByText(/Messages and files will remain stored/)).toBeVisible()
  await manage.getByRole('button', { name: 'Confirm' }).click()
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
