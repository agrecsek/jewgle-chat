import assert from 'node:assert/strict'
import test from 'node:test'
import { deliverInvitation, invitationEmail } from '../supabase/functions/space-invitations/email.ts'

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
