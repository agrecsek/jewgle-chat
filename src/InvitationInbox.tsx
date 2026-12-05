import { useState } from 'react'
import { Mail } from 'lucide-react'
import { dayLabel } from './types'

export type PendingInvitation = { id: string; space_name: string; inviter: string; expires_at: string }
export type InvitationResult = { status: string; space_id?: string; role?: 'member' | 'admin' }
export const invitationErrors: Record<string, string> = {
  invalid_token: 'This invitation link is missing or invalid. You can check Your invitations below.',
  expired: 'This invitation has expired. Ask a space owner for a new one.',
  revoked: 'This invitation was revoked.',
  already_accepted: 'This invitation has already been accepted.',
  declined: 'This invitation was declined.',
  wrong_account: 'Use the Google account that matches the email address on the invitation.',
  identity: 'A verified Google email address is required.',
  disabled: 'This account no longer has workspace access.',
  closed: 'New workspace registrations are closed. Contact the space owner.',
  rate_limit: 'Too many invitation attempts. Try again in 15 minutes.',
  enrollment_failed: 'Your workspace or space membership could not be created. Contact the administrator.',
  server_error: 'A temporary server error prevented us from checking the invitation. Try again.',
  unavailable: 'This invitation or space is no longer available.',
}
// Log only fixed stage/status labels. Provider and RPC error objects can contain
// request data and are deliberately excluded.
export function logInvitation(stage: 'link' | 'inbox' | 'membership' | 'respond', status: string) {
  console.warn('[jewgle invitation]', stage, Object.hasOwn(invitationErrors, status) ? status : 'server_error')
}

export function InvitationInbox({ invitations, respond }: {
  invitations: PendingInvitation[]
  respond: (id: string, decline: boolean) => Promise<void>
}) {
  const [busy, setBusy] = useState('')
  const [feedback, setFeedback] = useState('')
  async function submit(id: string, decline: boolean) {
    setBusy(id)
    setFeedback('')
    try { await respond(id, decline) }
    catch (error) { setFeedback(error instanceof Error ? error.message : invitationErrors.server_error) }
    finally { setBusy('') }
  }
  return <div className="inbox-invitations">
    {feedback && <p className="form-error" role="alert">{feedback}</p>}
    {!invitations.length && <p>No pending invitations.</p>}
    <ul aria-label="Pending space invitations">{invitations.map(item => <li key={item.id}>
      <Mail size={18} aria-hidden="true" />
      <div><b>{item.space_name}</b><p>Invited by {item.inviter} · Expires {dayLabel(item.expires_at)}</p></div>
      <div className="admin-actions">
        <button type="button" className="primary" disabled={!!busy} onClick={() => void submit(item.id, false)}>Join space</button>
        <button type="button" className="secondary" disabled={!!busy} onClick={() => void submit(item.id, true)}>Decline invitation</button>
      </div>
    </li>)}</ul>
  </div>
}
