import { clearInvitation, firstInvitation, takeInvitationFromLocation } from './invitationLink'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { backendReady, rpc, supabase } from './api'
import { AuthScreen, Brand } from './Auth'
import { InvitationInbox, invitationErrors, logInvitation } from './InvitationInbox'
import type { InvitationResult, PendingInvitation } from './InvitationInbox'
import type { Membership } from './types'
import { Modal } from './ui'
import { applyTheme, prefersDarkTheme } from './theme'
import './style.css'

const Workspace = lazy(() => import('./Workspace').then(module => ({ default: module.Workspace })))
const requestedSpace = new URLSearchParams(location.search).get('space') ?? undefined

function App() {
  const [identity, setIdentity] = useState<Session | null>(null)
  const [loaded, setLoaded] = useState(!backendReady)
  const [link, setLink] = useState(firstInvitation)
  const [retry, setRetry] = useState(0)
  const [access, setAccess] = useState<{ user: string; membership: Membership; invitations: PendingInvitation[] }>()
  const [notice, setNotice] = useState('')
  const [inviteNotice, setInviteNotice] = useState('')
  const [destination, setDestination] = useState({ space: requestedSpace, revision: 0 })
  const [checkingInvite, setCheckingInvite] = useState(false)
  const [showInbox, setShowInbox] = useState(false)
  const [dark, setDark] = useState(prefersDarkTheme)
  const userId = identity?.user.id
  const activeUser = useRef(userId)
  activeUser.current = userId

  useEffect(() => { applyTheme(dark) }, [dark])
  useEffect(() => {
    if (!backendReady) return
    const { data: auth } = supabase.auth.onAuthStateChange((_event, session) => {
      setIdentity(session)
      setLoaded(true)
    })
    const capture = () => setLink(takeInvitationFromLocation())
    window.addEventListener('hashchange', capture)
    window.addEventListener('popstate', capture)
    return () => {
      auth.subscription.unsubscribe()
      window.removeEventListener('hashchange', capture)
      window.removeEventListener('popstate', capture)
    }
  }, [])

  function openSpace(result: InvitationResult) {
    if (!result.space_id) return
    setDestination(value => ({ space: result.space_id, revision: value.revision + 1 }))
    setInviteNotice('')
    setShowInbox(false)
    clearInvitation()
    setLink('')
    history.replaceState(null, '', '/?space=' + encodeURIComponent(result.space_id))
  }

  useEffect(() => {
    setNotice('')
    setInviteNotice('')
    if (!userId) {
      setAccess(undefined)
      setCheckingInvite(false)
      setShowInbox(false)
      return
    }
    let current = true
    let refreshing = false
    let checkedLink = false
    let generation = 0
    const refresh = async () => {
      if (refreshing) return
      refreshing = true
      const stamp = generation
      if (!checkedLink && link !== '') {
        checkedLink = true
        setCheckingInvite(true)
        const result: InvitationResult = link
          ? await rpc<InvitationResult>('accept_space_email_invite', { token: link }).catch(() => ({ status: 'server_error' }))
          : { status: 'invalid_token' }
        if (!current || stamp !== generation) {
          refreshing = false
          if (current) setCheckingInvite(false)
          return
        }
        if (result.status === 'accepted' && result.space_id && result.role) {
          setAccess({ user: userId, membership: result.role, invitations: [] })
          setCheckingInvite(false)
          openSpace(result)
          return
        } else {
          logInvitation('link', result.status)
          setInviteNotice(invitationErrors[result.status] ?? invitationErrors.server_error)
        }
      }
      try {
        const [membership, inbox] = await Promise.allSettled([
          rpc<Membership>('membership'),
          rpc<PendingInvitation[]>('my_space_email_invitations'),
        ])
        if (!current || stamp !== generation) return
        if (membership.status === 'rejected') throw new Error('Membership check failed')
        if (inbox.status === 'rejected') logInvitation('inbox', 'server_error')
        setNotice(inbox.status === 'rejected' ? invitationErrors.server_error : '')
        setAccess(old => ({
          user: userId, membership: membership.value,
          invitations: inbox.status === 'fulfilled' ? inbox.value ?? [] : old?.user === userId ? old.invitations : [],
        }))
        if (location.pathname === '/auth/callback' || location.pathname === '/auth/callback/') history.replaceState(null, '', '/')
      } catch {
        logInvitation('membership', 'server_error')
        if (current) setNotice(invitationErrors.server_error)
      } finally {
        refreshing = false
        if (current) setCheckingInvite(false)
      }
    }
    void refresh()
    const signal = supabase.channel('membership:' + userId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'membership_signals', filter: 'user_id=eq.' + userId }, change => {
        const membership = (change.new as { membership?: Membership }).membership
        if (!current || !membership) return
        if (membership === 'disabled') ++generation
        setAccess(old => old?.user === userId ? { ...old, membership } : membership === 'disabled' ? { user: userId, membership, invitations: [] } : old)
        if (!refreshing) void refresh()
      }).subscribe(state => { if (state === 'SUBSCRIBED') void refresh() })
    const resume = () => { if (!document.hidden) void refresh() }
    const interval = window.setInterval(resume, 60000)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      current = false
      void supabase.removeChannel(signal)
      window.clearInterval(interval)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [userId, link, retry])

  const current = access?.user === userId ? access : undefined
  async function respond(invite: string, decline: boolean) {
    const result: InvitationResult = await rpc<InvitationResult>('respond_to_space_email_invite', { invite, decline }).catch(() => ({ status: 'server_error' }))
    if (!userId || activeUser.current !== userId) return
    if (result.status === 'declined' && decline) {
      setAccess(old => old?.user === userId ? { ...old, invitations: old.invitations.filter(item => item.id !== invite) } : old)
      setRetry(value => value + 1)
    } else if (result.status === 'accepted' && result.space_id && result.role) {
      setAccess({ user: userId, membership: result.role, invitations: current?.invitations.filter(item => item.id !== invite) ?? [] })
      openSpace(result)
      if (link === '') setRetry(value => value + 1)
    } else {
      logInvitation('respond', result.status)
      throw new Error(invitationErrors[result.status] ?? invitationErrors.server_error)
    }
  }
  const toggleTheme = () => setDark(previous => !previous)
  if (!loaded || checkingInvite || (userId && !current && !notice)) return <div className="loading-screen"><Brand /><p>Connecting to your workspace…</p></div>
  if (userId && !inviteNotice && (current?.membership === 'member' || current?.membership === 'admin')) return <>
    <Suspense fallback={<div className="loading-screen"><Brand /><p>Loading your conversations…</p></div>}>
      <Workspace key={userId + ':' + destination.revision} userId={userId} role={current.membership} initialSpace={destination.space}
        dark={dark} toggleTheme={toggleTheme} invitationCount={current.invitations.length} onInvitations={() => { setShowInbox(true); setRetry(value => value + 1) }} />
    </Suspense>
    {showInbox && <Modal title="Your invitations" close={() => setShowInbox(false)}>
      <InvitationInbox invitations={current.invitations} respond={respond} />
      {notice && <p className="form-error" role="alert">{notice}</p>}
    </Modal>}
  </>
  return <AuthScreen membership={userId ? current?.membership ?? 'invite' : 'signed-out'} dark={dark} toggleTheme={toggleTheme}
    notice={notice} invitationNotice={inviteNotice} link={link} invitations={current?.invitations ?? []} respond={respond}
    retry={() => setRetry(value => value + 1)}
    dismissInvite={() => { clearInvitation(); setLink(''); setInviteNotice(''); history.replaceState(null, '', '/') }} />
}
createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && 'serviceWorker' in navigator) window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}))
