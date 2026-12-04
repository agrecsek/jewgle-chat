import { useCallback, useEffect, useState } from 'react'
import { MailPlus } from 'lucide-react'
import { errorText, rpc, supabase } from './api'
import { dayLabel } from './types'

type Candidate = { id: string; display_name: string }
type Invitation = { id: string; recipient: string; status: 'pending' | 'accepted' | 'expired' | 'revoked'; delivery: 'sending' | 'sent' | 'failed'; expires_at: string }

const outcomes: Record<string, string> = {
  sent: 'Invitation sent.',
  failed: 'Email delivery failed. Use Retry beside the invitation.',
  duplicate: 'An invitation already exists for this recipient. Use Resend or Retry.',
  already_member: 'This person already belongs to the space.',
  invalid_email: 'Enter a valid email address.',
  unavailable: 'This recipient or invitation is unavailable.',
  cooldown: 'Wait at least one minute before resending.',
  rate_limit: 'Invitation limit reached. Try again later.',
  request_failed: 'The invitation could not be prepared. Try again.',
}

export function SpaceInvitations({ room, archived = false }: { room: string; archived?: boolean }) {
  const [invitations, setInvitations] = useState<Invitation[]>([])
  const [people, setPeople] = useState<Candidate[]>([])
  const [selected, setSelected] = useState<Candidate[]>([])
  const [search, setSearch] = useState('')
  const [emails, setEmails] = useState('')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<string[]>([])
  const [error, setError] = useState('')
  const [revoke, setRevoke] = useState<Invitation>()
  const refresh = useCallback(async () => {
    setInvitations(await rpc<Invitation[]>('space_email_invitations', { room }))
  }, [room])
  useEffect(() => {
    void refresh().catch(failure => setError(errorText(failure)))
    void rpc<Candidate[]>('space_member_candidates').then(setPeople).catch(failure => setError(errorText(failure)))
  }, [refresh])
  const suggestions = search.trim() ? people.filter(person =>
    person.display_name.toLowerCase().includes(search.trim().toLowerCase()) &&
    !selected.some(value => value.id === person.id)).slice(0, 6) : []
  const recipients = [...new Set(emails.toLowerCase().split(/[\s,;]+/).filter(Boolean))]
  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setResults([])
    try { await action(); await refresh() }
    catch (failure) { setError(errorText(failure)) }
    finally { setBusy(false) }
  }
  async function send(resend?: string) {
    const body = resend ? { room, resend } : { room, emails: recipients, members: selected.map(person => person.id) }
    const { error: invokeError, data } = await supabase.functions.invoke<{ results: { status: string }[] }>('space-invitations', { body })
    if (invokeError) {
      let message = 'Could not send invitations. Try again.'
      if (invokeError.context instanceof Response) {
        const payload = await invokeError.context.json().catch(() => null)
        if (typeof payload?.error === 'string') message = payload.error
      }
      throw new Error(message)
    }
    const summary = new Map<string, number>()
    for (const item of data?.results ?? []) summary.set(item.status, (summary.get(item.status) ?? 0) + 1)
    setResults([...summary].map(([status, count]) => (count > 1 ? count + ' · ' : '') + (outcomes[status] ?? outcomes.request_failed)))
    if (!resend && (summary.has('sent') || summary.has('failed'))) { setEmails(''); setSelected([]); setSearch('') }
  }
  return <div className="stack-form invitation-panel">
    {!archived && <form className="stack-form" onSubmit={event => {
      event.preventDefault()
      if (recipients.some(email => email.length > 254 || !/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(email))) {
        setError('Enter valid email addresses.'); return
      }
      void perform(() => send())
    }}>
      <label>Email addresses<textarea rows={2} value={emails} maxLength={2550} placeholder="name@example.com" aria-describedby="invite-address-help" onChange={event => setEmails(event.target.value)} /></label>
      <small id="invite-address-help" className="space-setting-help">Use commas or new lines to add up to 10 people. Invitations must be accepted using the same verified Google email.</small>
      <label>Find workspace members<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search by display name" /></label>
      {suggestions.length > 0 && <ul className="admin-list" aria-label="Matching members">{suggestions.map(person => <li key={person.id}>
        <button type="button" className="secondary" onClick={() => { setSelected(current => [...current, person]); setSearch('') }}>{person.display_name}</button>
      </li>)}</ul>}
      {selected.length > 0 && <div className="admin-actions" aria-label="Selected members">{selected.map(person =>
        <button key={person.id} type="button" className="secondary" aria-label={'Remove ' + person.display_name} onClick={() => setSelected(values => values.filter(value => value.id !== person.id))}>{person.display_name} ×</button>)}</div>}
      <button className="primary" disabled={busy || recipients.length + selected.length < 1 || recipients.length + selected.length > 10}><MailPlus size={16} /> Send invitations</button>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {results.length > 0 && <div className="form-feedback" role="status">{results.map(item => <p key={item}>{item}</p>)}</div>}
    <h4>Email invitations</h4>
    {invitations.length === 0 && <p className="space-setting-help">No email invitations yet.</p>}
    {revoke && <div className="confirmation">
      <span>Revoke the invitation for {revoke.recipient}?</span>
      <button type="button" className="danger" disabled={busy} onClick={() => {
        void perform(async () => { await rpc('revoke_space_email_invite', { room, invite: revoke.id }); setRevoke(undefined) })
      }}>Confirm revocation</button>
      <button type="button" className="secondary" onClick={() => setRevoke(undefined)}>Cancel</button>
    </div>}
    <ul className="admin-list">{invitations.map(invitation => {
      const canAct = invitation.status === 'pending' || invitation.status === 'expired'
      return <li key={invitation.id}>
        <span><b>{invitation.recipient}</b><small>{invitation.status[0].toUpperCase() + invitation.status.slice(1)}
          {invitation.status === 'pending' && ' · ' + (invitation.delivery === 'failed' ? 'Delivery failed' : invitation.delivery === 'sending' ? 'Sending' : 'Sent')}
          {canAct && ' · ' + dayLabel(invitation.expires_at)}</small></span>
        {canAct && <>
          {!archived && <button type="button" className="secondary" disabled={busy}
            onClick={() => void perform(() => send(invitation.id))}>{invitation.delivery === 'failed' ? 'Retry' : 'Resend'}</button>}
          <button type="button" className="secondary" disabled={busy} onClick={() => setRevoke(invitation)}>Revoke</button>
        </>}
      </li>
    })}</ul>
  </div>
}
