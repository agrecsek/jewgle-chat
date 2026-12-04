import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { backendReady, errorText, rpc, supabase } from './api'
import { AuthScreen, Brand, clearInvitation, pendingInvitation, takeInvitationFromLocation } from './Auth'
import type { Membership } from './types'
import { applyTheme, prefersDarkTheme } from './theme'
import './style.css'

const Workspace = lazy(() => import('./Workspace').then(module => ({ default: module.Workspace })))

const inviteErrors: Record<string, string> = {
  connection: 'Could not check the invitation. Reload this page to try again.',
  wrong_account: 'Use the Google account that received this invitation.',
  unavailable: 'This invitation has expired, been revoked, or already been used.',
  identity: 'A verified Google email address is required.',
  disabled: 'This account no longer has workspace access.',
  closed: 'New workspace registrations are closed. Contact the space owner.',
  rate_limit: 'Too many invitation attempts. Try again in 15 minutes.',
}
const requestedSpace = new URLSearchParams(location.search).get('space') ?? undefined

takeInvitationFromLocation()
function App() {
  const [identity, setIdentity] = useState<Session | null>(null)
  const [membership, setMembership] = useState<Membership | null>(null)
  const [loaded, setLoaded] = useState(!backendReady)
  const [notice, setNotice] = useState('')
  const [inviteNotice, setInviteNotice] = useState('')
  const [initialSpace, setInitialSpace] = useState(requestedSpace)
  const [checkingInvite, setCheckingInvite] = useState(false)
  const [dark, setDark] = useState(prefersDarkTheme)
  const userId = identity?.user.id
  useEffect(() => { applyTheme(dark) }, [dark])
  useEffect(() => {
    if (!backendReady) return
    const { data: auth } = supabase.auth.onAuthStateChange((_event, session) => {
      setIdentity(session)
      setLoaded(true)
    })
    return () => auth.subscription.unsubscribe()
  }, [])
  useEffect(() => {
    if (!userId) return
    let current = true
    let refreshing = false
    let invitationChecked = false
    const refresh = async () => {
      if (refreshing) return
      refreshing = true
      try {
        const token = pendingInvitation()
        if (token && !invitationChecked) {
          invitationChecked = true
          setCheckingInvite(true)
          const result = await rpc<{ status: string; space_id?: string }>('accept_space_email_invite', { token })
            .catch(() => ({ status: 'connection', space_id: undefined }))
          if (!current) return
          if (result.status === 'accepted' && result.space_id) {
            clearInvitation()
            setInviteNotice('')
            setInitialSpace(result.space_id)
            history.replaceState(null, '', '/?space=' + encodeURIComponent(result.space_id))
          } else {
            setInviteNotice(inviteErrors[result.status] ?? 'This invitation could not be opened.')
          }
        }
        const role = await rpc<Membership>('membership')
        if (current) {
          setMembership(role)
          setNotice('')
          if (location.pathname === '/auth/callback') history.replaceState(null, '', '/')
        }
      } catch (error) {
        if (current) setNotice(errorText(error))
      } finally {
        refreshing = false
        if (current) setCheckingInvite(false)
      }
    }
    void refresh()
    const signal = supabase.channel('membership:' + userId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'membership_signals', filter: 'user_id=eq.' + userId }, change => {
        const role = (change.new as { membership?: Membership }).membership
        if (current && role) setMembership(role)
      }).subscribe(state => { if (state === 'SUBSCRIBED') void refresh() })
    const interval = window.setInterval(() => { if (!document.hidden) void refresh() }, 60000)
    const resume = () => { if (!document.hidden) void refresh() }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      current = false
      void supabase.removeChannel(signal)
      setMembership(null)
      setInviteNotice('')
      setCheckingInvite(false)
      window.clearInterval(interval)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [userId])
  const toggleTheme = () => setDark(previous => !previous)
  if (!loaded || checkingInvite || (userId && !membership && !notice)) return <div className="loading-screen"><Brand /><p>Connecting to your workspace…</p></div>
  if (userId && !inviteNotice && (membership === 'member' || membership === 'admin')) return <Suspense fallback={<div className="loading-screen"><Brand /><p>Loading your conversations…</p></div>}><Workspace key={userId} userId={userId} role={membership} initialSpace={initialSpace} dark={dark} toggleTheme={toggleTheme} /></Suspense>
  return <AuthScreen membership={userId ? membership ?? 'invite' : 'signed-out'} dark={dark} toggleTheme={toggleTheme} notice={notice}
    invitationNotice={inviteNotice} dismissInvite={() => { clearInvitation(); setInviteNotice(''); history.replaceState(null, '', '/') }} />
}
createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && 'serviceWorker' in navigator) window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}))
