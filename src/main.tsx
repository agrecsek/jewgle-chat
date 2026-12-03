import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { backendReady, errorText, rpc, supabase } from './api'
import { AuthScreen, Brand, clearInvitation, takeInvitationFromLocation } from './Auth'
import type { Membership } from './types'
import './style.css'

const Workspace = lazy(() => import('./Workspace').then(module => ({ default: module.Workspace })))

takeInvitationFromLocation()
function App() {
  const [identity, setIdentity] = useState<Session | null>(null)
  const [membership, setMembership] = useState<Membership | null>(null)
  const [loaded, setLoaded] = useState(!backendReady)
  const [notice, setNotice] = useState('')
  const [dark, setDark] = useState(() => localStorage.getItem('jewgle.theme') === 'dark' ||
    (!localStorage.getItem('jewgle.theme') && matchMedia('(prefers-color-scheme: dark)').matches))
  const userId = identity?.user.id
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#132018' : '#f7f9f6')
    localStorage.setItem('jewgle.theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    if (!backendReady) return
    const { data: auth } = supabase.auth.onAuthStateChange((_event, session) => {
      setIdentity(session)
      setLoaded(true)
    })
    return () => auth.subscription.unsubscribe()
  }, [])
  const onMember = useCallback((role: Membership) => {
    setMembership(role)
    if (role === 'member' || role === 'admin') clearInvitation()
    if (location.pathname !== '/') history.replaceState(null, '', '/')
  }, [])
  useEffect(() => {
    if (!userId) return
    let current = true
    const refresh = async () => {
      try {
        const role = await rpc<Membership>('membership')
        if (current) { onMember(role); setNotice('') }
      } catch (error) {
        if (current) setNotice(errorText(error))
      }
    }
    void refresh()
    const signal = supabase.channel('membership:' + userId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'membership_signals', filter: 'user_id=eq.' + userId }, change => {
        const role = (change.new as { membership?: Membership }).membership
        if (current && role) onMember(role)
      }).subscribe(state => { if (state === 'SUBSCRIBED') void refresh() })
    const interval = window.setInterval(() => { if (!document.hidden) void refresh() }, 60000)
    const resume = () => { if (!document.hidden) void refresh() }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      current = false
      void supabase.removeChannel(signal)
      setMembership(null)
      window.clearInterval(interval)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [userId, onMember])
  const toggleTheme = () => setDark(previous => !previous)
  if (!loaded || (userId && !membership && !notice)) return <div className="loading-screen"><Brand /><p>Connecting to your workspace…</p></div>
  if (userId && (membership === 'member' || membership === 'admin')) return <Suspense fallback={<div className="loading-screen"><Brand /><p>Loading your conversations…</p></div>}><Workspace key={userId} userId={userId} role={membership} dark={dark} toggleTheme={toggleTheme} /></Suspense>
  return <AuthScreen membership={userId ? membership ?? 'invite' : 'signed-out'} onMember={onMember} dark={dark} toggleTheme={toggleTheme} notice={notice} />
}
createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && 'serviceWorker' in navigator) window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}))
