const soundPath = '/message-chime.wav'
const minSpacing = 900
const dedupWindow = 10 * 60_000
type SoundState = { lastPlayed: number; recent: [string, number][] }

export function claimNotificationSound(state: SoundState, messageId: string, now: number) {
  const recent = state.recent.filter(([, stamp]) => stamp >= now - dedupWindow).slice(-127)
  if (recent.some(([id]) => id === messageId)) return { play: false, state }
  const play = !state.lastPlayed || now - state.lastPlayed >= minSpacing
  recent.push([messageId, now])
  return { play, state: { lastPlayed: play ? now : state.lastPlayed, recent } }
}

function readSharedState(key: string): SoundState | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (data && typeof data.lastPlayed === 'number' && Array.isArray(data.recent)) return data
  } catch { /* Audio also works when storage is blocked. */ }
}

export function createNotificationSound(userId: string, enabled: () => boolean) {
  const key = 'jewgle.sound-events.' + userId
  const request = new AbortController()
  let context: AudioContext | undefined
  let buffer: Promise<AudioBuffer | undefined> | undefined
  let local: SoundState = { lastPlayed: 0, recent: [] }
  let disposed = false
  const gestures = ['pointerup', 'click', 'keydown'] as const
  function unlock() {
    if (disposed || !window.AudioContext) return
    try {
      context ??= new AudioContext()
      if (context.state !== 'running') void context.resume().catch(() => {})
      const audio = context
      buffer ??= fetch(soundPath, { signal: request.signal }).then(response => {
        if (!response.ok) throw new Error('Sound unavailable')
        return response.arrayBuffer()
      }).then(bytes => audio.decodeAudioData(bytes)).catch(() => {
        buffer = undefined
        return undefined
      })
    } catch { /* Browser audio may be denied or unavailable. */ }
  }
  for (const event of gestures) document.addEventListener(event, unlock, { capture: true, passive: true })

  return {
    async play(messageId: string) {
      if (disposed || !enabled() || context?.state !== 'running') return
      const clip = await buffer
      if (!clip) return
      const playOnce = () => {
        if (disposed || !enabled() || context?.state !== 'running') return
        try {
          const claim = claimNotificationSound(readSharedState(key) ?? local, messageId, Date.now())
          local = claim.state
          try { localStorage.setItem(key, JSON.stringify(local)) } catch { /* Keep local deduplication. */ }
          if (!claim.play) return
          const source = context.createBufferSource()
          source.buffer = clip
          source.connect(context.destination)
          source.onended = () => source.disconnect()
          source.start()
        } catch { /* Unavailable audio must never interrupt messaging. */ }
      }
      if (navigator.locks) {
        try { await navigator.locks.request(key, playOnce) }
        catch { playOnce() }
      } else playOnce()
    },
    close() {
      disposed = true
      for (const event of gestures) document.removeEventListener(event, unlock, true)
      request.abort()
      if (context) void context.close().catch(() => {})
    },
  }
}
