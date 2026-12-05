import { useCallback, useEffect, useRef, useState } from 'react'
import { AtSign, Bell, BellOff, ChevronDown, ChevronLeft, CircleHelp, Ellipsis, FolderOpen, Hash, House, Inbox, LogOut, Mail, MailPlus, Menu, MessageCircle, Moon, Pencil, Pin, Plus, Search, Settings, Shield, Sparkles, Star, Sun, Users, X } from 'lucide-react'
import { errorText, rpc, storage, supabase } from './api'
import { Admin } from './Admin'
import { SpaceInvitations } from './SpaceInvitations'
import { SpaceEditor, SpaceMembers } from './SpaceEditor'
import { Brand } from './Auth'
import { useDirectory } from './chatData'
import { Conversation, MessageBody } from './Conversation'
import { FilePanel, MediaViewer } from './Media'
import type { ViewerRequest } from './Media'
import { createNotificationSound } from './notificationSound'
import { optimizeImage } from './imageProcessing'
import { Avatar, Empty, IconButton, Modal, PopupMenu } from './ui'
import { availabilityLabels, clock, dayLabel } from './types'
import type { AppSettings, Availability, Message, Profile, Role, Room } from './types'

type Mode = 'home' | 'unread' | 'mentions' | 'starred' | 'search' | 'pinned'
type Typing = { conversation_id: string; user_id: string; parent_id: string | null; active_until: string }
type Presence = { user_id: string; active_until: string }
const shortcuts = [
  { id: 'home', text: 'Home', Icon: House }, { id: 'mentions', text: 'Mentions', Icon: AtSign },
  { id: 'starred', text: 'Starred', Icon: Star }, { id: 'unread', text: 'Unread', Icon: Inbox },
] as const
const numberLabel = (value?: number) => !value ? '' : value > 99 ? '99+' : value
const activeNow = () => !document.hidden && document.hasFocus()

export function Workspace({ userId, role, initialSpace, dark, toggleTheme, invitationCount, onInvitations }: { invitationCount: number; onInvitations: () => void; userId: string; role: Role; initialSpace?: string; dark: boolean; toggleTheme: () => void }) {
  const { rooms, profiles, spaces, members, departures, summaries, loaded, refresh, refreshSummaries } = useDirectory()
  const [config, setConfig] = useState<AppSettings>()
  const [selected, setSelected] = useState('')
  const [mode, setMode] = useState<Mode>('home')
  const [query, setQuery] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [within, setWithin] = useState('')
  const [sidebar, setSidebar] = useState(true)
  const [mobileRoom, setMobileRoom] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(269)
  const [sections, setSections] = useState({ direct: true, space: true })
  const [dialog, setDialog] = useState<'new' | 'profile' | 'admin' | 'files' | 'members' | 'help' | 'new-space' | 'space-settings' | 'space-details' | 'leave-space' | 'add-people' | ''>('')
  const [inspected, setInspected] = useState<Profile>()
  const [thread, setThread] = useState<Message>()
  const [threadAnchor, setThreadAnchor] = useState<Message>()
  const [viewer, setViewer] = useState<ViewerRequest>()
  const [anchor, setAnchor] = useState<Message>()
  const [toast, setToast] = useState('')
  const [disconnected, setDisconnected] = useState(!navigator.onLine)
  const [realtimeState, setRealtimeState] = useState('CONNECTING')
  const [accountMenu, setAccountMenu] = useState(false)
  const [leavingDirect, setLeavingDirect] = useState<Room>()
  const [conversionName, setConversionName] = useState<string>()
  const [leavePending, setLeavePending] = useState(false)
  const [leaveError, setLeaveError] = useState('')
  const [roomMenu, setRoomMenu] = useState(false)
  const [presence, setPresence] = useState<Record<string, string>>({})
  const [typing, setTyping] = useState<Record<string, Typing>>({})
  const [time, setTime] = useState(Date.now())
  const [foreground, setForeground] = useState(activeNow)
  const [notifications, setNotifications] = useState(false)
  const [notificationSounds, setNotificationSounds] = useState<boolean | null>(null)
  const lastHeartbeat = useRef(0)
  const lastTyping = useRef<Record<string, number>>({})
  const readThrough = useRef<Record<string, string>>({})
  const initialRoomSelected = useRef(false)
  const notifyState = useRef({ selected, foreground, notifications, notificationSounds, members, profiles, mobileRoom })
  notifyState.current = { selected, foreground, notifications, notificationSounds, members, profiles, mobileRoom }
  const searchInput = useRef<HTMLInputElement>(null)
  const me = profiles[userId]
  const memberships = members.filter(member => member.user_id === userId)
  const ownMemberships = Object.fromEntries(memberships.map(member => [member.conversation_id, member]))
  const myRooms = rooms.filter(room => ownMemberships[room.id])
  const current = myRooms.find(room => room.id === selected)
  const roomMembers = current ? members.filter(member => member.conversation_id === current.id) : []
  const roomProfiles = roomMembers.map(member => profiles[member.user_id]).filter(Boolean)
  const myMembership = current && ownMemberships[current.id]

  const report = useCallback((error: unknown) => setToast(errorText(error)), [])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 5500)
    return () => window.clearTimeout(timer)
  }, [toast])
  const reloadSettings = useCallback(async () => {
    const result = await supabase.from('app_settings').select('*').single()
    if (result.error) throw result.error
    setConfig(result.data as AppSettings)
  }, [])
  useEffect(() => { void reloadSettings().catch(report) }, [reloadSettings, report])
  const hasUnread = memberships.some(member => !member.muted && (summaries[member.conversation_id]?.unread ?? 0) > 0)
  useEffect(() => {
    const favicon = document.getElementById('workspace-favicon')
    favicon?.setAttribute('href', hasUnread ? '/jewgle-unread.png' : '/jewgle.png')
    return () => favicon?.setAttribute('href', '/jewgle.png')
  }, [hasUnread])
  useEffect(() => {
    if (!loaded || initialRoomSelected.current) return
    initialRoomSelected.current = true
    const invitedRoom = myRooms.find(room => room.id === initialSpace)
    if (invitedRoom) {
      setSelected(invitedRoom.id)
      setMobileRoom(true)
    } else if (myRooms[0]) setSelected(myRooms[0].id)
  }, [loaded, myRooms, initialSpace])
  useEffect(() => {
    if (loaded && selected && !current) {
      setSelected(myRooms[0]?.id ?? '')
      setMobileRoom(false)
      setThread(undefined)
      setAnchor(undefined)
      setThreadAnchor(undefined)
      setMode('home')
      setDialog('')
      setViewer(undefined)
    }
  }, [loaded, current, selected, myRooms])
  useEffect(() => {
    let directoryTimer = 0
    let summaryTimer = 0
    let active = true
    let preferenceVersion = 0
    const sound = createNotificationSound(userId, () => notifyState.current.notificationSounds === true)
    const recentInserts = new Set<string>()
    const updateDirectory = () => {
      window.clearTimeout(directoryTimer)
      directoryTimer = window.setTimeout(() => void refresh().catch(report), 100)
    }
    function updateSummary() {
      window.clearTimeout(summaryTimer)
      summaryTimer = window.setTimeout(() => void refreshSummaries().catch(report), 180)
    }
    async function fetchPreferences() {
      const version = ++preferenceVersion
      const result = await supabase.from('user_settings').select('desktop_notifications,notification_sounds').eq('user_id', userId).maybeSingle()
      if (!active || version !== preferenceVersion || result.error) return
      setNotifications(result.data?.desktop_notifications ?? false)
      setNotificationSounds(result.data?.notification_sounds ?? true)
    }
    async function fetchPresence() {
      const result = await supabase.from('member_presence').select('user_id,active_until').gt('active_until', new Date().toISOString())
      if (result.data && active) setPresence(Object.fromEntries((result.data as Presence[]).map(item => [item.user_id, item.active_until])))
    }
    function heartbeat() {
      if (document.hidden || Date.now() - lastHeartbeat.current < 37000) return
      lastHeartbeat.current = Date.now()
      void rpc('heartbeat').catch(() => { lastHeartbeat.current = 0 })
    }
    function receive(message: Message) {
      const state = notifyState.current
      if (!message.id || message.sender_id === userId || message.deleted_at || recentInserts.has(message.id)) return
      recentInserts.add(message.id)
      if (recentInserts.size > 256) recentInserts.delete(recentInserts.values().next().value!)
      const member = state.members.find(item => item.user_id === userId && item.conversation_id === message.conversation_id)
      if (!member || member.muted || state.profiles[userId]?.availability === 'dnd') return
      void sound.play(message.id)
      const mobile = matchMedia('(max-width: 790px)').matches
      if (state.foreground && state.selected === message.conversation_id && (!mobile || state.mobileRoom)) return
      const who = state.profiles[message.sender_id]?.display_name || 'A member'
      if (state.foreground) setToast(who + (message.mention_ids.includes(userId) ? ' mentioned you.' : ' sent a message.'))
      else if (state.notifications && 'Notification' in window && Notification.permission === 'granted') {
        void (async () => {
          const registration = await navigator.serviceWorker?.getRegistration()
          const options = { body: 'You have a new message.', icon: '/icon-192.png' }
          if (registration) await registration.showNotification('Jewgle Chat', { ...options, tag: 'jewgle-message' })
          else new Notification('Jewgle Chat', options)
        })().catch(() => {})
      }
    }
    const status = () => { setForeground(activeNow()); setDisconnected(!navigator.onLine); heartbeat(); if (activeNow()) updateDirectory() }
    const reconnect = () => { status(); updateDirectory(); void fetchPresence(); void fetchPreferences() }
    const channel = supabase.channel('workspace:' + userId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversation_members' }, updateDirectory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, updateDirectory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'spaces' }, updateDirectory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, updateDirectory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, event => {
        updateSummary()
        if (event.eventType === 'INSERT') receive(event.new as Message)
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reads', filter: 'user_id=eq.' + userId }, updateSummary)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'user_settings', filter: 'user_id=eq.' + userId }, event => {
        const settings = event.new as { desktop_notifications?: boolean; notification_sounds?: boolean }
        ++preferenceVersion
        if (typeof settings.desktop_notifications === 'boolean') setNotifications(settings.desktop_notifications)
        if (typeof settings.notification_sounds === 'boolean') setNotificationSounds(settings.notification_sounds)
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'member_presence' }, event => {
        const row = event.new as Presence
        if (row.user_id) setPresence(current => ({ ...current, [row.user_id]: row.active_until }))
      })
      .subscribe(statusValue => { if (!active) return; setRealtimeState(statusValue); if (statusValue === 'SUBSCRIBED') reconnect() })
    updateDirectory()
    void fetchPresence()
    void fetchPreferences()
    heartbeat()
    const interval = window.setInterval(heartbeat, 45000)
    const activityTimer = window.setInterval(() => setTime(Date.now()), 15000)
    window.addEventListener('focus', status)
    window.addEventListener('blur', status)
    window.addEventListener('online', reconnect)
    window.addEventListener('offline', status)
    document.addEventListener('visibilitychange', status)
    return () => {
      active = false
      sound.close()
      void supabase.removeChannel(channel)
      window.clearInterval(interval)
      window.clearInterval(activityTimer)
      window.clearTimeout(directoryTimer)
      window.clearTimeout(summaryTimer)
      window.removeEventListener('focus', status)
      window.removeEventListener('blur', status)
      window.removeEventListener('online', reconnect)
      window.removeEventListener('offline', status)
      document.removeEventListener('visibilitychange', status)
    }
  }, [userId, refresh, refreshSummaries, report])
  const currentId = current?.id
  useEffect(() => {
    if (!currentId) return
    let active = true
    let timer = 0
    const channel = supabase.channel('typing:' + currentId).on('postgres_changes', {
      event: '*', schema: 'public', table: 'conversation_typing', filter: 'conversation_id=eq.' + currentId,
    }, event => {
      const row = event.new as Typing
      if (!active || !row.user_id) return
      setTyping(previous => ({ ...previous, [currentId + '/' + row.user_id]: row }))
      setTime(Date.now())
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setTime(Date.now()), 5200)
    }).subscribe()
    return () => { active = false; window.clearTimeout(timer); void supabase.removeChannel(channel) }
  }, [currentId])
  function directPartner(room: string) {
    return members.find(member => member.conversation_id === room && member.user_id !== userId)
      ?? departures.find(member => member.conversation_id === room && member.user_id !== userId)
  }
  function roomTitle(room: Room) {
    return room.kind === 'direct' ? profiles[directPartner(room.id)?.user_id ?? '']?.display_name ?? 'Direct message' :
      spaces[room.id]?.name ?? room.title ?? 'Group conversation'
  }
  const online = (id: string) => Boolean(presence[id] && new Date(presence[id]).getTime() > Math.max(time, Date.now()) && profiles[id]?.availability !== 'offline')
  const statusList = (parent: string | null) => Object.values(typing).filter(item => item.user_id !== userId && item.conversation_id === currentId &&
    item.parent_id === parent && new Date(item.active_until).getTime() > time).slice(0, 3).map(item => profiles[item.user_id]?.display_name ?? 'Someone')
  function type(parent: string | null) {
    const key = currentId + '/' + (parent ?? 'root')
    if (!currentId || (lastTyping.current[key] ?? 0) > Date.now() - 2800) return
    lastTyping.current[key] = Date.now()
    void rpc('indicate_typing', { room: currentId, parent }).catch(() => {})
  }
  const markRead = useCallback((message: Message) => {
    if (!activeNow()) return
    if (readThrough.current[message.conversation_id] >= message.created_at) return
    readThrough.current[message.conversation_id] = message.created_at
    void rpc('mark_read', { room: message.conversation_id, through_message: message.id }).then(refreshSummaries).catch(() => {
      if (readThrough.current[message.conversation_id] === message.created_at) delete readThrough.current[message.conversation_id]
    })
  }, [refreshSummaries])
  function choose(room: string, focus?: Message, parent?: Message, reply?: Message) {
    setSelected(room); setAnchor(focus); setThread(parent); setThreadAnchor(reply); setMode('home'); setMobileRoom(true); setRoomMenu(false); setDialog('')
  }
  async function openResult(message: Message) {
    if (message.parent_id) {
      const [parent] = await rpc<Message[]>('find_message', { room: message.conversation_id, message: message.parent_id })
      if (parent) { choose(message.conversation_id, parent, parent, message); return }
    }
    choose(message.conversation_id, message)
  }
  const selectMode = (choice: Mode) => {
    setMode(choice); setThread(undefined); setAnchor(undefined); setRoomMenu(false); setMobileRoom(choice !== 'home')
  }
  const startChat = async (recipient: string) => {
    const id = await rpc<string>('start_conversation', { recipient_ids: [recipient] })
    await refresh()
    setInspected(undefined)
    choose(id)
  }
  const search = (room = '') => {
    setWithin(room); setMode('search'); setSubmittedQuery(query.trim()); setMobileRoom(true); setRoomMenu(false); setThread(undefined)
    if (!query.trim()) searchInput.current?.focus()
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); searchInput.current?.focus() }
      if (event.key === 'Escape') { setAccountMenu(false); setRoomMenu(false) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const showProfile = (profile: Profile) => setInspected(profile)
  const sortRooms = (a: Room, b: Room) => Number(ownMemberships[b.id].pinned) - Number(ownMemberships[a.id].pinned) ||
    (summaries[b.id]?.last_message ?? '').localeCompare(summaries[a.id]?.last_message ?? '') || roomTitle(a).localeCompare(roomTitle(b))
  const sorted = [...myRooms].sort(sortRooms)
  const mySpaces = sorted.filter(room => room.kind === 'space')
  const canControlCurrent = current?.kind === 'space' && (role === 'admin' || current.created_by === userId)
  const canManageCurrent = current?.kind === 'space' && (canControlCurrent || myMembership?.space_role === 'manager')
  function openLeaveDirect(room: Room) {
    setRoomMenu(false)
    setLeaveError('')
    setLeavingDirect(room)
  }
  const departure = current?.kind === 'direct' && departures.find(member => member.conversation_id === current.id && member.user_id !== userId)
  const renderRoom = (room: Room) => {
    const title = roomTitle(room)
    const partner = room.kind === 'direct' ? directPartner(room.id)?.user_id : undefined
    return <div className="sidebar-room" key={room.id} onContextMenu={event => {
      const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.dm-context-trigger')
      if (trigger) { event.preventDefault(); trigger.click() }
    }}><button type="button" className={'room-link ' + (selected === room.id && mode === 'home' ? 'current' : '')} onClick={() => choose(room.id)} aria-label={title + (summaries[room.id]?.unread ? ', ' + summaries[room.id].unread + ' unread' : '')} aria-current={selected === room.id && mode === 'home' ? 'page' : undefined}>
      {partner ? <Avatar profile={profiles[partner]} online={online(partner)} size={26} /> : <RoomIcon room={room} symbol={spaces[room.id]?.icon} />}
      <span>{title}{room.direct_closed_at ? <small> · Ended</small> : room.archived_at && <small> · Archived</small>}</span>
      {ownMemberships[room.id].pinned && <Pin size={13} className="room-inline-icon" />}
      {ownMemberships[room.id].muted && <BellOff size={13} className="room-inline-icon" />}
      {Boolean(summaries[room.id]?.unread) && <b className="count" aria-label={String(summaries[room.id].unread) + ' unread'}>{numberLabel(summaries[room.id].unread)}</b>}
    </button>
      {room.kind === 'direct' && <PopupMenu className="icon-button dm-context-trigger" label={'Conversation options for ' + title} trigger={<Ellipsis size={17} />}>
        <button type="button" onClick={() => openLeaveDirect(room)}><LogOut size={16} /> Leave conversation</button>
      </PopupMenu>}
    </div>
  }
  const scopedRoom = mode === 'search' || mode === 'pinned' ? myRooms.find(room => room.id === within) : undefined
  const searchQuery = mode === 'search' ? submittedQuery : ''
  const renderSearch = () => <SearchResults key={[mode, searchQuery, scopedRoom?.id ?? ''].join('/')} mode={mode} query={searchQuery} room={scopedRoom?.id ?? ''}
    roomLabel={scopedRoom ? roomTitle(scopedRoom) : ''} profiles={profiles} rooms={myRooms} resolveTitle={roomTitle} open={message => void openResult(message).catch(report)} />
  const workspaceClass = 'workspace ' + (!sidebar ? 'sidebar-collapsed ' : '') + (mobileRoom ? 'mobile-conversation ' : '')
  return <div className={workspaceClass} style={{ '--sidebar-width': sidebarWidth + 'px' } as React.CSSProperties}>
    <header className="topbar">
      <div className="top-brand">
        <IconButton label="Toggle navigation" className="nav-toggle" aria-expanded={sidebar} onClick={() => { if (matchMedia('(max-width: 790px)').matches) setMobileRoom(false); else setSidebar(!sidebar) }}><Menu size={21} /></IconButton>
        <Brand />
      </div>
      <form className="global-search" onSubmit={event => { event.preventDefault(); search(mode === 'search' ? within : '') }}>
        <Search size={19} /><input ref={searchInput} type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} aria-label="Search messages" placeholder={within && mode === 'search' ? 'Search this conversation' : 'Search in Jewgle Chat'} />
        {query ? <IconButton label="Clear search" onClick={() => { setQuery(''); setSubmittedQuery(''); searchInput.current?.focus() }}><X size={16} /></IconButton> : <kbd>⌘ K</kbd>}
      </form>
      <div className="top-actions">
        <label className="availability"><span className={'status-dot ' + (me?.availability ?? 'online')} /><select aria-label="Availability" value={me?.availability ?? 'online'} onChange={event => {
          if (me) void rpc('update_profile', { name: me.display_name, custom_status: me.status, availability_value: event.target.value }).then(refresh).catch(report)
        }}>{Object.entries(availabilityLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select><ChevronDown size={13} /></label>
        <IconButton className="theme-control" label={dark ? 'Use light mode' : 'Use dark mode'} onClick={toggleTheme}>{dark ? <Sun size={19} /> : <Moon size={19} />}</IconButton>
        <IconButton className="settings-control" label="Account settings" onClick={() => { setDialog('profile'); setAccountMenu(false) }}><Settings size={19} /></IconButton>
        <div className="account-control">
          <button type="button" className="account-trigger" aria-label="Account menu" aria-expanded={accountMenu} onClick={() => setAccountMenu(!accountMenu)}><Avatar profile={me} size={34} online={online(userId)} /></button>
          {accountMenu && <div className="popover account-popover"><div className="account-info"><Avatar profile={me} size={37} /><span><b>{me?.display_name}</b><small>{me?.status || (role === 'admin' ? 'Administrator' : 'Member')}</small></span></div>
            <button type="button" onClick={() => { setAccountMenu(false); onInvitations() }}><Mail size={16} /> Your invitations{invitationCount > 0 ? ' (' + invitationCount + ')' : ''}</button>
            <button type="button" onClick={() => { setDialog('profile'); setAccountMenu(false) }}><Settings size={16} /> Settings</button>
            <button type="button" onClick={toggleTheme}>{dark ? <Sun size={16} /> : <Moon size={16} />}{dark ? 'Use light mode' : 'Use dark mode'}</button>
            {role === 'admin' && <button type="button" onClick={() => { setDialog('admin'); setAccountMenu(false) }}><Shield size={16} /> Administration</button>}
            <button type="button" onClick={() => { setDialog('help'); setAccountMenu(false) }}><CircleHelp size={16} /> Help</button>
            <button type="button" onClick={() => void supabase.auth.signOut().then(({ error }) => { if (error) report(error) })}><LogOut size={16} /> Sign out</button>
          </div>}
        </div>
      </div>
    </header>
    <aside className="sidebar">
      <div className="sidebar-top"><button className="new-chat" type="button" aria-label="New chat" onClick={() => setDialog('new')}><Plus size={20} /><span>New chat</span></button></div>
      <nav className="sidebar-nav" aria-label="Workspace navigation">
        <div className="shortcut-list">{shortcuts.map(({ id, text, Icon }) => <button type="button" className={'shortcut ' + (mode === id && (id !== 'home' || !current) ? 'current' : '')} key={id} aria-label={text} onClick={() => selectMode(id)}><Icon size={17} /><span>{text}</span>{id === 'unread' && Object.values(summaries).some(summary => summary.unread > 0) && <i />}</button>)}</div>
        <div className="sidebar-section"><button type="button" aria-expanded={sections.space} className="section-toggle" onClick={() => setSections({ ...sections, space: !sections.space })}><ChevronDown className={sections.space ? '' : 'closed'} size={15} /><span>Spaces</span></button>
          <IconButton label="Create a space" onClick={() => setDialog('new-space')}><Plus size={17} /></IconButton></div>
        {sections.space && mySpaces.map(renderRoom)}
        {sections.space && loaded && !mySpaces.length && <span className="space-sidebar-empty">No spaces yet</span>}
        <div className="sidebar-section"><button type="button" aria-expanded={sections.direct} className="section-toggle" onClick={() => setSections({ ...sections, direct: !sections.direct })}><ChevronDown className={sections.direct ? '' : 'closed'} size={15} /><span>Direct messages</span></button>
          <IconButton label="Start a direct message" onClick={() => setDialog('new')}><Plus size={17} /></IconButton></div>
        {sections.direct && <>{sorted.filter(room => room.kind !== 'space').map(renderRoom)}{loaded && sorted.every(room => room.kind === 'space') && <button type="button" className="sidebar-empty" onClick={() => setDialog('new')}>Start a conversation</button>}</>}
      </nav>
      <div className="sidebar-footer">
        {role === 'admin' && <button type="button" className="shortcut" aria-label="Administration" onClick={() => setDialog('admin')}><Shield size={17} /><span>Administration</span></button>}
        <span className="connection-status"><i className={disconnected || ['CLOSED', 'TIMED_OUT', 'CHANNEL_ERROR'].includes(realtimeState) ? 'unavailable' : ''} />{disconnected ? 'You’re offline' : ['CLOSED', 'TIMED_OUT', 'CHANNEL_ERROR'].includes(realtimeState) ? 'Reconnecting…' : 'Private workspace'}</span>
      </div>
      <div className="sidebar-resizer" role="separator" aria-label="Resize navigation" aria-orientation="vertical" aria-valuemin={200} aria-valuemax={420} aria-valuenow={sidebarWidth} tabIndex={0}
        onKeyDown={event => { if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); setSidebarWidth(size => Math.max(200, Math.min(420, size + (event.key === 'ArrowRight' ? 12 : -12)))) } }}
        onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setSidebarWidth(Math.max(200, Math.min(420, event.clientX)))
        }} />
    </aside>
    <main className="main-panel">
      {disconnected && <div className="connection-banner" role="status">Offline. Failed messages can be retried when you reconnect.</div>}
      {mode !== 'home' ? <>
        <header className="room-header"><IconButton label="Back to conversations" className="mobile-back" onClick={() => { setMobileRoom(false); setMode('home') }}><ChevronLeft size={22} /></IconButton>
          <div className="room-heading"><b>{mode === 'search' ? 'Search' : mode === 'pinned' ? 'Pinned messages' : shortcuts.find(shortcut => shortcut.id === mode)?.text}</b></div>
        </header>
        {mode === 'unread' ? <div className="search-results">{sorted.filter(room => summaries[room.id]?.unread).map(renderRoom)}
          {!sorted.some(room => summaries[room.id]?.unread) && <Empty icon={<Inbox size={27} />} title="You’re all caught up" />}</div> : renderSearch()}
      </> : !current ? <div className="workspace-empty">
        <Empty icon={<MessageCircle size={28} />} title={loaded ? (myRooms.length ? 'Choose a conversation' : 'No conversations yet') : 'Loading your conversations…'}
          description={loaded ? 'Create a space or start a new chat.' : undefined} />
        {loaded && <div className="admin-actions">
          <button type="button" className="primary" onClick={() => setDialog('new-space')}><Plus size={17} /> Create space</button>
          <button type="button" className="secondary" onClick={() => setDialog('new')}>New chat</button>
        </div>}
      </div> : <>
        <header className="room-header">
          <IconButton label="Back to conversations" className="mobile-back" onClick={() => { setMobileRoom(false); setThread(undefined) }}><ChevronLeft size={22} /></IconButton>
          <RoomIcon room={current} symbol={spaces[current.id]?.icon} large />
          <div className="room-heading"><b>{roomTitle(current)}</b><button type="button" onClick={() => setDialog('members')}>{roomMembers.length} {roomMembers.length === 1 ? 'member' : 'members'}</button></div>
          <div className="room-controls">
            {current.kind === 'space' && <IconButton label="Edit space details" onClick={() => setDialog('space-details')}><Pencil size={17} /></IconButton>}
            {canManageCurrent && <IconButton label="Add people" onClick={() => setDialog('add-people')}><MailPlus size={18} /></IconButton>}
            <button type="button" className="files-trigger" aria-label="Files and media" onClick={() => setDialog('files')}><FolderOpen size={19} /><span>Files &amp; media</span></button>
            <IconButton label="Search this conversation" onClick={() => search(current.id)}><Search size={20} /></IconButton>
            <div className="room-options"><IconButton label="Conversation settings" aria-expanded={roomMenu} onClick={() => setRoomMenu(!roomMenu)}><Settings size={19} /></IconButton>
              {roomMenu && <div className="popover"><button type="button" onClick={() => { setRoomMenu(false); void rpc('conversation_preferences', { room: current.id, mute: !myMembership?.muted }).then(refresh).catch(report) }}>{myMembership?.muted ? <Bell size={16} /> : <BellOff size={16} />}{myMembership?.muted ? 'Unmute' : 'Mute'} conversation</button>
                <button type="button" onClick={() => { setRoomMenu(false); void rpc('conversation_preferences', { room: current.id, pin: !myMembership?.pinned }).then(refresh).catch(report) }}><Pin size={16} />{myMembership?.pinned ? 'Unpin' : 'Pin'} conversation</button>
                <button type="button" onClick={() => { setWithin(current.id); selectMode('pinned') }}><Pin size={16} /> Pinned messages</button>
                <button type="button" onClick={() => { setRoomMenu(false); setDialog('members') }}><Users size={16} /> View members</button>
                {canManageCurrent && <button type="button" onClick={() => { setRoomMenu(false); setDialog('space-settings') }}><Settings size={16} /> Manage space</button>}
                {current.kind === 'direct' && <button type="button" className="danger-text" onClick={() => openLeaveDirect(current)}><LogOut size={16} /> Leave conversation</button>}
                {current.kind === 'group' && (current.created_by === userId || role === 'admin') && <button type="button" onClick={() => {
                  setRoomMenu(false); setLeaveError(''); setConversionName(roomTitle(current))
                }}><Hash size={16} /> Convert to space</button>}
                {current.kind === 'space' && <button type="button" className="danger-text" onClick={() => {
                  setRoomMenu(false); setLeaveError(''); setDialog('leave-space')
                }}><LogOut size={16} /> Leave space</button>}
              </div>}
            </div>
          </div>
        </header>
        <div className="conversation-columns">
          <section className="conversation-column" aria-label={roomTitle(current)}>
            <Conversation key={current.id + (anchor?.id ?? '')} room={current.id} active={foreground && (!matchMedia('(max-width: 790px)').matches || mobileRoom)} title={roomTitle(current)}
              userId={userId} profiles={profiles} roomProfiles={roomProfiles} settings={config} archived={!!(current.archived_at || current.direct_closed_at)} closed={!!current.direct_closed_at} moderator={role === 'admin' && current.kind === 'space'}
              departure={departure ? { name: profiles[departure.user_id]?.display_name ?? 'The other participant', time: departure.left_at! } : undefined}
              readAt={summaries[current.id]?.read_at} anchor={anchor} onRead={markRead} onThread={message => { setThreadAnchor(undefined); setThread(message) }} onProfile={showProfile}
              onJump={openResult} onViewer={setViewer} report={report} online={online} typingNames={statusList(null)} typing={() => type(null)} />
          </section>
          {thread && <section className="thread-panel" aria-label="Thread">
            <header><div><MessageCircle size={19} /><b>Thread</b></div><IconButton label="Close thread" onClick={() => setThread(undefined)}><X size={20} /></IconButton></header>
            <Conversation key={thread.id + (threadAnchor?.id ?? '')} room={current.id} parent={thread} anchor={threadAnchor} active={foreground} title={roomTitle(current)}
              userId={userId} profiles={profiles} roomProfiles={roomProfiles} settings={config} archived={!!(current.archived_at || current.direct_closed_at)} closed={!!current.direct_closed_at} moderator={role === 'admin' && current.kind === 'space'}
              onProfile={showProfile} onJump={openResult} onViewer={setViewer} report={report} online={online} typingNames={statusList(thread.id)} typing={() => type(thread.id)} />
          </section>}
        </div>
      </>}
    </main>
    {(dialog === 'new-space' || (current?.kind === 'space' && (dialog === 'space-details' || (dialog === 'space-settings' && canManageCurrent)))) && <Modal
      title={dialog === 'new-space' ? 'Create a space' : dialog === 'space-details' ? 'Edit space details' : 'Manage space'} close={() => setDialog('')}>
      <div className="space-editor"><SpaceEditor key={dialog + (current?.id ?? '')} userId={userId}
        room={dialog === 'new-space' ? undefined : current} space={dialog !== 'new-space' && current ? spaces[current.id] : undefined}
        members={members} profiles={profiles} administrator={role === 'admin'} detailsOnly={dialog === 'space-details'} refresh={refresh} canExport={dialog === 'space-settings' && role === 'admin'}
        onCreated={id => { setSections(value => ({ ...value, space: true })); choose(id) }} onDeleted={() => setDialog('')} /></div>
    </Modal>}
    {dialog === 'add-people' && current && canManageCurrent && <Modal title="Add people" close={() => setDialog('')}>
      <div className="space-editor"><SpaceInvitations key={current.id} room={current.id} archived={!!current.archived_at} /></div>
    </Modal>}
    {dialog === 'leave-space' && current?.kind === 'space' && <Modal title="Leave space" close={() => { if (!leavePending) setDialog('') }}>
      <div className="stack-form">
        {current.created_by === userId ? <>
          <p>Transfer ownership before leaving {roomTitle(current)}. You can also delete it from space settings.</p>
          <button className="primary" type="button" onClick={() => setDialog('space-settings')}>Manage space</button>
        </> : <>
          <p>Leave {roomTitle(current)}? You’ll lose access to its messages and files. Messages you posted will remain in the space.</p>
          {leaveError && <p className="form-error" role="alert">{leaveError}</p>}
          <div className="admin-actions">
            <button className="danger" type="button" disabled={leavePending} onClick={async () => {
              setLeavePending(true)
              try { await rpc('leave_space', { room: current.id }); await refresh() }
              catch (error) { setLeaveError(errorText(error)) }
              finally { setLeavePending(false) }
            }}>{leavePending ? 'Leaving…' : 'Confirm leave'}</button>
            <button className="secondary" type="button" disabled={leavePending} onClick={() => setDialog('')}>Cancel</button>
          </div>
        </>}
      </div>
    </Modal>}
    {leavingDirect && <Modal title="Leave conversation" close={() => { if (!leavePending) setLeavingDirect(undefined) }}>
      <div className="stack-form">
        <p>Leave your conversation with {roomTitle(leavingDirect)}? You’ll lose access to its history and files. The other participant can keep their history until they leave.</p>
        {leaveError && <p className="form-error" role="alert">{leaveError}</p>}
        <div className="admin-actions">
          <button className="danger" type="button" disabled={leavePending} onClick={async () => {
            setLeavePending(true)
            try {
              await rpc('leave_direct_conversation', { room: leavingDirect.id })
              setLeavingDirect(undefined)
              await refresh()
            } catch (error) { setLeaveError(errorText(error)) }
            finally { setLeavePending(false) }
          }}>{leavePending ? 'Leaving…' : 'Confirm leave'}</button>
          <button className="secondary" type="button" disabled={leavePending} onClick={() => setLeavingDirect(undefined)}>Cancel</button>
        </div>
      </div>
    </Modal>}
    {conversionName !== undefined && current?.kind === 'group' && <Modal title="Convert to space" close={() => { if (!leavePending) setConversionName(undefined) }}>
      <form className="stack-form" onSubmit={async event => {
        event.preventDefault()
        setLeavePending(true)
        try {
          await rpc('convert_group_to_space', { room: current.id, space_name: conversionName })
          setConversionName(undefined)
          setSections(previous => ({ ...previous, space: true }))
          await refresh()
        } catch (error) { setLeaveError(errorText(error)) }
        finally { setLeavePending(false) }
      }}>
        <p>Current members, messages, and attachments will stay in the conversation. It will appear under Spaces.</p>
        <label>Space name<input required maxLength={80} value={conversionName} onChange={event => setConversionName(event.target.value)} /></label>
        {leaveError && <p className="form-error" role="alert">{leaveError}</p>}
        <button className="primary" disabled={leavePending}>Confirm conversion</button>
      </form>
    </Modal>}
    {dialog === 'new' && <NewChat newSpace={() => setDialog('new-space')} people={Object.values(profiles).filter(profile => profile.id !== userId)} close={() => setDialog('')} start={startChat} />}
    {dialog === 'profile' && me && <AccountSettings profile={me} notifications={notifications} setNotifications={setNotifications} notificationSounds={notificationSounds} setNotificationSounds={setNotificationSounds} refresh={refresh} close={() => setDialog('')} />}
    {dialog === 'admin' && role === 'admin' && <Admin userId={userId} rooms={rooms} spaces={spaces} members={members} profiles={profiles} close={() => setDialog('')} refresh={refresh} reloadSettings={reloadSettings} />}
    {dialog === 'files' && current && <FilePanel key={current.id} room={current.id} close={() => setDialog('')} open={setViewer} report={report} />}
    {dialog === 'members' && current && <Modal title={roomTitle(current) + ' members'} close={() => setDialog('')}>
      {spaces[current.id]?.description && <p className="modal-description">{spaces[current.id].description}</p>}
      {canManageCurrent && <button className="secondary" type="button" onClick={() => setDialog('add-people')}><MailPlus size={16} /> Add people</button>}
      {current.kind === 'space' ? <SpaceMembers room={current} userId={userId} members={members} profiles={profiles}
        canManage={!!canManageCurrent} canControl={!!canControlCurrent} refresh={refresh} /> : <div className="person-list">{roomProfiles.map(profile => <button type="button" key={profile.id} onClick={() => showProfile(profile)}><Avatar profile={profile} size={38} online={online(profile.id)} /><span><b>{profile.display_name}</b><small>{profile.status || availabilityLabels[online(profile.id) ? profile.availability : 'offline']}</small></span>{profile.id === userId && <small>You</small>}</button>)}</div>}
    </Modal>}
    {dialog === 'help' && <Modal title="Jewgle Chat help" close={() => setDialog('')}><div className="modal-description"><p><b>Send a message</b><br />Press Enter to send or Shift+Enter for a new line.</p><p><b>Share images</b><br />Drop files onto the composer or paste a screenshot. Choose Pixel art to preserve hard edges.</p><p><b>Search messages</b><br />Use Ctrl+K or ⌘K to jump to search.</p></div></Modal>}
    {inspected && <Modal title={inspected.display_name} close={() => setInspected(undefined)}><div className="profile-card">
      <Avatar profile={profiles[inspected.id] || inspected} size={68} online={online(inspected.id)} />
      <p>{inspected.status || availabilityLabels[online(inspected.id) ? inspected.availability : 'offline']}</p>
      {inspected.id !== userId && <button className="primary" onClick={() => void startChat(inspected.id).catch(report)}><MessageCircle size={17} /> Message</button>}
    </div></Modal>}
    {viewer && <MediaViewer request={viewer} close={() => setViewer(undefined)} report={report} />}
    {toast && <div className="toast" role="status"><span>{toast}</span><IconButton label="Dismiss notification" onClick={() => setToast('')}><X size={17} /></IconButton></div>}
  </div>
}

const iconSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : undefined
function RoomIcon({ room, symbol, large }: { room: Room; symbol?: string; large?: boolean }) {
  const SymbolIcon = room.kind === 'space' ? (symbol && symbol !== '#' ? null : Hash) : room.kind === 'group' ? Users : MessageCircle
  const parts = symbol && iconSegmenter ? Array.from(iconSegmenter.segment(symbol), item => item.segment) : []
  const glyph = parts.length > 3 ? parts.slice(0, 2).join('') + '…' : symbol
  return <span className={'room-icon ' + (large ? 'large ' : '') + (symbol && symbol !== '#' ? 'space-alt ' : '') + room.kind} aria-hidden="true">
    {SymbolIcon ? <SymbolIcon size={large ? 21 : 15} /> : <span className={'room-glyph' + (parts.length > 1 ? ' compact' : '')}>{glyph}</span>}
  </span>
}

function NewChat({ people, close, start, newSpace }: { people: Profile[]; close: () => void; newSpace: () => void; start: (recipient: string) => Promise<void> }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  return <Modal title="New chat" close={close}><form className="stack-form new-chat-form" onSubmit={event => { event.preventDefault(); setBusy(true); setFailure(''); void start(selected).catch(error => { setFailure(errorText(error)); setBusy(false) }) }}>
    <button type="button" className="secondary" onClick={newSpace}><Hash size={16} /> New space</button>
    <label>Find members<input type="search" autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by name" /></label>
    <div className="person-list">{people.filter(profile => profile.display_name.toLowerCase().includes(query.toLowerCase())).sort((a, b) => a.display_name.localeCompare(b.display_name)).map(profile =>
      <label className="person-pick" key={profile.id}><Avatar profile={profile} size={34} /><span><b>{profile.display_name}</b><small>{profile.status}</small></span>
        <input type="radio" name="recipient" checked={selected === profile.id} onChange={() => setSelected(profile.id)} /></label>)}
      {!people.length && <p>Invite someone to start a conversation.</p>}</div>
    {failure && <p className="form-error" role="alert">{failure}</p>}
    <button className="primary" disabled={busy || !selected.length}><MessageCircle size={17} /> {busy ? 'Opening…' : 'Start conversation'}</button>
  </form></Modal>
}

function AccountSettings({ profile, notifications, setNotifications, notificationSounds, setNotificationSounds, refresh, close }: {
  profile: Profile; notifications: boolean; setNotifications: (value: boolean) => void
  notificationSounds: boolean | null; setNotificationSounds: (value: boolean) => void
  refresh: () => Promise<void>; close: () => void
}) {
  const [name, setName] = useState(profile.display_name)
  const [message, setMessage] = useState(profile.status)
  const [availability, setAvailability] = useState(profile.availability)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)
  const [savingSounds, setSavingSounds] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const upload = async (image: File) => {
    setBusy(true); setError(''); setSuccess('')
    try {
      await storage.upload({ file: await optimizeImage(image, 'photo', true), avatar: true }, () => {}, new AbortController().signal)
      await refresh()
      setSuccess('Profile picture saved.')
    } catch (failure) { setError(errorText(failure)) }
    finally { setBusy(false) }
  }
  return <Modal title="Account settings" close={close}><form className="stack-form profile-settings" onSubmit={event => {
    event.preventDefault(); setBusy(true); setError(''); setSuccess('')
    void rpc('update_profile', { name, custom_status: message, availability_value: availability }).then(refresh).then(() => setSuccess('Profile saved.')).catch(failure => setError(errorText(failure))).finally(() => setBusy(false))
  }}>
    <div className="profile-photo"><Avatar profile={profile} size={62} /><button type="button" className="secondary" disabled={busy} onClick={() => file.current?.click()}>Change photo</button>
      <input hidden type="file" accept="image/png,image/jpeg,image/webp" ref={file} onChange={event => { const image = event.target.files?.[0]; if (image) void upload(image); event.target.value = '' }} /></div>
    <label>Display name<input required maxLength={60} value={name} onChange={event => setName(event.target.value)} /></label>
    <label>Custom status<input maxLength={100} value={message} onChange={event => setMessage(event.target.value)} placeholder="Share what you’re up to" /></label>
    <label>Availability<select value={availability} onChange={event => setAvailability(event.target.value as Availability)}>{Object.entries(availabilityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label className="check-line"><input type="checkbox" checked={notificationSounds ?? true} disabled={savingSounds || notificationSounds === null} onChange={async event => {
      const checked = event.target.checked
      setSavingSounds(true)
      setError('')
      setNotificationSounds(checked)
      try { await rpc('set_notification_sounds', { enabled: checked }) }
      catch (failure) {
        setNotificationSounds(!checked)
        setError(errorText(failure))
      } finally { setSavingSounds(false) }
    }} /> Notification sounds</label>
    <label className="check-line"><input type="checkbox" checked={notifications} onChange={async event => {
      const checked = event.target.checked
      try {
        if (checked && (!('Notification' in window) || await Notification.requestPermission() !== 'granted')) throw new Error('Browser notifications are unavailable or blocked.')
        await rpc('set_notification_preference', { enabled: checked })
        setNotifications(checked)
      } catch (failure) { setError(errorText(failure)) }
    }} /> Browser notifications while chat is open</label>
    {error && <p className="form-error" role="alert">{error}</p>}{success && <p className="form-feedback" role="status">{success}</p>}
    <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button>
  </form></Modal>
}

function SearchResults({ mode, query, room, roomLabel, profiles, rooms, resolveTitle, open }: {
  mode: Mode; query: string; room: string; roomLabel: string; profiles: Record<string, Profile>; rooms: Room[]; resolveTitle: (room: Room) => string; open: (message: Message) => void
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    if (mode === 'search' && !query) return
    let active = true
    void rpc<Message[]>('search_messages', { query, room: room || null, mode }).then(data => { if (active) { setMessages(data); setMore(data.length === 40) } })
      .catch(failure => { if (active) setError(errorText(failure)) }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [mode, query, room])
  const next = async () => {
    const cursor = messages.at(-1)
    if (!cursor || busy) return
    setBusy(true)
    try {
      const data = await rpc<Message[]>('search_messages', { query, room: room || null, mode, before_time: cursor.created_at, before_id: cursor.id })
      setMessages(previous => [...previous, ...data]); setMore(data.length === 40)
    } catch (failure) { setError(errorText(failure)) }
    finally { setBusy(false) }
  }
  if (mode === 'search' && !query) return <Empty icon={<Search size={27} />} title={roomLabel ? 'Search in ' + roomLabel : 'Search messages'} description="Enter a word or phrase to find messages in your conversations." />
  return <div className="search-results">{query && <p className="result-heading">Results for <b>{query}</b>{roomLabel && ' in ' + roomLabel}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {busy && !messages.length && <p role="status">Loading…</p>}
    {!busy && !messages.length && !error && <Empty icon={mode === 'mentions' ? <AtSign size={25} /> : mode === 'starred' ? <Star size={25} /> : <Sparkles size={25} />}
      title={mode === 'mentions' ? 'No mentions yet' : mode === 'starred' ? 'No starred messages yet' : mode === 'pinned' ? 'No pinned messages' : 'No messages found'} />}
    {messages.map(message => {
      const conversation = rooms.find(item => item.id === message.conversation_id)
      return <article className="search-result" key={message.id}><Avatar profile={profiles[message.sender_id]} size={36} />
        <div><div className="result-meta"><b>{profiles[message.sender_id]?.display_name ?? 'Member'}</b><span>{conversation && resolveTitle(conversation)} · {dayLabel(message.created_at)}, {clock(message.created_at)}</span></div>
          {message.body ? <MessageBody body={message.body} /> : <small>Attachment</small>}</div>
        <button type="button" className="secondary" onClick={() => open(message)}>Open</button>
      </article>
    })}
    {more && <button className="secondary" disabled={busy} onClick={() => void next()}>Load more</button>}
  </div>
}
