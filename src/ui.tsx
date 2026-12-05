import { useEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { X } from 'lucide-react'
import { storage } from './api'
import { imageThumbnail } from './imageProcessing'
import type { Profile } from './types'

export function IconButton({ label, className = '', children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" className={'icon-button ' + className} title={label} aria-label={label} {...props}>{children}</button>
}
export function Modal({ title, children, close, className = '' }: { title: string; children: ReactNode; close: () => void; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={ref} className={'dialog ' + className} aria-label={title} onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="dialog-inner"><header><h2>{title}</h2><IconButton label="Close" onClick={close}><X size={19} /></IconButton></header>{children}</div>
  </dialog>
}

export function useAsset(path: string | null, avatar = false, revision?: string | null, thumbnail?: { pixelated: boolean }) {
  const [asset, setAsset] = useState<{ key: string; url?: string; failed?: true }>()
  const previewMode = thumbnail ? (thumbnail.pixelated ? 'pixel' : 'thumbnail') : ''
  const assetKey = path ? path + ':' + (revision ?? '') + ':' + previewMode : ''
  useEffect(() => {
    if (!path) return
    let objectUrl = ''
    const controller = new AbortController()
    storage.download(path, avatar, controller.signal).then(async blob => {
      if (controller.signal.aborted) return
      const preview = previewMode ? await imageThumbnail(blob, previewMode === 'pixel').catch(() => blob) : blob
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(preview)
      setAsset({ key: assetKey, url: objectUrl })
    }).catch(() => { if (!controller.signal.aborted) setAsset({ key: assetKey, failed: true }) })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [path, avatar, assetKey, previewMode])
  return asset?.key === assetKey ? asset : undefined
}
const avatarColors = ['plum', 'blue', 'mint', 'ochre', 'rose', 'sky']
export function Avatar({ profile, size = 34, online, onClick }: { profile?: Profile; size?: number; online?: boolean; onClick?: () => void }) {
  const asset = useAsset(profile?.avatar_path ?? null, true, profile?.avatar_revision)
  const [failedUrl, setFailedUrl] = useState('')
  const src = asset?.url || profile?.avatar_url
  const name = profile?.display_name ?? 'Member'
  const initials = name.trim().split(/\s+/).slice(0, 2).map(text => [...text][0]).join('').toUpperCase()
  const color = avatarColors[[...name].reduce((value, char) => value + char.charCodeAt(0), 0) % avatarColors.length]
  const presence = profile?.availability === 'offline' || !online ? 'offline' : profile?.availability || 'online'
  const content = <>{src && src !== failedUrl ? <img src={src} alt="" loading="lazy" onError={() => setFailedUrl(src)} /> : initials}{online !== undefined && <i className={'presence ' + presence} aria-label={presence} />}</>
  const props = { className: 'avatar ' + color, style: { width: size, height: size, fontSize: size * .36 } }
  return onClick ? <button type="button" {...props} aria-label={'View ' + name + ' profile'} onClick={onClick}>{content}</button> : <span {...props} title={name}>{content}</span>
}
export function Empty({ icon, title, description }: { icon: ReactNode; title: string; description?: string }) {
  return <div className="empty"><span className="empty-icon">{icon}</span><h3>{title}</h3>{description && <p>{description}</p>}</div>
}

export function PopupMenu({ label, className = '', children, trigger, panelClassName = '', panelLabel, preferAbove, disabled }: {
  label: string
  className?: string
  children: ReactNode
  trigger: ReactNode
  panelClassName?: string
  panelLabel?: string
  preferAbove?: boolean
  disabled?: boolean
}) {
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  function toggle() {
    const popup = menu.current
    const anchor = button.current
    if (!popup || !anchor) return
    if (popup.matches(':popover-open')) { popup.hidePopover(); return }
    popup.showPopover()
    const rect = anchor.getBoundingClientRect()
    const { width, height } = popup.getBoundingClientRect()
    popup.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) + 'px'
    const fitsAbove = rect.top - height >= 12
    const fitsBelow = rect.bottom + height + 12 <= window.innerHeight
    const top = (preferAbove && fitsAbove) || !fitsBelow ? rect.top - height - 4 : rect.bottom + 4
    popup.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + 'px'
  }
  return <>
    <button className={className} ref={button} type="button" disabled={disabled} aria-label={label} title={label} aria-expanded={open}
      onClick={toggle}>{trigger}</button>
    <div className={'top-popup popover ' + panelClassName} role={panelLabel ? 'group' : undefined} aria-label={panelLabel} ref={menu} popover="auto" onToggle={event => setOpen(event.currentTarget.matches(':popover-open'))}
      onClick={event => {
        if (!(event.target instanceof Element) || !event.target.closest('button')) return
        event.currentTarget.hidePopover()
        button.current?.focus()
      }}>{children}</div>
  </>
}
