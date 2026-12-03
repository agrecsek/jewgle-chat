import { useCallback, useEffect, useState } from 'react'
import { Archive, Clipboard, Database, Download, Hash, Link2, Plus, Shield, Trash2, UserRound, Users } from 'lucide-react'
import { errorText, rpc, saveBlob, supabase } from './api'
import type { AdminMember, AppSettings, Invite, Member, Message, Room, Space } from './types'
import { bytesLabel, dayLabel } from './types'
import { Avatar, Empty, IconButton, Modal } from './ui'

type StorageUsage = { used_bytes: number; budget_bytes: number; shared_files: { id: string; conversation_id: string; filename: string; bytes: number; room_name: string }[] }
type Props = { userId: string; rooms: Room[]; spaces: Record<string, Space>; members: Member[]; close: () => void; refresh: () => Promise<void>; reloadSettings: () => Promise<void> }
const mib = 1024 * 1024
function localDate(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function Admin({ userId, rooms, spaces, members, close, refresh, reloadSettings }: Props) {
  const [tab, setTab] = useState('Invitations')
  const [invites, setInvites] = useState<Invite[]>([])
  const [people, setPeople] = useState<AdminMember[]>([])
  const [settings, setSettings] = useState<AppSettings>()
  const [usage, setUsage] = useState<StorageUsage>()
  const [limit, setLimit] = useState(10)
  const [expiry, setExpiry] = useState(() => localDate(new Date(Date.now() + 7 * 86400000)))
  const [generated, setGenerated] = useState('')
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [room, setRoom] = useState('')
  const [roomDraft, setRoomDraft] = useState({ name: '', icon: '#', description: '', join_by_default: false })
  const [person, setPerson] = useState('')
  const [confirmAction, setConfirmAction] = useState<{ title: string; run: () => Promise<unknown> }>()
  const load = useCallback(async () => {
    const [invitationRows, memberRows, config, storage] = await Promise.all([
      supabase.from('invitations').select('id,created_at,expires_at,max_uses,uses,revoked_at').order('created_at', { ascending: false }),
      rpc<AdminMember[]>('admin_members'),
      supabase.from('app_settings').select('*').single(),
      rpc<StorageUsage[]>('admin_storage'),
    ])
    if (invitationRows.error || config.error) throw invitationRows.error || config.error
    setInvites(invitationRows.data as Invite[])
    setPeople(memberRows)
    setSettings(config.data as AppSettings)
    setUsage(storage[0])
  }, [])
  useEffect(() => { void load().catch(failure => setError(errorText(failure))) }, [load])
  async function action(fn: () => Promise<unknown>, success = 'Saved.') {
    setBusy(true); setError(''); setFeedback('')
    try { await fn(); await Promise.all([load(), refresh(), reloadSettings()]); setFeedback(success) }
    catch (failure) { setError(errorText(failure)) }
    finally { setBusy(false) }
  }
  function updateConfig(config?: AppSettings) {
    if (!config) return Promise.resolve()
    return rpc('update_app_settings', {
      registrations: config.registrations_open, image_limit: config.image_bytes, file_limit: config.file_bytes,
      video_limit: config.video_bytes, per_message: config.attachments_per_message, total_budget: config.storage_budget, extensions_allowed: config.allowed_extensions,
    })
  }
  const selectRoom = (id: string) => {
    setRoom(id); setPerson('')
    if (spaces[id]) setRoomDraft(spaces[id])
    else setRoomDraft({ name: '', icon: '#', description: '', join_by_default: false })
  }
  function manage(operation: string) {
    return rpc<string>('manage_space', {
      room: room || null, space_name: roomDraft.name, space_icon: roomDraft.icon, details: roomDraft.description, default_join: roomDraft.join_by_default, operation,
    })
  }
  const link = location.origin + '/join?code=' + generated
  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setFeedback(label + ' copied.') }
    catch { setError('Copy manually from the invitation fields.') }
  }
  async function exportRoom() {
    const all: Message[] = []
    let cursor: Message | undefined
    for (;;) {
      const page: Message[] = await rpc('export_space', { room, before_time: cursor?.created_at ?? null, before_id: cursor?.id ?? null })
      all.push(...page)
      if (page.length < 200) break
      cursor = page.at(-1)
    }
    saveBlob(new Blob([JSON.stringify(all.reverse(), null, 2)], { type: 'application/json' }), roomDraft.name + '-messages.json')
  }
  const spaceRooms = rooms.filter(item => item.kind === 'space')
  const roomMembers = members.filter(item => item.conversation_id === room)
  const percentage = usage ? Math.round(100 * usage.used_bytes / usage.budget_bytes) : 0
  const warning = [95, 85, 70].find(threshold => usage && 100 * usage.used_bytes / usage.budget_bytes >= threshold)
  return <Modal title="Workspace administration" close={close} className="admin-dialog">
    <div className="file-tabs" role="group" aria-label="Administration sections">{['Invitations', 'Members', 'Spaces', 'Storage'].map(value => <button type="button" key={value} className={tab === value ? 'selected' : ''} aria-pressed={tab === value} onClick={() => { setTab(value); setConfirmAction(undefined) }}>{value}</button>)}</div>
    <div className="admin-content">
      {error && <p className="form-error" role="alert">{error}</p>}{feedback && <p className="form-feedback" role="status">{feedback}</p>}
      {confirmAction && <div className="confirmation"><b>{confirmAction.title}</b><button className="danger" disabled={busy} onClick={() => { void action(confirmAction.run); setConfirmAction(undefined) }}>Confirm</button><button className="secondary" onClick={() => setConfirmAction(undefined)}>Cancel</button></div>}
      {tab === 'Invitations' && <>
        <div className="admin-heading"><span className="admin-icon"><Link2 size={21} /></span><div><h3>Share an invitation</h3><p>Friends can join with Google until the link expires or reaches its registration limit.</p></div></div>
        <form className="admin-form" onSubmit={event => { event.preventDefault(); void action(async () => {
          const result = await rpc<{ code: string }[]>('create_invite', { maximum: limit, expires: new Date(expiry).toISOString() })
          setGenerated(result[0].code)
        }, 'Invitation generated.') }}>
          <label>Maximum registrations<input required type="number" min={1} max={100} value={limit} onChange={event => setLimit(Number(event.target.value))} /></label>
          <label>Expires<input required type="datetime-local" value={expiry} onChange={event => setExpiry(event.target.value)} /></label>
          <button className="primary" disabled={busy}><Plus size={16} /> Generate invitation</button>
        </form>
        {generated && <div className="generated"><label>Invitation link<input readOnly value={link} onFocus={event => event.target.select()} /></label><IconButton label="Copy invitation link" onClick={() => void copy(link, 'Invitation link')}><Clipboard size={17} /></IconButton><label>Invitation code<input readOnly value={generated} onFocus={event => event.target.select()} /></label><IconButton label="Copy invitation code" onClick={() => void copy(generated, 'Invitation code')}><Clipboard size={17} /></IconButton></div>}
        {settings && <label className="check-line"><input type="checkbox" checked={settings.registrations_open} disabled={busy} onChange={event => void action(() => updateConfig({ ...settings, registrations_open: event.target.checked }))} /> Allow new registrations</label>}
        {!!invites.length && <ul className="admin-list">{invites.map(invite => <li key={invite.id}><span><b>{invite.uses} / {invite.max_uses} used</b><small>Expires {dayLabel(invite.expires_at)} · {invite.revoked_at ? 'Revoked' : new Date(invite.expires_at).getTime() <= Date.now() ? 'Expired' : invite.uses === invite.max_uses ? 'Full' : 'Active'}</small></span>
          {!invite.revoked_at && <button className="secondary" disabled={busy} onClick={() => void action(() => rpc('revoke_invite', { invite: invite.id }), 'Invitation revoked.')}>Revoke</button>}
        </li>)}</ul>}
      </>}
      {tab === 'Members' && <>
        <div className="admin-heading"><span className="admin-icon"><Users size={21} /></span><div><h3>Members</h3><p>{people.filter(person => !person.disabled_at).length} active members</p></div></div>
        <ul className="admin-list">{people.map(member => <li key={member.id}>
          <Avatar profile={member} size={36} /><span><b>{member.display_name}{member.id === userId ? ' (you)' : ''}</b><small>{member.disabled_at ? 'Disabled' : member.role === 'admin' ? 'Administrator' : 'Member'} · Last active {member.last_seen ? dayLabel(member.last_seen) : 'unknown'}</small></span>
          {member.id !== userId && <select aria-label={'Manage ' + member.display_name} value="" disabled={busy} onChange={event => {
            const op = event.target.value
            if (op === 'ban' || op === 'remove') setConfirmAction({ title: (op === 'ban' ? 'Disable ' : 'Remove ') + member.display_name + '?', run: () => rpc('admin_member', { account: member.id, operation: op }) })
            else if (op) void action(() => rpc('admin_member', { account: member.id, operation: op }))
          }}><option value="">Manage</option>{member.disabled_at ? <option value="restore">Restore access</option> : <>
            <option value={member.role === 'admin' ? 'demote' : 'promote'}>{member.role === 'admin' ? 'Remove administrator role' : 'Make administrator'}</option>
            <option value="ban">Disable account</option><option value="remove">Remove member</option></>}</select>}
        </li>)}</ul>
      </>}
      {tab === 'Spaces' && <>
        <div className="admin-heading"><span className="admin-icon"><Hash size={21} /></span><div><h3>Spaces</h3><p>Create spaces and manage who can read and post.</p></div></div>
        <label className="field">Space<select value={room} onChange={event => selectRoom(event.target.value)}><option value="">Create a space</option>{spaceRooms.map(item => <option value={item.id} key={item.id}>{spaces[item.id]?.name ?? item.title}{item.archived_at ? ' (archived)' : ''}</option>)}</select></label>
        <form className="stack-form" onSubmit={event => { event.preventDefault(); void action(async () => { const id = await manage(room ? 'update' : 'create'); setRoom(id) }) }}>
          <div className="admin-form"><label>Name<input required maxLength={80} value={roomDraft.name} onChange={event => setRoomDraft({ ...roomDraft, name: event.target.value })} /></label>
          <label>Icon<input required maxLength={8} value={roomDraft.icon} onChange={event => setRoomDraft({ ...roomDraft, icon: event.target.value })} /></label></div>
          <label>Description<textarea rows={2} maxLength={300} value={roomDraft.description} onChange={event => setRoomDraft({ ...roomDraft, description: event.target.value })} /></label>
          <label className="check-line"><input type="checkbox" checked={roomDraft.join_by_default} onChange={event => setRoomDraft({ ...roomDraft, join_by_default: event.target.checked })} /> Add new members automatically</label>
          <div className="admin-actions"><button className="primary" disabled={busy}>{room ? 'Save space' : 'Create space'}</button>
            {room && <><button type="button" className="secondary" disabled={busy} onClick={() => void action(() => manage(spaceRooms.find(item => item.id === room)?.archived_at ? 'restore' : 'archive'))}><Archive size={16} />{spaceRooms.find(item => item.id === room)?.archived_at ? 'Restore' : 'Archive'}</button>
              {roomMembers.some(item => item.user_id === userId) && <button type="button" className="secondary" disabled={busy} onClick={() => void action(exportRoom, 'Export downloaded.')}><Download size={16} /> Export messages</button>}
              <button type="button" className="danger" onClick={() => setConfirmAction({ title: 'Delete this space and remove its attachments?', run: async () => { await manage('delete'); selectRoom('') } })}><Trash2 size={16} /> Delete</button></>}
          </div>
        </form>
        {room && <><h4>Space members</h4><div className="admin-form"><label>Add a member<select value={person} onChange={event => setPerson(event.target.value)}><option value="">Choose a member</option>
          {people.filter(value => !value.disabled_at && !roomMembers.some(item => item.user_id === value.id)).map(value => <option key={value.id} value={value.id}>{value.display_name}</option>)}</select></label>
          <button type="button" className="secondary" disabled={!person || busy} onClick={() => void action(async () => { await rpc('change_space_member', { room, account: person, add_member: true }); setPerson('') })}><Plus size={16} /> Add</button></div>
          <ul className="admin-list">{roomMembers.map(item => <li key={item.user_id}><UserRound size={17} /><span>{people.find(value => value.id === item.user_id)?.display_name ?? 'Member'}</span>
            <button className="secondary" disabled={busy} onClick={() => setConfirmAction({ title: 'Remove this member from the space?', run: () => rpc('change_space_member', { room, account: item.user_id, add_member: false }) })}>Remove</button></li>)}</ul></>}
      </>}
      {tab === 'Storage' && <>
        <div className="admin-heading"><span className="admin-icon"><Database size={21} /></span><div><h3>Storage usage</h3><p>{usage ? bytesLabel(usage.used_bytes) + ' of ' + bytesLabel(usage.budget_bytes) : 'Calculating…'}</p></div></div>
        <progress value={Math.min(100, percentage)} max={100} aria-label="Storage used" />
        {warning && <p className="form-error" role="status">Storage is at {percentage}% of the budget and has reached the {warning}% warning threshold.</p>}
        {settings && <form className="stack-form" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); void action(() => updateConfig({
          ...settings, image_bytes: Number(values.get('image')) * mib, file_bytes: Number(values.get('file')) * mib,
          video_bytes: Number(values.get('video')) * mib, storage_budget: Number(values.get('budget')) * mib, attachments_per_message: Number(values.get('per')),
          allowed_extensions: String(values.get('extensions')).toLowerCase().split(/[\s,]+/).filter(Boolean),
        })) }}>
          <div className="admin-form"><label>Images (MB)<input type="number" name="image" min="1" max="50" defaultValue={settings.image_bytes / mib} required /></label>
            <label>Other files (MB)<input type="number" name="file" min="1" max="50" defaultValue={settings.file_bytes / mib} required /></label>
            <label>Videos (MB)<input type="number" name="video" min="1" max="50" defaultValue={settings.video_bytes / mib} required /></label>
            <label>Storage budget (MB)<input type="number" name="budget" min="1" max="1024" defaultValue={settings.storage_budget / mib} required /></label>
            <label>Attachments per message<input type="number" name="per" min="1" max="5" defaultValue={settings.attachments_per_message} required /></label></div>
          <label>Allowed extensions<textarea name="extensions" rows={2} required defaultValue={settings.allowed_extensions.join(', ')} /></label>
          <button className="primary" disabled={busy}>Save storage settings</button>
        </form>}
        <h4>Largest shared-space files</h4>
        {!usage?.shared_files.length && <Empty icon={<Shield size={21} />} title="No shared files to manage" />}
        <ul className="admin-list">{usage?.shared_files.map(file => <li key={file.id}><span><b>{file.filename}</b><small>{file.room_name} · {bytesLabel(file.bytes)}</small></span>
          <IconButton label={'Remove ' + file.filename} onClick={() => setConfirmAction({ title: 'Remove ' + file.filename + '?', run: () => rpc('remove_attachment', { file_id: file.id }) })}><Trash2 size={17} /></IconButton></li>)}</ul>
      </>}
    </div>
  </Modal>
}
