function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)
}

export function invitationEmail(origin: string, token: string, inviter: string, space: string) {
  const url = origin + '/join#invite=' + token
  const subject = 'Join ' + space.replace(/[\r\n]+/g, ' ') + ' on Jewgle Chat'
  const text = `${inviter} invited you to join ${space} on Jewgle Chat.\n\nJoin space: ${url}\n\nSign in with the Google account that received this email. This invitation expires in seven days. If you did not expect it, you can ignore this email.`
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f6fbf8;padding:24px 12px;font:16px/1.6 Arial,sans-serif;color:#23483a">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:auto;background:white;border:1px solid #dcebe2;border-radius:16px">
      <tr><td style="padding:26px 32px;border-bottom:1px solid #dcebe2">
        <img src="${escapeHtml(origin)}/jewgle.png" width="36" height="36" alt="" style="vertical-align:middle;margin-right:10px">
        <strong style="vertical-align:middle;font-size:18px">Jewgle Chat</strong>
      </td></tr>
      <tr><td style="padding:28px 32px">
        <h1 style="margin:0 0 12px;color:#163127;font-size:26px;line-height:1.2">Join ${escapeHtml(space)}</h1>
        <p style="margin:0 0 24px">${escapeHtml(inviter)} invited you to this space on Jewgle Chat.</p>
        <p style="margin:0 0 24px"><a href="${escapeHtml(url)}" style="display:inline-block;padding:11px 22px;color:#fff;background:#1f5e49;border-radius:9px;font-weight:bold;text-decoration:none">Join space</a></p>
        <p style="margin:0;color:#425a50">Sign in with the Google account that received this email. The invitation expires in seven days.</p>
      </td></tr>
      <tr><td style="padding:16px 32px;border-top:1px solid #dcebe2;font-size:14px;color:#425a50">If you did not expect this invitation, you can ignore it.</td></tr>
    </table>
  </body></html>`
  return { subject, text, html }
}

export async function deliverInvitation(apiKey: string, from: string, to: string, revision: string, email: ReturnType<typeof invitationEmail>, request = fetch): Promise<boolean> {
  try {
    const response = await request('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'Idempotency-Key': revision },
      body: JSON.stringify({ from, to: [to], ...email }),
      signal: AbortSignal.timeout(6000),
    })
    if (response.body) await response.body.cancel()
    return response.ok
  } catch {
    return false
  }
}
