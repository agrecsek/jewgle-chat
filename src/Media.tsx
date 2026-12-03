import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { AudioLines, ChevronLeft, ChevronRight, Download, File, FileText, Film, Image, Link2, Search, ZoomIn, ZoomOut } from 'lucide-react'
import { errorText, rpc, saveBlob, storage } from './api'
import type { Attachment, Message } from './types'
import { bytesLabel, dayLabel } from './types'
import { Empty, IconButton, Modal, useAsset } from './ui'

const PdfPreview = lazy(() => import('./PdfPreview'))

export type ViewerRequest = { items: Attachment[]; id: string }
const fileIcons = { audio: AudioLines, video: Film, image: Image, document: FileText, file: File }
const extension = (file: Attachment) => file.filename.split('.').pop()?.toUpperCase() || 'FILE'
const inline = (file: Attachment) => file.category === 'image' || file.category === 'audio' || file.category === 'video' || file.media_type === 'application/pdf'

function useVisible() {
  const element = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const node = element.current
    if (!node || !('IntersectionObserver' in window)) { setVisible(true); return }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '300px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { element, visible }
}

export function AttachmentTile({ file, open, report, album = false }: { file: Attachment; open: () => void; report: (error: unknown) => void; album?: boolean }) {
  const { element, visible } = useVisible()
  const preview = useAsset(file.category === 'image' && visible ? file.object_path : null, false, null, { pixelated: file.pixelated })
  const FileIcon = fileIcons[file.category]
  const download = async () => saveBlob(await storage.download(file.object_path), file.filename)
  if (file.category === 'image') return <div ref={element} className={'image-tile ' + (album ? 'album-tile' : '')}>
    <button type="button" className="image-preview" onClick={open} aria-label={'Preview ' + file.filename}>
      {preview?.url ? <img src={preview.url} alt={file.caption || file.filename} loading="lazy" className={file.pixelated ? 'pixelated' : ''} /> :
        <span className="image-skeleton"><Image size={24} />{preview?.failed ? 'Preview unavailable' : ''}</span>}
    </button>
    <IconButton className="image-download" label={'Download ' + file.filename} onClick={() => void download().catch(report)}><Download size={16} /></IconButton>
    {file.caption && <p className="image-caption">{file.caption}</p>}
  </div>
  return <div ref={element} className="file-tile">
    <span className="file-icon"><FileIcon size={21} /></span>
    <div className="file-meta"><b title={file.filename}>{file.filename}</b><small>{extension(file)} · {bytesLabel(file.bytes)} · {dayLabel(file.created_at)}</small></div>
    {inline(file) && <IconButton label={'Preview ' + file.filename} onClick={open}><Search size={16} /></IconButton>}
    <IconButton label={'Download ' + file.filename} onClick={() => void download().catch(report)}><Download size={16} /></IconButton>
  </div>
}

export function MediaViewer({ request, close, report }: { request: ViewerRequest; close: () => void; report: (error: unknown) => void }) {
  const [index, setIndex] = useState(Math.max(0, request.items.findIndex(item => item.id === request.id)))
  const [zoom, setZoom] = useState(1)
  const [playbackError, setPlaybackError] = useState(false)
  const file = request.items[index]
  const image = file.category === 'image'
  const url = useAsset(file.object_path)
  const step = (delta: number) => { setIndex(n => Math.min(request.items.length - 1, Math.max(0, n + delta))); setZoom(1); setPlaybackError(false) }
  const download = async () => saveBlob(await storage.download(file.object_path), file.filename)
  return <Modal title={file.filename} close={close} className="viewer-dialog">
    <div className="viewer-content" onKeyDown={event => {
      if (event.target instanceof HTMLMediaElement) return
      if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1) }
      if (event.key === 'ArrowRight') { event.preventDefault(); step(1) }
    }}>
      <div className="viewer-stage">
        {!url?.url && <span>{url?.failed ? 'Preview unavailable' : 'Loading preview…'}</span>}
        {url?.url && image && <img src={url.url} alt={file.caption || file.filename} className={file.pixelated ? 'pixelated' : ''} style={{ scale: zoom }} />}
        {url?.url && file.category === 'video' && !playbackError && <video key={file.id} src={url.url} controls preload="metadata" onError={() => setPlaybackError(true)} />}
        {url?.url && file.category === 'audio' && !playbackError && <audio key={file.id} src={url.url} controls preload="metadata" onError={() => setPlaybackError(true)} />}
        {url?.url && file.media_type === 'application/pdf' && <Suspense fallback={<p role="status">Loading PDF preview…</p>}><PdfPreview key={file.id} url={url.url} /></Suspense>}
        {playbackError && <span>This format can be downloaded for playback.</span>}
      </div>
      {file.caption && <p className="viewer-caption">{file.caption}</p>}
      <div className="viewer-tools">
        {request.items.length > 1 && <>
          <IconButton label="Previous image" disabled={index === 0} onClick={() => step(-1)}><ChevronLeft size={19} /></IconButton>
          <span>{index + 1} / {request.items.length}</span>
          <IconButton label="Next image" disabled={index + 1 === request.items.length} onClick={() => step(1)}><ChevronRight size={19} /></IconButton>
        </>}
        {image && <>
          <IconButton label="Zoom out" disabled={zoom <= .5} onClick={() => setZoom(n => n - .25)}><ZoomOut size={19} /></IconButton>
          <span>{Math.round(zoom * 100)}%</span>
          <IconButton label="Zoom in" disabled={zoom >= 4} onClick={() => setZoom(n => n + .25)}><ZoomIn size={19} /></IconButton>
        </>}
        <IconButton label="Download original" onClick={() => void download().catch(report)}><Download size={19} /></IconButton>
      </div>
    </div>
  </Modal>
}

export const webLinks = (body: string) => [...body.matchAll(/https?:\/\/[^\s<>"']+/gi)].map(match => match[0].replace(/[),.!?;\]]+$/, ''))
const tabs = [['all', 'All files'], ['image', 'Images'], ['video', 'Videos'], ['document', 'Documents'], ['audio', 'Audio'], ['links', 'Links']]
type MediaResult = { key: string; files: Attachment[]; messages: Message[]; more: boolean }
export function FilePanel({ room, close, open, report }: { room: string; close: () => void; open: (request: ViewerRequest) => void; report: (error: unknown) => void }) {
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [oldest, setOldest] = useState(false)
  const [result, setResult] = useState<MediaResult>()
  const [failure, setFailure] = useState('')
  const [loading, setLoading] = useState(false)
  const key = [room, tab, query, oldest].join('/')
  const files = result?.key === key ? result.files : []
  const messages = result?.key === key ? result.messages : []
  async function get(nextKey: string, append = false) {
    const cursor = append ? (tab === 'links' ? messages : files).at(-1) : undefined
    const params = { room, before_time: cursor?.created_at ?? null, before_id: cursor?.id ?? null }
    if (tab === 'links') {
      const linked = await rpc<Message[]>('search_messages', { ...params, mode: 'links', query })
      return { key: nextKey, files: [], messages: append ? [...messages, ...linked] : linked, more: linked.length === 40 }
    }
    const assets = await rpc<Attachment[]>('media_page', { ...params, category_value: tab, query, ascending: oldest })
    return { key: nextKey, files: append ? [...files, ...assets] : assets, messages: [], more: assets.length === 40 }
  }
  useEffect(() => {
    let current = true
    const timer = window.setTimeout(() => {
      setFailure('')
      void get(key).then(value => { if (current) setResult(value) }).catch(error => { if (current) setFailure(errorText(error)) })
    }, 200)
    return () => { current = false; window.clearTimeout(timer) }
    // The key contains every server-side filter.
  }, [key])
  const next = async () => {
    setLoading(true)
    try {
      const value = await get(key, true)
      setResult(previous => previous?.key === key ? value : previous)
    } catch (error) { report(error) }
    finally { setLoading(false) }
  }
  const shownLinks = [...new Set(messages.flatMap(message => webLinks(message.body)))].filter(link => link.toLowerCase().includes(query.toLowerCase()))
  return <Modal title="Files & media" close={close} className="files-dialog">
    <div className="file-tabs" role="group" aria-label="File type">{tabs.map(([id, label]) => <button type="button" className={tab === id ? 'selected' : ''} aria-pressed={tab === id} key={id} onClick={() => setTab(id)}>{label}</button>)}</div>
    <div className="file-filter"><label><Search size={17} /><input type="search" aria-label={tab === 'links' ? 'Search links' : 'Search shared files'} placeholder={tab === 'links' ? 'Search links' : 'Search filenames or captions'} value={query} onChange={event => setQuery(event.target.value)} /></label>
      {tab !== 'links' && <select aria-label="Sort files" value={oldest ? 'old' : 'new'} onChange={event => setOldest(event.target.value === 'old')}><option value="new">Newest first</option><option value="old">Oldest first</option></select>}
    </div>
    <div className={'file-results ' + (tab === 'image' ? 'gallery-grid' : '')}>
      {failure ? <p role="alert">{failure}</p> : result?.key !== key ? <p role="status">Loading shared files…</p> : <>
        {!files.length && !shownLinks.length && <Empty icon={<Image size={24} />} title="No shared files found" />}
        {tab === 'links' && shownLinks.map(link => <a className="link-item" key={link} href={link} target="_blank" rel="noreferrer"><Link2 size={17} />{link}</a>)}
        {files.map(file => <AttachmentTile key={file.id} file={file} report={report} album={tab === 'image'} open={() => open({ id: file.id, items: file.category === 'image' ? files.filter(item => item.category === 'image') : [file] })} />)}
      </>}
      {result?.key === key && result.more && <button className="secondary" disabled={loading} onClick={() => void next()}>Load more</button>}
    </div>
  </Modal>
}
