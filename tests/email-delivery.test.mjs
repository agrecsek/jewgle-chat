import assert from 'node:assert/strict'
import test from 'node:test'
import { deliverInvitation, invitationEmail } from '../supabase/functions/space-invitations/email.ts'

import { gmailDelivery, gmailSendScope } from '../supabase/functions/space-invitations/gmail.ts'

const origin = 'https://jewgle-chat.pages.dev'
const token = 'a'.repeat(64)

test('invitation email uses the Jewgle logo, escapes names and puts the token in the join link fragment', () => {
  const email = invitationEmail(origin, token, '<Maya> & Friends', 'Photo "Club"\r\n')
  assert.match(email.html, /jewgle\.png/)
  assert.match(email.html, /&lt;Maya&gt; &amp; Friends/)
  assert.match(email.html, /Photo &quot;Club&quot;/)
  assert.match(email.html, /Join space/)
  assert.match(email.subject, /^[^\r\n]+$/)
  const join = new URL(email.text.match(/https:\/\/\S+/)[0])
  assert.equal(join.pathname, '/join')
  assert.equal(join.search, '')
  assert.equal(join.hash, '#invite=' + token)
})

test('delivery reports provider rejection or network failure and supports retry', async () => {
  const email = invitationEmail(origin, token, 'Maya', 'Photo club')
  const send = request => deliverInvitation('test-key', 'Jewgle Chat <invites@example.org>', 'guest@example.net', 'generation-id', email, request)
  assert.equal(await send(async () => new Response('Rejected', { status: 429 })), false)
  assert.equal(await send(async () => { throw new Error('Network failure') }), false)
  assert.equal(await send(async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails')
    assert.equal(options.headers.Authorization, 'Bearer test-key')
    assert.equal(options.headers['Idempotency-Key'], 'generation-id')
    assert.deepEqual(JSON.parse(options.body).to, ['guest@example.net'])
    assert.ok(!options.body.includes('test-key'))
    return new Response('{}', { status: 200 })
  }), true)
})

const sender = {
  from: 'jewgle.invites@gmail.com', clientId: 'test-client',
  clientSecret: 'test-secret', refreshToken: 'test-refresh',
}
const oauthUrl = 'https://oauth2.googleapis.com/token'
const gmailUrl = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
const access = () => Response.json({ access_token: 'test-access', scope: gmailSendScope })

test('Gmail refreshes once per batch and sends private UTF-8 multipart invitations through HTTPS', async () => {
  const calls = []
  const send = gmailDelivery(sender, async (url, options) => {
    calls.push({ url, options })
    return url === oauthUrl ? access() : Response.json({ id: 'gmail-message' })
  })
  const email = invitationEmail(origin, token, 'Maya 🌻', '写真 📸 '.repeat(15))
  assert.equal(await send('first@example.net', email), 'sent')
  assert.equal(await send('second@example.net', email), 'sent')
  assert.deepEqual(calls.map(call => call.url), [oauthUrl, gmailUrl, gmailUrl])
  assert.deepEqual(Object.fromEntries(calls[0].options.body.entries()), {
    client_id: 'test-client', client_secret: 'test-secret', refresh_token: 'test-refresh', grant_type: 'refresh_token',
  })
  for (const [{ options }, to] of [[calls[1], 'first@example.net'], [calls[2], 'second@example.net']]) {
    assert.equal(options.headers.Authorization, 'Bearer test-access')
    assert.equal(options.redirect, 'error')
    const { raw } = JSON.parse(options.body)
    assert.match(raw, /^[A-Za-z0-9_-]+$/)
    const mime = Buffer.from(raw, 'base64url').toString('utf8')
    assert.ok(mime.includes('From: Jewgle Chat <' + sender.from + '>\r\nTo: <' + to + '>\r\n'))
    assert.equal(mime.match(/^To:/gm).length, 1)
    assert.doesNotMatch(mime, /test-(secret|refresh|access)|^(Cc|Bcc):/m)
    const boundary = mime.match(/boundary="([^"]+)"/)[1]
    const [plain, html] = mime.split('--' + boundary).slice(1, 3)
    const decodePart = part => Buffer.from(part.split('\r\n\r\n')[1].trim(), 'base64').toString('utf8')
    assert.equal(decodePart(plain).replace(/\r\n/g, '\n'), email.text)
    assert.equal(decodePart(html).replace(/\r\n/g, '\n'), email.html)
    const subject = [...mime.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map(word => Buffer.from(word[1], 'base64').toString()).join('')
    assert.equal(subject, email.subject)
  }
})

test('Gmail rejects header injection, token failures and wider grants, and allows a new attempt after send failure', async () => {
  const email = invitationEmail(origin, token, 'Maya', 'Photo club')
  const calls = []
  const rejecting = gmailDelivery(sender, async url => {
    calls.push(url)
    return Response.json({ error: 'invalid_grant' }, { status: 400 })
  })
  assert.equal(await rejecting('guest@example.net\r\nBcc: uninvited@example.net', email), 'invalid_mailbox')
  assert.deepEqual(calls, [])
  assert.equal(await rejecting('guest@example.net', email), 'gmail_oauth_failed')
  assert.deepEqual(calls, [oauthUrl])

  const broader = gmailDelivery(sender, async url => {
    assert.equal(url, oauthUrl)
    return Response.json({ access_token: 'test-access', scope: gmailSendScope + ' https://mail.google.com/' })
  })
  assert.equal(await broader('guest@example.net', email), 'gmail_oauth_failed')

  let sends = 0
  const request = async url => {
    if (url === oauthUrl) return access()
    sends++
    return sends === 1 ? new Response('over quota', { status: 429 }) : Response.json({ id: 'ok' })
  }
  assert.equal(await gmailDelivery(sender, request)('guest@example.net', email), 'gmail_send_failed')
  assert.equal(sends, 1)
  assert.equal(await gmailDelivery(sender, request)('guest@example.net', email), 'sent')
  assert.equal(sends, 2)
})
