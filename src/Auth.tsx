import { ArrowRight, Hash, Image, LockKeyhole, Moon, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { backendReady, errorText, rpc, supabase } from './api'
import type { Membership } from './types'

const pendingKey = 'jewgle.pending-invitation'
type Pending = { code: string; time: number }
const validCode = (code: string) => /^[a-f\d]{32}$/i.test(code.trim())
export function pendingInvitation(): string {
  try {
    const current: Pending = JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null')
    if (current && Date.now() - current.time < 30 * 60 * 1000) return current.code
    sessionStorage.removeItem(pendingKey)
  } catch { /* Storage may be unavailable. */ }
  return ''
}
export function takeInvitationFromLocation() {
  const url = new URL(location.href)
  const code = url.pathname === '/join' ? url.searchParams.get('code') ?? '' : ''
  if (code) {
    if (validCode(code)) {
      try { sessionStorage.setItem(pendingKey, JSON.stringify({ code, time: Date.now() })) } catch { /* The member can paste the code after signing in. */ }
    }
    url.searchParams.delete('code')
    history.replaceState(null, '', url.pathname + url.search)
  }
}
export function clearInvitation() { try { sessionStorage.removeItem(pendingKey) } catch { /* Storage unavailable. */ } }

const outcomes: Record<string, string> = {
  invalid: 'This invitation is invalid, expired, revoked, or has reached its limit.',
  rate_limit: 'Too many attempts. Try again in 15 minutes.',
  closed: 'New registrations are currently closed.',
  identity: 'Sign in with a verified Google account.',
  disabled: 'This account no longer has access. Contact an administrator.',
}
export function Brand({ className = '' }: { className?: string }) {
  return <div className={'brand ' + className}><img src="/jewgle.png" alt="" /><span>Jewgle <b>Chat</b></span></div>
}
export function AuthScreen({ membership, onMember, dark, toggleTheme, notice }: { membership: Membership | 'signed-out'; onMember: (role: Membership) => void; dark: boolean; toggleTheme: () => void; notice?: string }) {
  const [code, setCode] = useState(pendingInvitation)
  const [message, setMessage] = useState(notice ?? '')
  const [busy, setBusy] = useState(false)
  const [enterCode, setEnterCode] = useState(location.pathname === '/join' && !pendingInvitation())
  const signedIn = membership !== 'signed-out'
  const invited = !signedIn && Boolean(pendingInvitation())
  useEffect(() => { if (notice) setMessage(notice) }, [notice])
  useEffect(() => {
    const pending = pendingInvitation()
    if (membership !== 'invite' || !pending) return
    clearInvitation()
    void rpc<string>('redeem_invite', { code: pending }).then(result => {
      if (result === 'member' || result === 'admin' || result === 'disabled') onMember(result)
      else setMessage(outcomes[result] ?? 'This invitation could not be redeemed.')
    }).catch(error => setMessage(errorText(error)))
  }, [membership, onMember])
  async function google(event?: FormEvent) {
    event?.preventDefault()
    if (enterCode && !validCode(code)) { setMessage('Enter the 32-character invitation code.'); return }
    if (validCode(code)) {
      try { sessionStorage.setItem(pendingKey, JSON.stringify({ code: code.trim(), time: Date.now() })) }
      catch { setMessage('Keep your invitation code handy to enter again after sign-in.'); }
    }
    setBusy(true)
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google', options: { redirectTo: location.origin + '/auth/callback', scopes: 'openid email profile' },
    })
    if (error) { setMessage(errorText(error)); setBusy(false) }
  }
  async function redeem(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    try {
      const result = await rpc<string>('redeem_invite', { code: code.trim() })
      if (result === 'member' || result === 'admin' || result === 'disabled') onMember(result)
      else setMessage(outcomes[result] ?? 'This invitation could not be redeemed.')
    } catch (error) { setMessage(errorText(error)) }
    finally { setBusy(false) }
  }

  return <main className="auth-page">
    <header className="auth-top"><Brand /><button className="theme-switch" type="button" onClick={toggleTheme} aria-label={dark ? 'Use light mode' : 'Use dark mode'}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button></header>
    <div className="auth-layout">
      <section className="auth-content">
        <div className="auth-mark"><img src="/jewgle.png" alt="" /></div>
        <span className="invite-label"><LockKeyhole size={13} /> Invite only</span>
        <h1>{membership === 'disabled' ? 'Access unavailable.' : signedIn ? 'Enter your invitation.' : invited ? 'You’re invited.' : 'Welcome to Jewgle Chat.'}</h1>
        <p>{membership === 'disabled' ? outcomes.disabled : signedIn ? 'Use the invitation code shared with you to join the workspace.' : 'A private place for your conversations, photos, and favorite GIFs.'}</p>
        {(signedIn && membership !== 'disabled' || enterCode && !signedIn) && <form className="invite-form" onSubmit={signedIn ? redeem : google}>
          <label htmlFor="invite-code">Invitation code</label>
          <input id="invite-code" value={code} onChange={event => setCode(event.target.value)} autoComplete="off" spellCheck={false} maxLength={40} placeholder="Paste your invitation code" required />
          <button className="primary" disabled={busy || !backendReady}>{signedIn ? 'Join Jewgle Chat' : 'Continue with Google'}<ArrowRight size={17} /></button>
        </form>}
        {!signedIn && !enterCode && <button type="button" className="google-button" onClick={() => void google()} disabled={!backendReady || busy}>
          <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7A22.7 22.7 0 0 0 24 0 24 24 0 0 0 2.6 13.2l7.8 6.1A14.4 14.4 0 0 1 24 9.5Z"/><path fill="#4285F4" d="M46.9 24.6c0-1.5-.1-3.1-.4-4.6H24v9.2h12.9a11 11 0 0 1-4.8 7.2l7.7 6c4.5-4.1 7.1-10.3 7.1-17.8Z"/><path fill="#FBBC05" d="M10.4 28.7a14.4 14.4 0 0 1 0-9.4l-7.8-6.1a24 24 0 0 0 0 21.6l7.8-6.1Z"/><path fill="#34A853" d="M24 48c6.5 0 12-2.2 16-5.7l-7.8-6c-2.1 1.4-4.9 2.2-8.2 2.2a14.4 14.4 0 0 1-13.6-9.8l-7.8 6.1A24 24 0 0 0 24 48Z"/></svg>
          {busy ? 'Connecting…' : 'Sign in with Google'}
        </button>}
        {!signedIn && <button type="button" className="auth-link" onClick={() => setEnterCode(!enterCode)}>{enterCode ? 'Back to sign in' : 'I have an invitation code'}</button>}
        {signedIn && <button type="button" className="auth-link" onClick={() => void supabase.auth.signOut()}>Use a different Google account</button>}
        {!backendReady && <p className="auth-notice" role="status">Connect Supabase to enable sign-in.</p>}
        {message && <p className="auth-notice" role="alert">{message}</p>}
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
