import type { invitationEmail } from './email.ts'

export const gmailSendScope = 'https://www.googleapis.com/auth/gmail.send'
export const gmailSenderPattern = /^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/i
const mailbox = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i
const encoder = new TextEncoder()
const crlf = '\r\n'
type Email = ReturnType<typeof invitationEmail>
type GmailCredentials = { from: string; clientId: string; clientSecret: string; refreshToken: string }

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function subjectHeader(value: string): string {
  // Fold UTF-8 encoded words without splitting code points.
  const words = []
  let bytes: number[] = []
  for (const char of value) {
    const encoded = encoder.encode(char)
    if (bytes.length + encoded.length > 42) {
      words.push(base64(Uint8Array.from(bytes)))
      bytes = []
    }
    bytes.push(...encoded)
  }
  if (bytes.length) words.push(base64(Uint8Array.from(bytes)))
  return words.map(word => '=?UTF-8?B?' + word + '?=').join(crlf + ' ')
}

function gmailMessage(from: string, to: string, email: Email): string {
  const boundary = 'jewgle-' + crypto.randomUUID()
  const part = (format: string, body: string) => [
    '--' + boundary,
    'Content-Type: text/' + format + '; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...(base64(encoder.encode(body.replace(/\r?\n/g, crlf))).match(/.{1,76}/g) ?? []),
  ]
  const mime = [
    'From: Jewgle Chat <' + from + '>',
    'To: <' + to + '>',
    'Subject:' + crlf + ' ' + subjectHeader(email.subject),
    'Date: ' + new Date().toUTCString().replace('GMT', '+0000'),
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative;' + crlf + ' boundary="' + boundary + '"',
    '',
    ...part('plain', email.text),
    ...part('html', email.html),
    '--' + boundary + '--',
    '',
  ].join(crlf)
  return base64(encoder.encode(mime)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function gmailDelivery(credentials: GmailCredentials, request = fetch) {
  // Reuse one refresh per invitation batch. The Edge Function creates this
  // sender only for the current request and never returns token data.
  let access: Promise<string | undefined> | undefined

  async function refresh() {
    try {
      const reply = await request('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          refresh_token: credentials.refreshToken,
          grant_type: 'refresh_token',
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      })
      if (!reply.ok) {
        await reply.body?.cancel()
        return
      }
      const token = await reply.json()
      if (token.scope !== undefined && token.scope !== gmailSendScope) return
      if (typeof token.access_token === 'string' && /^[\x21-\x7e]+$/.test(token.access_token)) return token.access_token
    } catch {
      // Return a safe stage label without OAuth response data or secrets.
    }
  }

  return async (to: string, email: Email) => {
    if (!gmailSenderPattern.test(credentials.from) || !mailbox.test(to) || to.length > 254 || /[\r\n]/.test(credentials.from + to)) return 'invalid_mailbox'
    const token = await (access ??= refresh())
    if (!token) return 'gmail_oauth_failed'
    try {
      const result = await request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: gmailMessage(credentials.from, to, email) }),
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      })
      await result.body?.cancel()
      return result.ok ? 'sent' : 'gmail_send_failed'
    } catch {
      // A timed-out send may have reached Gmail. Let the owner retry explicitly.
      return 'gmail_send_failed'
    }
  }
}
