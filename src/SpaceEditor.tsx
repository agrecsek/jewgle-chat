import { useEffect, useState } from 'react'
import { Archive, Check, ChevronDown, Download, Ellipsis, MailPlus, Trash2 } from 'lucide-react'
import { errorText, rpc, saveBlob } from './api'
import { SpaceInvitations } from './SpaceInvitations'
import { Avatar, Modal, PopupMenu } from './ui'
import { spaceRoleLabel } from './types'
import type { Member, Message, Profile, Room, Space, SpaceRole } from './types'

type Candidate = { id: string; display_name: string }
type SpaceEditorProps = {
  userId: string
  room?: Room
  space?: Space
  members: Member[]
  profiles: Record<string, Profile>
  administrator?: boolean
  detailsOnly?: boolean
  refresh: () => Promise<void>
  onCreated: (id: string) => void
  onDeleted: () => void
  canExport?: boolean
}

export function SpaceEditor({ userId, room, space, members, profiles, administrator, detailsOnly, refresh, onCreated, onDeleted, canExport }: SpaceEditorProps) {
  const [name, setName] = useState(space?.name ?? '')
  const [icon, setIcon] = useState(space?.icon ?? '#')
  const [description, setDescription] = useState(space?.description ?? '')
  const [autoJoin, setAutoJoin] = useState(space?.join_by_default ?? false)
  const [people, setPeople] = useState<Candidate[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const creating = !room
  const canControl = administrator || room?.created_by === userId
  useEffect(() => {
    if (!creating) return
    let open = true
    void rpc<Candidate[]>('space_member_candidates').then(rows => { if (open) setPeople(rows) })
      .catch(failure => { if (open) setError(errorText(failure)) })
    return () => { open = false }
  }, [creating])
  const fields = { space_name: name, space_icon: icon, details: description, default_join: autoJoin }
  const initialOptions = people.filter(candidate => candidate.id !== userId)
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
    {confirmDelete && canControl && <Modal title="Delete space?" close={() => setConfirmDelete(false)}>
      <div className="stack-form">
        <p>Members will lose access to {space?.name ?? room?.title ?? 'this space'}. Messages and files will remain stored.</p>
        <div className="admin-actions">
          <button className="danger" type="button" disabled={busy} onClick={() => {
            setConfirmDelete(false)
            void action(() => update('delete'))
          }}>Confirm delete</button>
          <button className="secondary" type="button" onClick={() => setConfirmDelete(false)}>Cancel</button>
        </div>
      </div>
    </Modal>}
    <form className="stack-form" onSubmit={event => {
      event.preventDefault()
      void action(async () => {
        if (room) {
          if (detailsOnly) {
            await rpc('edit_space_details', { room: room.id, space_name: name, details: description })
            await refresh()
            setFeedback('Space details saved.')
          } else await update('update')
          return
        }
        const id = await rpc<string>('create_space', { ...fields, initial_members: selected })
        await refresh()
        onCreated(id)
      })
    }}>
      <div className="admin-form">
        <label>Name<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
        {!detailsOnly && <label>Icon<input required value={icon} onChange={event => setIcon([...event.target.value].slice(0, 8).join(''))} /></label>}
      </div>
      <label>Description<textarea rows={2} maxLength={300} value={description} onChange={event => setDescription(event.target.value)} /></label>
      {!room && !!initialOptions.length && <fieldset className="space-member-picker">
        <legend>Add current members</legend>
        {initialOptions.map(candidate => <label className="check-line" key={candidate.id}>
          <input type="checkbox" checked={selected.includes(candidate.id)} onChange={event => {
            setSelected(current => event.target.checked ? [...current, candidate.id] : current.filter(id => id !== candidate.id))
          }} /> {candidate.display_name}
        </label>)}
      </fieldset>}
      {!detailsOnly && (!room || canControl) && <><label className="check-line"><input type="checkbox" checked={autoJoin} onChange={event => setAutoJoin(event.target.checked)} /> Add new members automatically</label>
      <small className="space-setting-help">Adds future workspace members when they join, while the space is active. Add current members separately. New space members can read its history.</small></>}
      <div className="admin-actions">
        <button className="primary" disabled={busy}>{detailsOnly ? 'Save details' : room ? 'Save space' : 'Create space'}</button>
        {room && !detailsOnly && <>
          {canControl && <button type="button" className="secondary" disabled={busy} onClick={() => void action(() => update(room.archived_at ? 'restore' : 'archive'))}><Archive size={16} />{room.archived_at ? 'Restore' : 'Archive'}</button>}
          {canExport && <button type="button" className="secondary" disabled={busy} onClick={() => void action(exportMessages)}><Download size={16} /> Export messages</button>}
          {canControl && <button type="button" className="danger" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={16} /> Delete space</button>}
        </>}
      </div>
    </form>
    {room && !detailsOnly && <>
      <h4>Space members</h4>
      <button type="button" className="secondary" aria-expanded={adding} onClick={() => setAdding(value => !value)}><MailPlus size={16} /> Add people</button>
      {adding && <SpaceInvitations room={room.id} archived={!!room.archived_at} />}
      <SpaceMembers room={room} userId={userId} members={members} profiles={profiles} canManage canControl={canControl} refresh={refresh} />
    </>}
  </div>
}

export function SpaceMembers({ room, userId, members, profiles, canManage, canControl, refresh }: {
  room: Room; userId: string; members: Member[]; profiles: Record<string, Profile>; canManage: boolean
  canControl: boolean; refresh: () => Promise<void>
}) {
  const [confirm, setConfirm] = useState<{ question: string; rpcName: string; account: string }>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  async function change(operation: string, account: string, params = {}) {
    setFailure('')
    setBusy(true)
    try { await rpc(operation, { room: room.id, account, ...params }); await refresh() }
    catch (error) { setFailure(errorText(error)) }
    finally { setBusy(false) }
  }
  return <div className="stack-form">
    {failure && <p role="alert" className="form-error">{failure}</p>}
    {confirm && <div className="confirmation" role="group" aria-label="Confirm membership change">
      <span>{confirm.question}</span>
      <button type="button" className="danger" disabled={busy} onClick={() => {
        const { rpcName, account } = confirm
        setConfirm(undefined)
        void change(rpcName, account, rpcName === 'change_space_member' ? { add_member: false } : {})
      }}>Confirm</button>
      <button type="button" className="secondary" onClick={() => setConfirm(undefined)}>Cancel</button>
    </div>}
    <ul className="admin-list space-members">{members.filter(item => item.conversation_id === room.id).map(item => {
      const profile = profiles[item.user_id]
      const name = profile?.display_name ?? 'Workspace member'
      const memberRole = item.user_id === room.created_by ? 'owner' : item.space_role ?? 'member'
      return <li key={item.user_id}>
        <Avatar profile={profile} size={34} />
        <span><b>{name}{item.user_id === userId ? ' (you)' : ''}</b></span>
        {canManage && memberRole !== 'owner' && (item.user_id !== userId || canControl) ? <>
          <PopupMenu label={name + ' role: ' + spaceRoleLabel[memberRole]} className="space-role-pill"
            trigger={<>{spaceRoleLabel[memberRole]} <ChevronDown size={13} /></>}>
            {(['owner','manager','member'] as SpaceRole[]).filter(choice => choice !== 'owner' || canControl).map(choice => (
              <button key={choice} type="button" className={choice === memberRole ? 'current-role' : ''} disabled={busy}
                aria-current={choice === memberRole ? 'true' : undefined} onClick={() => {
                  if (choice === memberRole) return
                  if (choice === 'owner') setConfirm({ question: 'Transfer ownership to ' + name + '? The current owner becomes a manager.', rpcName: 'transfer_space_ownership', account: item.user_id })
                  else void change('set_space_role', item.user_id, { new_role: choice })
                }}>{choice === memberRole && <Check size={15} aria-hidden="true" />}{spaceRoleLabel[choice]}</button>
            ))}
          </PopupMenu>
          {(canControl || memberRole === 'member') && <PopupMenu className="icon-button" label={'Options for ' + name} trigger={<Ellipsis size={18} />}>
            <button type="button" disabled={busy} onClick={() => setConfirm({
              question: 'Remove ' + name + ' from this space?', rpcName: 'change_space_member', account: item.user_id,
            })}>Remove member</button>
          </PopupMenu>}
        </> : <small className="space-role-pill">{spaceRoleLabel[memberRole]}</small>}
      </li>
    })}</ul>
  </div>
}
