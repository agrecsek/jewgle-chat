import { Camera, File as FileIcon, ImagePlus, LoaderCircle, Paperclip, Quote as QuoteIcon, RotateCcw, Send, SmilePlus, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChangeEvent, ClipboardEvent, DragEvent, FormEvent } from 'react'
import { errorText, rpc, storage } from './api'
import { optimizeImage } from './imageProcessing'
import type { ImageMode } from './imageProcessing'
import type { AppSettings, Attachment, Profile, Quote } from './types'
import { bytesLabel, emoji } from './types'
import { Avatar, IconButton } from './ui'

type DraftFile = {
  key: string; file: File; caption: string; mode: ImageMode; preview?: string; image: boolean; progress?: number
  phase: 'ready' | 'preparing' | 'uploading' | 'complete' | 'failed' | 'cancelled'; remote?: Attachment; error?: string
}
export type SendDraft = { id: string; body: string; files: Attachment[]; mentions: string[]; quote?: Quote }
type Props = { room: string; profiles: Profile[]; settings?: AppSettings; placeholder: string; quote?: Quote; quoteAuthor?: string; cancelQuote: (id: string) => void; send: (draft: SendDraft) => Promise<void>; typing: () => void }
const imagePattern = /\.(?:jpeg|jpg|png|gif|webp|heic|heif|avif)$/i
const fileLimit = 5

export function Composer({ room, profiles, settings, placeholder, quote, quoteAuthor, cancelQuote, send, typing }: Props) {
  const [body, setBody] = useState('')
  const [queue, setQueue] = useState<DraftFile[]>([])
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [showEmoji, setShowEmoji] = useState(false)
  const [status, setStatus] = useState('')
  const [mentionToken, setMentionToken] = useState<{ value: string; from: number; to: number }>()
  const [mentionIds, setMentionIds] = useState<Record<string, string>>({})
  const form = useRef<HTMLFormElement>(null)
  const restoreFocus = useRef(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const plainInput = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const controllers = useRef(new Map<string, AbortController>())
  const items = useRef<DraftFile[]>([])
  const live = useRef(true)
  const sendId = useRef<string | undefined>(undefined)
  const submitLock = useRef(false)
  const dragCount = useRef(0)
  const limit = settings?.attachments_per_message ?? fileLimit
  const update = (fn: (previous: DraftFile[]) => DraftFile[]) => {
    items.current = fn(items.current)
    if (live.current) setQueue(items.current)
  }
  const patch = (key: string, value: Partial<DraftFile>) => update(previous => previous.map(item => item.key === key ? { ...item, ...value } : item))
  useEffect(() => {
    live.current = true
    const activeUploads = controllers.current
    return () => {
      live.current = false
      for (const controller of activeUploads.values()) controller.abort()
      for (const item of items.current) {
        if (item.preview) URL.revokeObjectURL(item.preview)
        if (item.remote) void rpc('cancel_upload', { file_id: item.remote.id }).catch(() => {})
      }
    }
  }, [])
  function add(files: FileList | File[]) {
    if (submitLock.current) return
    const available = Math.max(0, limit - items.current.length)
    const selected = Array.from(files).slice(0, available)
    if (selected.length !== files.length) setStatus('You can attach up to ' + limit + ' files per message.')
    else setStatus('')
    const next = selected.map(file => {
      const image = imagePattern.test(file.name) || (file.type.startsWith('image/') && file.type !== 'image/svg+xml' && !/\.svg$/i.test(file.name))
      const canPreview = /^(image\/(jpeg|png|gif|webp))$/.test(file.type) || (!file.type && /\.(jpg|jpeg|png|gif|webp)$/i.test(file.name))
      return { key: crypto.randomUUID(), file, image, caption: '', mode: 'auto' as const, phase: 'ready' as const, preview: canPreview ? URL.createObjectURL(file) : undefined }
    })
    update(previous => [...previous, ...next])
  }
  function selected(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) add(event.target.files)
    event.target.value = ''
  }
  function remove(item: DraftFile) {
    controllers.current.get(item.key)?.abort()
    if (item.preview) URL.revokeObjectURL(item.preview)
    if (item.remote) void rpc('cancel_upload', { file_id: item.remote.id }).catch(() => {})
    update(previous => previous.filter(current => item.key !== current.key))
  }
  const onPaste = (event: ClipboardEvent) => {
    const clipped = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
    if (!clipped.length) return
    event.preventDefault()
    add(clipped.map(file => /\.[a-z0-9]+$/i.test(file.name) ? file : new File([file], 'Pasted image.' + (file.type.split('/')[1] || 'png'), { type: file.type })))
  }
  const drop = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragCount.current = 0
    setDragging(false)
    add(event.dataTransfer.files)
  }
  async function upload(item: DraftFile) {
    if (item.remote) return item.remote
    const controller = new AbortController()
    controllers.current.set(item.key, controller)
    patch(item.key, { phase: 'preparing', progress: 0, error: undefined })
    try {
      const file = item.image ? await optimizeImage(item.file, item.mode) : item.file
      if (controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError')
      const suffix = file.name.split('.').pop()?.toLowerCase() ?? ''
      const maximum = item.image ? settings?.image_bytes ?? 5242880 :
        ['mp4', 'mov', 'webm'].includes(suffix) ? settings?.video_bytes ?? 26214400 : settings?.file_bytes ?? 10485760
      if (file.size > maximum) throw new Error('File exceeds ' + bytesLabel(maximum) + '.')
      if (settings && !settings.allowed_extensions.includes(suffix)) throw new Error('This file type is disabled.')
      patch(item.key, { phase: 'uploading' })
      const remote = await storage.upload({ room, file, caption: item.caption, pixelated: item.mode === 'pixel' },
        percent => patch(item.key, { progress: percent }), controller.signal)
      if (!live.current || controller.signal.aborted || !items.current.some(current => current.key === item.key)) {
        void rpc('cancel_upload', { file_id: remote.id }).catch(() => {})
        return
      }
      patch(item.key, { remote, phase: 'complete', progress: 100 })
      return remote
    } catch (error) {
      patch(item.key, { phase: controller.signal.aborted ? 'cancelled' : 'failed', error: controller.signal.aborted ? 'Upload cancelled' : errorText(error) })
    } finally { controllers.current.delete(item.key) }
  }
  useLayoutEffect(() => {
    if (busy || !restoreFocus.current) return
    restoreFocus.current = false
    if (document.hasFocus() && !document.querySelector('dialog[open]')) composer.current?.focus({ preventScroll: true })
  }, [busy])
  async function submit(event?: FormEvent) {
    event?.preventDefault()
    if (submitLock.current || controllers.current.size || (!body.trim() && !items.current.length)) return
    const active = document.activeElement
    const mobile = matchMedia('(pointer: coarse), (max-width: 790px)').matches
    let mayRefocus = !mobile && (active === document.body || !!form.current?.contains(active))
    const cancelRefocus = (event: Event) => {
      if (event.target !== active && event.target !== composer.current) mayRefocus = false
    }
    document.addEventListener('focusin', cancelRefocus)
    document.addEventListener('pointerdown', cancelRefocus)
    submitLock.current = true
    setBusy(true)
    setStatus('')
    setShowEmoji(false)
    setMentionToken(undefined)
    sendId.current ??= crypto.randomUUID()
    try {
      const selected = [...items.current]
      const files = await Promise.all(selected.map(upload))
      if (!live.current) return
      if (files.some(file => !file)) {
        setStatus('Retry or remove the attachments marked below.')
        return
      }
      const mentions = Object.entries(mentionIds).filter(([name]) => body.includes('@' + name)).map(([, id]) => id)
      await send({ id: sendId.current, body: body.trim(), files: files.filter((file): file is Attachment => Boolean(file)), mentions, quote })
      if (!live.current) return
      if (quote) cancelQuote(quote.id)
      restoreFocus.current = mayRefocus
      for (const item of selected) if (item.preview) URL.revokeObjectURL(item.preview)
      update(() => [])
      setBody('')
      setMentionIds({})
      sendId.current = undefined
    } catch (error) {
      if (live.current) setStatus(errorText(error))
    } finally {
      document.removeEventListener('focusin', cancelRefocus)
      document.removeEventListener('pointerdown', cancelRefocus)
      submitLock.current = false
      if (live.current) setBusy(false)
    }
  }
  function write(value: string, end: number) {
    setBody(value)
    const match = /(?:^|\s)@([\p{L}\p{N} _.-]{0,24})$/u.exec(value.slice(0, end))
    setMentionToken(match ? { from: end - match[1].length - 1, to: end, value: match[1] } : undefined)
    typing()
  }
  const matching = mentionToken ? profiles.filter(profile => profile.display_name.toLowerCase().includes(mentionToken.value.toLowerCase())).slice(0, 5) : []
  function mention(profile: Profile) {
    if (!mentionToken) return
    const inserted = '@' + profile.display_name + ' '
    setBody(body.slice(0, mentionToken.from) + inserted + body.slice(mentionToken.to))
    setMentionIds(value => ({ ...value, [profile.display_name]: profile.id }))
    setMentionToken(undefined)
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(mentionToken.from + inserted.length, mentionToken.from + inserted.length) })
  }
  function insert(text: string) {
    const from = composer.current?.selectionStart ?? body.length
    const to = composer.current?.selectionEnd ?? body.length
    setBody(body.slice(0, from) + text + body.slice(to))
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(from + text.length, from + text.length) })
  }
  return <form ref={form} className={'composer ' + (dragging ? 'dragging' : '')} onSubmit={event => void submit(event)} onDrop={drop}
    onDragEnter={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); dragCount.current++; setDragging(true) } }}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
    onDragLeave={() => { dragCount.current = Math.max(0, dragCount.current - 1); if (!dragCount.current) setDragging(false) }}>
    {dragging && <div className="drop-cover"><ImagePlus size={22} /> Drop files to attach</div>}
    <input ref={plainInput} type="file" multiple hidden onChange={selected} />
    <input ref={imageInput} type="file" accept="image/*" multiple hidden onChange={selected} />
    <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={selected} />
    {!!queue.length && <div className="draft-files">{queue.map(item => <div className="draft-file" key={item.key}>
      {item.preview ? <img src={item.preview} alt="" className={item.mode === 'pixel' ? 'pixelated' : ''} /> : <span className="draft-icon"><FileIcon size={20} /></span>}
      <div className="draft-meta">
        <b title={item.file.name}>{item.file.name}</b>
        {item.image && item.phase === 'ready' && <div className="caption-fields"><input aria-label={'Caption for ' + item.file.name} placeholder="Add caption" maxLength={300} value={item.caption} onChange={event => patch(item.key, { caption: event.target.value })} />
          <select aria-label="Image processing" value={item.mode} onChange={event => patch(item.key, { mode: event.target.value as ImageMode })}><option value="auto">Auto</option><option value="photo">Photo</option><option value="pixel">Pixel art</option></select></div>}
        {(item.phase === 'preparing' || item.phase === 'uploading') && <div className="upload-progress"><progress max={100} value={item.progress ?? 0} /><span>{item.phase === 'preparing' ? 'Preparing' : (item.progress ?? 0) + '%'}</span></div>}
        {item.error && <small role="status">{item.error}</small>}
        {item.phase === 'complete' && <small>Uploaded</small>}
      </div>
      {(item.phase === 'failed' || item.phase === 'cancelled') && <IconButton label="Retry attachment" disabled={busy} onClick={() => void upload(item)}><RotateCcw size={15} /></IconButton>}
      <IconButton label={busy ? 'Cancel attachment' : 'Remove attachment'} disabled={busy && !controllers.current.has(item.key)} onClick={() => busy ? controllers.current.get(item.key)?.abort() : remove(item)}><X size={16} /></IconButton>
    </div>)}</div>}
    {quote && <div className="composer-quote" aria-label="Quoted message preview">
      <QuoteSummary quote={quote} author={quoteAuthor} />
      <IconButton label="Cancel quote" disabled={busy} onClick={() => cancelQuote(quote.id)}><X size={16} /></IconButton>
    </div>}
    <div className="composer-entry">
      {matching.length > 0 && <div className="mention-menu" aria-label="Mention suggestions">{matching.map(profile => <button type="button" key={profile.id} onClick={() => mention(profile)}><Avatar profile={profile} size={25} />{profile.display_name}</button>)}</div>}
      <textarea ref={composer} aria-label="Message" rows={2} maxLength={8000} value={body} placeholder={placeholder} readOnly={busy}
        onPaste={onPaste} onChange={event => write(event.target.value, event.target.selectionStart)} onKeyDown={event => {
          if (event.key === 'Escape') setMentionToken(undefined)
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (matching[0]) mention(matching[0]); else void submit()
          }
        }} />
    </div>
    <div className="composer-tools">
      <IconButton label="Attach files" disabled={busy} onClick={() => plainInput.current?.click()}><Paperclip size={19} /></IconButton>
      <IconButton label="Upload images" disabled={busy} onClick={() => imageInput.current?.click()}><ImagePlus size={19} /></IconButton>
      <IconButton className="camera-button" label="Use camera" disabled={busy} onClick={() => cameraInput.current?.click()}><Camera size={19} /></IconButton>
      <div className="emoji-wrapper"><IconButton label="Insert emoji" aria-expanded={showEmoji} disabled={busy} onClick={() => setShowEmoji(!showEmoji)}><SmilePlus size={19} /></IconButton>
        {showEmoji && <div className="emoji-menu" aria-label="Emoji">{emoji.map(symbol => <button type="button" key={symbol} onClick={() => { insert(symbol); setShowEmoji(false) }}>{symbol}</button>)}</div>}</div>
      <IconButton label="Bold" className="bold-button" disabled={busy} onClick={() => {
        const start = composer.current?.selectionStart ?? body.length
        const end = composer.current?.selectionEnd ?? start
        insert('**' + (body.slice(start, end) || 'bold') + '**')
      }}>B</IconButton>
      <span className="composer-spacer" />
      <button className="send-button" type="submit"
        onMouseDown={event => { if (document.activeElement === composer.current) event.preventDefault() }} disabled={busy || queue.some(item => item.phase === 'preparing' || item.phase === 'uploading') || (!body.trim() && !queue.length)} aria-label="Send message">
        {busy ? <LoaderCircle className="spin" size={17} /> : <Send size={16} />}<span>{busy ? 'Sending' : 'Send'}</span>
      </button>
    </div>
    {status && <p className="composer-status" role="alert">{status}</p>}
  </form>
}


export function QuoteSummary({ quote, author }: { quote: Quote; author?: string }) {
  return <><QuoteIcon size={16} aria-hidden="true" /><span className="quote-copy">
    <b>{author ?? 'Member'}</b>
    {quote.excerpt && <span className="quote-excerpt">{quote.excerpt}</span>}
    {quote.has_attachment && <small><Paperclip size={12} aria-hidden="true" /> Attachment</small>}
  </span></>
}
