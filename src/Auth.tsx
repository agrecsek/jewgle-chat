import { Hash, Image, LockKeyhole, Moon, Sun } from 'lucide-react'
import { useState } from 'react'
import { backendReady, errorText, supabase } from './api'
import type { Membership } from './types'

const pendingKey = 'jewgle.pending-space-invitation'
const validToken = /^[a-f0-9]{64}$/
let capturedToken = ''

export function pendingInvitation(): string {
  try {
    const token = sessionStorage.getItem(pendingKey) ?? capturedToken
    return validToken.test(token) ? token : ''
  } catch { return capturedToken }
}
export function takeInvitationFromLocation() {
  const url = new URL(location.href)
  if (url.pathname !== '/join') return
  const token = new URLSearchParams(url.hash.slice(1)).get('invite') ?? ''
  if (validToken.test(token)) {
    capturedToken = token
    try { sessionStorage.setItem(pendingKey, token) } catch { /* Same-page sign-in can still use the in-memory token. */ }
  }
  if (url.hash || url.searchParams.has('code')) {
    url.hash = ''
    url.searchParams.delete('code')
    history.replaceState(null, '', url.pathname + url.search)
  }
}
export function clearInvitation() {
  capturedToken = ''
  try { sessionStorage.removeItem(pendingKey) } catch { /* Storage unavailable. */ }
}

export function Brand({ className = '' }: { className?: string }) {
  return <div className={'brand ' + className}><img src="/jewgle.png" alt="" /><span>Jewgle <b>Chat</b></span></div>
}
export function AuthScreen({ membership, dark, toggleTheme, notice, invitationNotice, dismissInvite }: {
  membership: Membership | 'signed-out'
  dark: boolean
  toggleTheme: () => void
  notice?: string
  invitationNotice?: string
  dismissInvite: () => void
}) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const signedIn = membership !== 'signed-out'
  const invited = Boolean(pendingInvitation())
  async function google() {
    setBusy(true)
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: location.origin + '/auth/callback', scopes: 'openid email profile', queryParams: invited ? { prompt: 'select_account' } : undefined },
      })
      if (error) throw error
    } catch (error) { setMessage(errorText(error)); setBusy(false) }
  }
  return <main className="auth-page">
    <header className="auth-top"><Brand /><button className="theme-switch" type="button" onClick={toggleTheme} aria-label={dark ? 'Use light mode' : 'Use dark mode'}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button></header>
    <div className="auth-layout">
      <section className="auth-content">
        <div className="auth-mark"><img src="/jewgle.png" alt="" /></div>
        <span className="invite-label"><LockKeyhole size={13} /> Invite only</span>
        <h1>{membership === 'disabled' ? 'Access unavailable.' : invitationNotice ? 'Could not join the space.' : invited ? 'You’re invited.' : signedIn ? 'Invitation required.' : 'Welcome to Jewgle Chat.'}</h1>
        <p>{membership === 'disabled' ? 'This account no longer has access. Contact an administrator.' : invited ? 'Sign in with the Google account that received the invitation email.' : signedIn ? 'Ask a space owner to send an invitation to your Google email address.' : 'A private place for your conversations, photos, and favorite GIFs.'}</p>
        {!signedIn && <button type="button" className="google-button" onClick={() => void google()} disabled={!backendReady || busy}>
          <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7A22.7 22.7 0 0 0 24 0 24 24 0 0 0 2.6 13.2l7.8 6.1A14.4 14.4 0 0 1 24 9.5Z"/><path fill="#4285F4" d="M46.9 24.6c0-1.5-.1-3.1-.4-4.6H24v9.2h12.9a11 11 0 0 1-4.8 7.2l7.7 6c4.5-4.1 7.1-10.3 7.1-17.8Z"/><path fill="#FBBC05" d="M10.4 28.7a14.4 14.4 0 0 1 0-9.4l-7.8-6.1a24 24 0 0 0 0 21.6l7.8-6.1Z"/><path fill="#34A853" d="M24 48c6.5 0 12-2.2 16-5.7l-7.8-6c-2.1 1.4-4.9 2.2-8.2 2.2a14.4 14.4 0 0 1-13.6-9.8l-7.8 6.1A24 24 0 0 0 24 48Z"/></svg>
          {busy ? 'Connecting…' : 'Sign in with Google'}
        </button>}
        {signedIn && <button type="button" className="auth-link" onClick={() => void supabase.auth.signOut()}>Use a different Google account</button>}
        {invitationNotice && (membership === 'member' || membership === 'admin') && <button type="button" className="auth-link" onClick={dismissInvite}>Continue to workspace</button>}
        {!backendReady && <p className="auth-notice" role="status">Connect Supabase to enable sign-in.</p>}
        {(invitationNotice || notice || message) && <p className="auth-notice" role="alert">{invitationNotice || notice || message}</p>}
      </section>
      <aside className="auth-art" aria-hidden="true">
        <div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" /><div className="art-orbit orbit-three" />
        <div className="art-window">
          <div className="art-bar"><span className="art-icon"><Hash size={22} /></span><div><b>Photo club</b><small>Space</small></div><span className="art-dot" /></div>
          <div className="art-messages">
            <div className="art-message"><span className="art-avatar">M</span><div><small>Maya</small><span>Anybody up for a photo walk?</span></div></div>
            <div className="art-picture"><div className="art-sun" /><div className="art-hill hill-one" /><div className="art-hill hill-two" /><div className="art-hill hill-three" /><span><Image size={17} /></span></div>
            <div className="art-message outgoing"><div><span>Count me in! 📷</span></div><span className="art-avatar">J</span></div>
          </div>
        </div>
        <span className="art-reaction">🙌 <b>3</b></span>
        <span className="art-image-icon"><Image size={26} /></span>
      </aside>
    </div>
    <footer className="auth-footer">
      <span className="auth-footer-status"><LockKeyhole size={13} /> Private workspace</span>
      <nav aria-label="Legal"><a href="/privacy">Privacy Policy</a><a href="/terms">Terms of Service</a></nav>
    </footer>
  </main>
}
