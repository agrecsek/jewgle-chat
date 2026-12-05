const pendingKey = 'jewgle.pending-space-invitation'
const validToken = /^[a-f0-9]{64}$/
// Empty means no link, null means the user opened an incomplete/invalid link.
export type InvitationLink = string | null
let captured: InvitationLink = ''

export function takeInvitationFromLocation(): InvitationLink {
  const url = new URL(location.href)
  const fragment = new URLSearchParams(url.hash.slice(1))
  const joinPage = /^\/join\/?$/.test(url.pathname)
  if ((joinPage || url.pathname === '/') && (fragment.has('invite') || (joinPage && url.searchParams.has('code')))) {
    const token = fragment.get('invite') ?? ''
    captured = validToken.test(token) ? token : null
    try {
      if (captured) sessionStorage.setItem(pendingKey, captured)
      else sessionStorage.removeItem(pendingKey)
    } catch { /* The signed-in inbox is available without browser storage. */ }
    fragment.delete('invite')
    url.hash = fragment.toString()
    if (joinPage) url.searchParams.delete('code')
    history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  } else if (captured === '') {
    try { captured = sessionStorage.getItem(pendingKey) ?? '' } catch { /* Storage may be unavailable. */ }
    if (captured && !validToken.test(captured)) captured = null
    if (joinPage && captured === '') captured = null
  }
  return captured
}

export function clearInvitation() {
  captured = ''
  try { sessionStorage.removeItem(pendingKey) } catch { /* Storage may be unavailable. */ }
}

export const firstInvitation = takeInvitationFromLocation()
