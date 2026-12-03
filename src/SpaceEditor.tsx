import { useEffect, useState } from 'react'
import { Archive, Download, Plus, Trash2 } from 'lucide-react'
import { errorText, rpc, saveBlob } from './api'
import type { Member, Message, Room, Space } from './types'

type Candidate = { id: string; display_name: string }
type SpaceEditorProps = {
  userId: string
  room?: Room
  space?: Space
  members: Member[]
  refresh: () => Promise<void>
  onCreated: (id: string) => void
  onDeleted: () => void
  canExport?: boolean
}

export function SpaceEditor({ userId, room, space, members, refresh, onCreated, onDeleted, canExport }: SpaceEditorProps) {
  const [name, setName] = useState(space?.name ?? '')
  const [icon, setIcon] = useState(space?.icon ?? '#')
  const [description, setDescription] = useState(space?.description ?? '')
  const [autoJoin, setAutoJoin] = useState(space?.join_by_default ?? false)
  const [people, setPeople] = useState<Candidate[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [person, setPerson] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [confirm, setConfirm] = useState<{ question: string; run: () => Promise<void> }>()
  useEffect(() => {
    let open = true
    void rpc<Candidate[]>('space_member_candidates').then(rows => { if (open) setPeople(rows) })
      .catch(failure => { if (open) setError(errorText(failure)) })
    return () => { open = false }
  }, [])
  const fields = { space_name: name, space_icon: icon, details: description, default_join: autoJoin }
  const currentMembers = room ? members.filter(item => item.conversation_id === room.id) : []
  const initialOptions = people.filter(candidate => candidate.id !== userId)
  const options = people.filter(candidate => !currentMembers.some(item => item.user_id === candidate.id))
  async function action(run: () => Promise<void>) {
    setBusy(true)
    setError('')
    setFeedback('')
    try { await run() }
    catch (failure) { setError(errorText(failure)) }
    finally { setBusy(false) }
  }
  async function update(operation: 'update' | 'archive' | 'restore' | 'delete') {
    if (!room) return
    await rpc('manage_space', { ...fields, room: room.id, operation })
    await refresh()
    if (operation === 'delete') onDeleted()
    else setFeedback(operation === 'archive' ? 'Space archived.' : operation === 'restore' ? 'Space restored.' : 'Space saved.')
  }
  async function addMember() {
    if (!room || !person) return
    await rpc('change_space_member', { room: room.id, account: person, add_member: true })
    setPerson('')
    await refresh()
    setFeedback('Member added.')
  }
  async function removeMember(account: string) {
    if (!room) return
    await rpc('change_space_member', { room: room.id, account, add_member: false })
    await refresh()
    setFeedback('Member removed from this space.')
  }
  async function exportMessages() {
    if (!room) return
    const all: Message[] = []
    let cursor: Message | undefined
    for (;;) {
      const page: Message[] = await rpc('export_space', { room: room.id, before_time: cursor?.created_at ?? null, before_id: cursor?.id ?? null })
      all.push(...page)
      if (page.length < 200) break
      cursor = page.at(-1)
    }
    saveBlob(new Blob([JSON.stringify(all.reverse(), null, 2)], { type: 'application/json' }), (space?.name ?? room.title ?? 'space') + '-messages.json')
    setFeedback('Export downloaded.')
  }
  return <div className="stack-form">
    {error && <p className="form-error" role="alert">{error}</p>}
    {feedback && <p className="form-feedback" role="status">{feedback}</p>}
    {confirm && <div className="confirmation">
      <b>{confirm.question}</b>
      <button className="danger" type="button" disabled={busy} onClick={() => {
        const run = confirm.run
        setConfirm(undefined)
        void action(run)
      }}>Confirm</button>
      <button className="secondary" type="button" onClick={() => setConfirm(undefined)}>Cancel</button>
    </div>}
    <form className="stack-form" onSubmit={event => {
      event.preventDefault()
      void action(async () => {
        if (room) { await update('update'); return }
        const id = await rpc<string>('create_space', { ...fields, initial_members: selected })
        await refresh()
        onCreated(id)
      })
    }}>
      <div className="admin-form">
        <label>Name<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
        <label>Icon<input required maxLength={8} value={icon} onChange={event => setIcon(event.target.value)} /></label>
      </div>
      <label>Description<textarea rows={2} maxLength={300} value={description} onChange={event => setDescription(event.target.value)} /></label>
      {!room && !!initialOptions.length && <fieldset className="space-member-picker">
        <legend>Invite current members</legend>
        {initialOptions.map(candidate => <label className="check-line" key={candidate.id}>
          <input type="checkbox" checked={selected.includes(candidate.id)} onChange={event => {
            setSelected(current => event.target.checked ? [...current, candidate.id] : current.filter(id => id !== candidate.id))
          }} /> {candidate.display_name}
        </label>)}
      </fieldset>}
      <label className="check-line"><input type="checkbox" checked={autoJoin} onChange={event => setAutoJoin(event.target.checked)} /> Add new members automatically</label>
      <small className="space-setting-help">Adds future workspace members when they join, while the space is active. Invite current members separately. New space members can read its history.</small>
      <div className="admin-actions">
        <button className="primary" disabled={busy}>{room ? 'Save space' : 'Create space'}</button>
        {room && <>
          <button type="button" className="secondary" disabled={busy} onClick={() => void action(() => update(room.archived_at ? 'restore' : 'archive'))}><Archive size={16} />{room.archived_at ? 'Restore' : 'Archive'}</button>
          {canExport && <button type="button" className="secondary" disabled={busy} onClick={() => void action(exportMessages)}><Download size={16} /> Export messages</button>}
          <button type="button" className="danger" disabled={busy} onClick={() => setConfirm({
            question: 'Delete this space? Members will lose access. Messages and files will remain stored.',
            run: () => update('delete'),
          })}><Trash2 size={16} /> Delete space</button>
        </>}
      </div>
    </form>
    {room && <>
      <h4>Space members</h4>
      <div className="admin-form">
        <label>Invite a current member<select value={person} onChange={event => setPerson(event.target.value)}>
          <option value="">Choose a member</option>
          {options.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.display_name}</option>)}
        </select></label>
        <button type="button" className="secondary" disabled={busy || !person} onClick={() => void action(addMember)}><Plus size={16} /> Add member</button>
      </div>
      <ul className="admin-list">{currentMembers.map(item => <li key={item.user_id}>
        <span>{people.find(candidate => candidate.id === item.user_id)?.display_name ?? 'Workspace member'}</span>
        {item.user_id === room.created_by ? <small>Owner</small> : <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm({
          question: 'Remove this member from the space?',
          run: () => removeMember(item.user_id),
        })}>Remove</button>}
      </li>)}</ul>
    </>}
  </div>
}
