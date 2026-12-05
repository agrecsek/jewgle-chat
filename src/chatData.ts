import { useCallback, useEffect, useRef, useState } from 'react'
import { rpc, supabase } from './api'
import type { Attachment, Member, Message, Profile, Quote, Reaction, Room, Space, Summary } from './types'

export function useDirectory() {
  const [rooms, setRooms] = useState<Room[]>([])
  const [profiles, setProfiles] = useState<Record<string, Profile>>({})
  const [spaces, setSpaces] = useState<Record<string, Space>>({})
  const [members, setMembers] = useState<Member[]>([])
  const [departures, setDepartures] = useState<Member[]>([])
  const [summaries, setSummaries] = useState<Record<string, Summary>>({})
  const [loaded, setLoaded] = useState(false)
  const run = useRef(0)
  const summaryRun = useRef(0)
  const summaryApplied = useRef(0)
  const applySummaries = useCallback((sequence: number, summary: Summary[]) => {
    if (sequence < summaryApplied.current) return
    summaryApplied.current = sequence
    setSummaries(Object.fromEntries(summary.map(item => [item.conversation_id, item])))
  }, [])
  const refresh = useCallback(async () => {
    const sequence = ++run.current
    const summarySequence = ++summaryRun.current
    const [c, p, s, m, summary] = await Promise.all([
      supabase.from('conversations').select('id,kind,title,created_by,archived_at,deleted_at,direct_closed_at').is('deleted_at', null),
      supabase.from('profiles').select('*'),
      supabase.from('spaces').select('*'),
      supabase.from('conversation_members').select('conversation_id,user_id,removed_at,left_at,muted,pinned,space_role').or('removed_at.is.null,left_at.not.is.null'),
      rpc<Summary[]>('room_summary'),
    ])
    if (c.error || p.error || s.error || m.error) throw c.error || p.error || s.error || m.error
    if (sequence !== run.current) return
    setRooms(c.data as Room[])
    setProfiles(Object.fromEntries((p.data as Profile[]).map(profile => [profile.id, profile])))
    setSpaces(Object.fromEntries((s.data as Space[]).map(space => [space.id, space])))
    setMembers((m.data as Member[]).filter(member => !member.removed_at))
    setDepartures((m.data as Member[]).filter(member => member.left_at))
    applySummaries(summarySequence, summary)
    setLoaded(true)
  }, [applySummaries])
  const refreshSummaries = useCallback(async () => {
    const sequence = ++summaryRun.current
    const summary = await rpc<Summary[]>('room_summary')
    applySummaries(sequence, summary)
  }, [applySummaries])
  return { rooms, profiles, spaces, members, departures, summaries, loaded, refresh, refreshSummaries }
}

const merge = (previous: Message[], next: Message[]) => {
  const merged = new Map(previous.map(item => [item.id, item]))
  for (const item of next) merged.set(item.id, item)
  return [...merged.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
}

export function useTimeline(room: string, parent: string | null, report: (error: unknown) => void, anchor?: Message, parentQuote?: string | null) {
  const [messages, setMessages] = useState<Message[]>([])
  const [assets, setAssets] = useState<Attachment[]>([])
  const [reactions, setReactions] = useState<Reaction[]>([])
  const [stars, setStars] = useState(new Set<string>())
  const [pins, setPins] = useState(new Set<string>())
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const decorationRun = useRef(0)
  const [replies, setReplies] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [olderLoading, setOlderLoading] = useState(false)
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const mounted = useRef(true)
  const loadingOlder = useRef(false)
  const before = useRef<Message | undefined>(undefined)
  const page = useCallback((cursor?: Message) => rpc<Message[]>('message_page', {
    room, parent, before_time: cursor?.created_at ?? null, before_id: cursor?.id ?? null,
  }), [room, parent])
  useEffect(() => {
    mounted.current = true
    let live = true
    const firstPage = async () => {
      const initial = await page(anchor)
      if (!live) return
      const focus = anchor ? [...initial, anchor] : initial
      before.current = initial.at(-1) ?? anchor
      setMessages(current => merge(current, focus))
      setMore(initial.length === 40)
      setLoading(false)
    }
    void firstPage().catch(error => { if (live) { report(error); setLoading(false) } })
    return () => { live = false; mounted.current = false }
  }, [page, anchor, report])

  const reconcile = useCallback(async () => {
    const known = messagesRef.current.filter(message => !message.pending && !message.failed).at(-1)
    const newest = await page()
    const recovered = [...newest]
    let batch = newest
    while (known && batch.length === 40 && batch[39].created_at > known.created_at && mounted.current) {
      batch = await page(batch[39])
      recovered.push(...batch)
    }
    if (!mounted.current) return
    if (!before.current) before.current = recovered.at(-1)
    setMessages(current => merge(current, recovered))
  }, [page])

  const older = async () => {
    if (loadingOlder.current || !more || !before.current) return
    loadingOlder.current = true
    setOlderLoading(true)
    try {
      const next = await page(before.current)
      if (!mounted.current) return
      before.current = next.at(-1) ?? before.current
      setMessages(current => merge(current, next))
      setMore(next.length === 40)
    } catch (error) { report(error) }
    finally { loadingOlder.current = false; if (mounted.current) setOlderLoading(false) }
  }
  const idsKey = [...messages.filter(message => !message.pending && !message.failed).map(message => message.id), ...(parent ? [parent] : [])].join(',')
  const quoteKey = [...new Set([...messages.map(message => message.quoted_message_id), parentQuote].filter(Boolean))].join(',')
  const decorate = useCallback(async () => {
    const sequence = ++decorationRun.current
    const quoteIds = quoteKey.split(',').filter(Boolean)
    const quoteRequests = Array.from({ length: Math.ceil(quoteIds.length / 60) }, (_, i) =>
      rpc<Quote[]>('message_quote_previews', { room, quoted_ids: quoteIds.slice(i * 60, i * 60 + 60) }))
    const ids = idsKey.split(',').filter(Boolean)
    if (!ids.length && !quoteIds.length) return
    // Batch IDs to keep PostgREST URL lengths bounded for long-lived rooms.
    const chunks = Array.from({ length: Math.ceil(ids.length / 60) }, (_, i) => ids.slice(i * 60, (i + 1) * 60))
    const [batches, originals] = await Promise.all([Promise.all(chunks.map(async chunk => {
      const [a, r, s, p, t] = await Promise.all([
        supabase.from('message_attachments').select('*').in('message_id', chunk).is('removed_at', null),
        supabase.from('message_reactions').select('message_id,emoji,user_id,active').in('message_id', chunk).eq('active', true),
        supabase.from('starred_messages').select('message_id').in('message_id', chunk),
        supabase.from('pinned_messages').select('message_id').in('message_id', chunk).eq('active', true),
        parent ? Promise.resolve([]) : rpc<{ parent_id: string; replies: number }[]>('thread_counts', { message_ids: chunk }),
      ])
      if (a.error || r.error || s.error || p.error) throw a.error || r.error || s.error || p.error
      return { a: a.data as Attachment[], r: r.data as Reaction[], s: s.data, p: p.data, t }
    })), Promise.all(quoteRequests).catch(error => { report(error); return [] })])
    if (!mounted.current || sequence !== decorationRun.current) return
    setQuotes(Object.fromEntries(originals.flat().map(item => [item.id, item])))
    setAssets(batches.flatMap(batch => batch.a))
    setReactions(batches.flatMap(batch => batch.r))
    setStars(new Set(batches.flatMap(batch => batch.s.map(item => item.message_id))))
    setPins(new Set(batches.flatMap(batch => batch.p.map(item => item.message_id))))
    setReplies(Object.fromEntries(batches.flatMap(batch => batch.t.map(item => [item.parent_id, item.replies]))))
  }, [idsKey, parent, quoteKey, report, room])
  const decorateRef = useRef(decorate)
  decorateRef.current = decorate
  useEffect(() => { void decorate().catch(report) }, [decorate, report])
  useEffect(() => {
    let decorationTimer = 0
    const debounceDecorations = () => {
      window.clearTimeout(decorationTimer)
      decorationTimer = window.setTimeout(() => void decorateRef.current().catch(report), 105)
    }
    const channel = supabase.channel('timeline:' + room + ':' + (parent ?? 'root') + ':' + crypto.randomUUID())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: 'conversation_id=eq.' + room }, payload => {
        const message = payload.new as Message
        if (!message.id) return
        if (message.parent_id === parent) setMessages(current => merge(current, [message]))
        if (payload.eventType === 'UPDATE' || (!parent && message.parent_id)) debounceDecorations()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions', filter: 'conversation_id=eq.' + room }, debounceDecorations)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'message_attachments', filter: 'conversation_id=eq.' + room }, debounceDecorations)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pinned_messages', filter: 'conversation_id=eq.' + room }, debounceDecorations)
      .subscribe(state => { if (state === 'SUBSCRIBED') { if (!anchor) void reconcile().catch(report); debounceDecorations() } })
    const resume = () => { void reconcile().catch(report); debounceDecorations() }
    window.addEventListener('online', resume)
    return () => {
      window.clearTimeout(decorationTimer)
      window.removeEventListener('online', resume)
      void supabase.removeChannel(channel)
    }
  }, [room, parent, reconcile, report, anchor])

  const put = (message: Message) => setMessages(current => merge(current, [message]))
  return { messages, assets, reactions, stars, pins, replies, quotes, loading, older, more, olderLoading, put, decorate, reconcile }
}
