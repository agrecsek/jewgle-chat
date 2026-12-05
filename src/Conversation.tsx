import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, Copy, Ellipsis, MessageCircle, Pencil, Pin, Quote as QuoteIcon, SmilePlus, Star, Trash2 } from 'lucide-react'
import { rpc } from './api'
import { useTimeline } from './chatData'
import { Composer, QuoteSummary } from './Composer'
import type { SendDraft } from './Composer'
import { AttachmentTile, webLinks } from './Media'
import type { ViewerRequest } from './Media'
import type { AppSettings, Message, Profile, Quote } from './types'
import { clock, dayLabel, emoji } from './types'
import { Avatar, Empty, IconButton } from './ui'

type Props = {
  room: string; parent?: Message; active: boolean; title: string; userId: string; profiles: Record<string, Profile>;
  roomProfiles: Profile[]; settings?: AppSettings; archived?: boolean; closed?: boolean; departure?: { name: string; time: string }; moderator?: boolean; readAt?: string | null; anchor?: Message;
  onRead?: (message: Message) => void; onThread?: (message: Message) => void; onProfile: (profile: Profile) => void;
  onJump: (message: Message) => Promise<void>; onViewer: (request: ViewerRequest) => void; report: (error: unknown) => void; online: (id: string) => boolean
  typingNames: string[]; typing: () => void
}
export function MessageBody({ body }: { body: string }) {
  const [gif, setGif] = useState('')
  const tokens = body.split(/(https?:\/\/[^\s<>"']+|\*\*[^*\n]+\*\*|`[^`\n]+`)/gi).filter(Boolean)
  const gifLink = webLinks(body).find(link => /^https:\/\//i.test(link) && /\.gif(?:[?#]|$)/i.test(link))
  return <div className="message-body">{tokens.map((token, index) => /^https?:\/\//i.test(token)
    ? <a href={token} target="_blank" rel="noreferrer" key={index}>{token}</a>
    : token.startsWith('**') ? <strong key={index}>{token.slice(2, -2)}</strong>
    : token.startsWith('`') ? <code key={index}>{token.slice(1, -1)}</code> : token)}
    {gifLink && (gif === gifLink ? <img className="external-gif" src={gifLink} alt="Shared GIF" loading="lazy" referrerPolicy="no-referrer" onError={() => setGif('')} /> :
      <button type="button" className="gif-button" onClick={() => setGif(gifLink)}>Load external GIF</button>)}
  </div>
}

export function Conversation({ room, parent, active, title, userId, profiles, roomProfiles, settings, archived, closed, departure, moderator, readAt, anchor, onRead, onThread, onProfile, onJump, onViewer, report, online, typingNames, typing }: Props) {
  const timeline = useTimeline(room, parent?.id ?? null, report, anchor, parent?.quoted_message_id)
  const list = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const nearBottom = useRef(true)
  const firstScroll = useRef(false)
  const keepPosition = useRef<{ height: number; top: number } | null>(null)
  const [draftQuote, setDraftQuote] = useState<Quote>()
  const [highlight, setHighlight] = useState('')
  const highlightTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(highlightTimer.current), [])
  const [jump, setJump] = useState(false)
  const [menu, setMenu] = useState<{ id: string; mode: 'options' | 'reactions' }>()
  const [edit, setEdit] = useState<{ id: string; body: string }>()
  const [confirmDelete, setConfirmDelete] = useState('')
  const [pastRead] = useState(readAt)
  const [pendingFiles, setPendingFiles] = useState<Record<string, SendDraft['files']>>({})
  const last = timeline.messages.at(-1)
  const canQuote = !archived && !parent?.deleted_at
  const unread = pastRead !== undefined && timeline.messages.find(item => !item.pending && !item.deleted_at && item.sender_id !== userId && (!pastRead || item.created_at > pastRead))
  const jumpBottom = (smooth = true) => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: smooth ? 'smooth' : 'instant' }); setJump(false); nearBottom.current = true }
  useLayoutEffect(() => {
    if (timeline.loading || !list.current) return
    if (keepPosition.current) {
      list.current.scrollTop = keepPosition.current.top + list.current.scrollHeight - keepPosition.current.height
      keepPosition.current = null
    } else if (!firstScroll.current) {
      firstScroll.current = true
      if (anchor) document.getElementById('message-' + anchor.id)?.scrollIntoView({ block: 'center' })
      else jumpBottom(false)
    } else if (nearBottom.current) jumpBottom(false)
    else setJump(true)
  }, [timeline.loading, timeline.messages, anchor])
  useEffect(() => {
    if (last && active && nearBottom.current && !anchor && !last.pending && !last.failed) onRead?.(last)
  }, [last, active, onRead, anchor])
  useEffect(() => {
    const resizeObserver = new ResizeObserver(() => { if (nearBottom.current && !anchor) jumpBottom(false) })
    if (bottom.current?.parentElement) resizeObserver.observe(bottom.current.parentElement)
    return () => resizeObserver.disconnect()
  }, [anchor])
  function older() {
    if (!timeline.more || timeline.olderLoading || !list.current) return
    keepPosition.current = { height: list.current.scrollHeight, top: list.current.scrollTop }
    void timeline.older()
  }
  async function send(draft: SendDraft) {
    const optimistic: Message = {
      id: draft.id, body: draft.body, conversation_id: room, parent_id: parent?.id ?? null,
      sender_id: userId, quoted_message_id: draft.quote?.id ?? null, mention_ids: draft.mentions, created_at: new Date().toISOString(), edited_at: null, deleted_at: null, pending: true,
    }
    setPendingFiles(current => ({ ...current, [draft.id]: draft.files }))
    timeline.put(optimistic)
    jumpBottom(false)
    try {
      const sent = await rpc<Message>(draft.quote ? 'send_message_with_quote' : 'send_message', {
        message: draft.id, room, content: draft.body, parent: parent?.id ?? null, attachment_ids: draft.files.map(item => item.id), mentions: draft.mentions,
        ...(draft.quote ? { quote: draft.quote.id } : {}),
      })
      timeline.put(sent)
      if (!parent) onRead?.(sent)
    } catch (error) {
      // A lost response can follow a successful commit. Match the client identifier before marking it failed.
      try {
        const recovered = await rpc<Message[]>('find_message', { room, message: draft.id })
        if (recovered[0]) { timeline.put(recovered[0]); return }
      } catch { /* The next submission retries the same ID. */ }
      timeline.put({ ...optimistic, pending: false, failed: true })
      throw error
    } finally {
      setPendingFiles(current => { const result = { ...current }; delete result[draft.id]; return result })
    }
  }
  function perform(operation: string, params: Record<string, unknown>) {
    void rpc(operation, params).then(async () => {
      if (operation === 'edit_message' || operation === 'remove_message') {
        const [changed] = await rpc<Message[]>('find_message', { room, message: params.message })
        if (changed) timeline.put(changed)
      }
      await timeline.decorate()
    }).catch(report)
    setMenu(undefined)
  }
  async function jumpToQuote(id: string) {
    const [original] = await rpc<Message[]>('find_message', { room, message: id })
    if (!original || original.deleted_at) throw new Error('The quoted message is unavailable.')
    const target = list.current?.querySelector('#message-' + id + ', #thread-origin-' + id)
    if (!target) { await onJump(original); return }
    target.scrollIntoView({ block: 'center', behavior: 'instant' })
    setHighlight(id)
    window.clearTimeout(highlightTimer.current)
    highlightTimer.current = window.setTimeout(() => setHighlight(''), 2200)
  }
  function chooseQuote(message: Message, hasAttachment: boolean) {
    setMenu(undefined)
    setDraftQuote({ id: message.id, sender_id: message.sender_id, excerpt: [...message.body].slice(0, 240).join(''), has_attachment: hasAttachment })
  }
  const renderMessage = (message: Message, prior?: Message, original = false) => {
    const author = profiles[message.sender_id]
    const self = message.sender_id === userId
    const deleted = Boolean(message.deleted_at)
    const contentFiles = [...new Map([...timeline.assets.filter(file => file.message_id === message.id), ...(pendingFiles[message.id] ?? [])].map(file => [file.id, file])).values()]
    const dayChange = !prior || new Date(prior.created_at).toDateString() !== new Date(message.created_at).toDateString()
    const grouped = !dayChange && prior?.sender_id === message.sender_id && !prior.deleted_at && !deleted &&
      new Date(message.created_at).getTime() - new Date(prior.created_at).getTime() < 4 * 60000 && (!unread || unread.id !== message.id)
    const quotedId = message.quoted_message_id
    const quoted = quotedId ? timeline.quotes[quotedId] ?? (message.pending && draftQuote?.id === quotedId ? draftQuote : undefined) : undefined
    const reactions = timeline.reactions.filter(reaction => reaction.message_id === message.id)
    const replies = timeline.replies[message.id] || 0
    const allowed = !deleted && !message.pending && !message.failed && !original
    return <div key={message.id}>
      {!original && !parent && dayChange && <div className="date-divider"><span>{dayLabel(message.created_at)}</span></div>}
      {!original && unread && unread.id === message.id && <div className="unread-divider"><span>New messages</span></div>}
      <article className={'message-row ' + (self ? 'own ' : '') + (grouped ? 'grouped ' : '') + (message.id === (highlight || anchor?.id) ? 'highlight ' : '') + (original ? 'original-message' : '')}
        id={original ? 'thread-origin-' + message.id : 'message-' + message.id}>
        <div className="message-avatar">{!grouped && <Avatar profile={author} size={34} onClick={author ? () => onProfile(author) : undefined} />}</div>
        <div className="message-main">
          {!grouped && <div className="message-byline"><b>{self ? 'You' : author?.display_name ?? 'Member'}</b><time dateTime={message.created_at}>{clock(message.created_at)}</time>
            {timeline.pins.has(message.id) && <Pin size={12} aria-label="Pinned" />}{timeline.stars.has(message.id) && <Star size={12} aria-label="Starred" />}</div>}
          {!deleted && quotedId && (quoted
            ? <button type="button" className="quoted-message" aria-label="Jump to quoted message" onClick={() => void jumpToQuote(quotedId).catch(report)}>
              <QuoteSummary quote={quoted} author={profiles[quoted.sender_id]?.display_name} />
            </button>
            : <span className="quoted-message unavailable"><QuoteIcon size={16} /> Quoted message unavailable</span>)}
          {edit?.id === message.id ? <form className="edit-message" onSubmit={event => { event.preventDefault(); const content = edit.body; setEdit(undefined); perform('edit_message', { message: message.id, content, mentions: message.mention_ids.filter(id => profiles[id] && content.includes('@' + profiles[id].display_name)) }) }}>
            <textarea aria-label="Edit message" maxLength={8000} value={edit.body} onChange={event => setEdit({ ...edit, body: event.target.value })} />
            <button className="primary">Save</button><button className="secondary" type="button" onClick={() => setEdit(undefined)}>Cancel</button>
          </form> : <>
            {(message.body || deleted) && <div className={'bubble ' + (deleted ? 'deleted' : '')}>{deleted ? 'Message removed' : <MessageBody body={message.body} />}</div>}
            {!deleted && !!contentFiles.length && <div className={'message-files ' + (contentFiles.some(file => file.category === 'image') ? 'with-images' : '')}>
              {contentFiles.map(file => <AttachmentTile key={file.id} file={file} open={() => onViewer({ id: file.id, items: file.category === 'image'
                ? [...new Map([...timeline.assets, ...contentFiles].filter(asset => asset.category === 'image').map(asset => [asset.id, asset])).values()] : [file] })} report={report} />)}
            </div>}
            {message.edited_at && !deleted && <span className="message-status">Edited</span>}
            {message.pending && <span className="message-status">Sending…</span>}
            {message.failed && <span className="message-status failed">Send failed. Retry from the composer.</span>}
          </>}
          {!deleted && reactions.length > 0 && <div className="reactions">{[...new Set(reactions.map(reaction => reaction.emoji))].map(symbol => {
            const picked = reactions.filter(reaction => reaction.emoji === symbol)
            const mine = picked.some(reaction => reaction.user_id === userId)
            return <button type="button" className={mine ? 'picked' : ''} key={symbol} aria-pressed={mine} aria-label={symbol + ' ' + picked.length + ' reactions'} disabled={archived}
              title={picked.map(reaction => profiles[reaction.user_id]?.display_name ?? 'Member').join(', ')}
              onClick={() => perform('set_reaction', { message: message.id, symbol, enabled: !mine })}>{symbol} {picked.length}</button>
          })}</div>}
          {!parent && replies > 0 && <button type="button" className="thread-link" onClick={() => onThread?.(message)}><MessageCircle size={15} />{replies} {replies === 1 ? 'reply' : 'replies'}</button>}
          {confirmDelete === message.id && <div className="confirmation"><span>Remove this message?</span><button className="danger" type="button" onClick={() => { perform('remove_message', { message: message.id }); setConfirmDelete('') }}>Remove</button>
            <button className="secondary" type="button" onClick={() => setConfirmDelete('')}>Cancel</button></div>}
        </div>
        {(allowed || (original && !deleted && canQuote)) && <div className={'message-actions ' + (menu?.id === message.id ? 'open' : '')}>
          {canQuote && <IconButton label="Quote in reply" onClick={() => chooseQuote(message, contentFiles.length > 0)}><QuoteIcon size={16} /></IconButton>}
          {!original && <>
          {!archived && <IconButton label="Add reaction" onClick={() => setMenu(menu?.id === message.id && menu.mode === 'reactions' ? undefined : { id: message.id, mode: 'reactions' })}><SmilePlus size={16} /></IconButton>}
          {!parent && <IconButton label="Reply in thread" onClick={() => { setMenu(undefined); onThread?.(message) }}><MessageCircle size={16} /></IconButton>}
          <IconButton label="Message options" aria-expanded={menu?.id === message.id && menu.mode === 'options'} onClick={() => setMenu(menu?.id === message.id && menu.mode === 'options' ? undefined : { id: message.id, mode: 'options' })}><Ellipsis size={18} /></IconButton>
          {menu?.id === message.id && menu.mode === 'reactions' && <div className="emoji-menu message-menu" onKeyDown={event => { if (event.key === 'Escape') setMenu(undefined) }}>{emoji.map(symbol => <button type="button" key={symbol} onClick={() => perform('set_reaction', { message: message.id, symbol, enabled: !reactions.some(reaction => reaction.user_id === userId && reaction.emoji === symbol) })}>{symbol}</button>)}</div>}
          {menu?.id === message.id && menu.mode === 'options' && <div className="popover message-menu" onKeyDown={event => { if (event.key === 'Escape') setMenu(undefined) }}>
            {canQuote && <button type="button" onClick={() => chooseQuote(message, contentFiles.length > 0)}><QuoteIcon size={16} /> Quote in reply</button>}
            <button type="button" onClick={() => { void navigator.clipboard.writeText(message.body).catch(report); setMenu(undefined) }}><Copy size={16} /> Copy message</button>
            <button type="button" onClick={() => perform('set_message_star', { message: message.id, enabled: !timeline.stars.has(message.id) })}><Star size={16} />{timeline.stars.has(message.id) ? 'Unstar' : 'Star message'}</button>
            {!archived && <button type="button" onClick={() => perform('set_message_pin', { message: message.id, enabled: !timeline.pins.has(message.id) })}><Pin size={16} />{timeline.pins.has(message.id) ? 'Unpin' : 'Pin message'}</button>}
            {self && !archived && <button type="button" onClick={() => { setEdit({ id: message.id, body: message.body }); setMenu(undefined) }}><Pencil size={16} /> Edit message</button>}
            {(self || moderator) && <button type="button" className="danger-text" onClick={() => { setConfirmDelete(message.id); setMenu(undefined) }}><Trash2 size={16} /> Remove message</button>}
          </div>}
          </>}
        </div>}
      </article>
    </div>
  }
  const authors = parent ? [...new Set([parent.sender_id, ...timeline.messages.map(message => message.sender_id)])] : []
  return <div className={'timeline-layout ' + (parent ? 'thread-timeline' : '')}>
    <div className="timeline-scroll" ref={list} tabIndex={0} aria-label={parent ? 'Thread messages' : 'Conversation messages'} onScroll={() => {
      const node = list.current
      if (!node) return
      nearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 95
      if (nearBottom.current) { setJump(false); if (last && active && !last.pending && !last.failed) onRead?.(last) }
      if (node.scrollTop < 140) older()
    }}>
      <div className="timeline-inner">
        {parent && <div className="thread-original">{renderMessage(parent, undefined, true)}
          <div className="thread-participants">{authors.slice(0, 6).map(id => <Avatar key={id} profile={profiles[id]} size={23} online={online(id)} />)}<span>{authors.length} {authors.length === 1 ? 'participant' : 'participants'}</span></div></div>}
        {timeline.more && <button type="button" className="load-older" onClick={older} disabled={timeline.olderLoading}>{timeline.olderLoading ? 'Loading…' : 'Load older messages'}</button>}
        {timeline.loading ? <p className="timeline-loading" role="status">Loading messages…</p> :
          !timeline.messages.length && !parent ? <Empty icon={<MessageCircle size={25} />} title={'Start the conversation'} description={'Messages and files shared in ' + title + ' will appear here.'} /> :
          timeline.messages.map((message, index) => renderMessage(message, timeline.messages[index - 1]))}
        {departure && <div className="date-divider direct-system-message" role="status">
          <span>{departure.name} left the conversation · <time dateTime={departure.time}>{dayLabel(departure.time)}</time></span>
        </div>}
        <div ref={bottom} />
      </div>
    </div>
    {jump && <button type="button" className="jump-bottom secondary" onClick={() => jumpBottom()}><ArrowDown size={16} /> Jump to latest</button>}
    <div className="composer-area">
      <div className="typing-status" aria-live="polite">{typingNames.length === 1 ? typingNames[0] + ' is typing…' : typingNames.length > 1 ? typingNames.join(', ') + ' are typing…' : ''}</div>
      {archived ? <p className="archived-notice">{closed ? 'This conversation is read-only.' : 'This conversation is archived.'}</p> : parent?.deleted_at ? <p className="archived-notice">This thread is closed.</p> :
        <Composer room={room} profiles={roomProfiles} settings={settings} placeholder={parent ? 'Reply in thread' : 'Message ' + title}
          quote={draftQuote} quoteAuthor={draftQuote && profiles[draftQuote.sender_id]?.display_name}
          cancelQuote={id => setDraftQuote(current => current?.id === id ? undefined : current)} send={send} typing={typing} />}
    </div>
  </div>
}
