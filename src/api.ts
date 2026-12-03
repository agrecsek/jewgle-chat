import { createClient } from '@supabase/supabase-js'
import type { Attachment } from './types'

declare const __JEWGLE_SUPABASE_CONFIG__: { url: string; publishableKey: string } | null

const url = __JEWGLE_SUPABASE_CONFIG__?.url
const key = __JEWGLE_SUPABASE_CONFIG__?.publishableKey
export const backendReady = __JEWGLE_SUPABASE_CONFIG__ !== null
export const supabase = createClient(url || 'https://unconfigured.supabase.co', key || 'unconfigured', {
  auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
})
export const errorText = (error: unknown) => typeof error === 'object' && error && 'message' in error ? String(error.message) : 'Something went wrong. Try again.'
export async function rpc<T>(name: string, params?: Record<string, unknown>): Promise<T> {
  const result = await supabase.rpc(name, params)
  if (result.error) throw result.error
  return result.data as T
}

type Upload = { file: File; room?: string; caption?: string; pixelated?: boolean; avatar?: boolean }
export interface StorageProvider {
  upload(input: Upload, onProgress: (percent: number) => void, signal: AbortSignal): Promise<Attachment>
  download(path: string, avatar?: boolean, signal?: AbortSignal): Promise<Blob>
}

export const storage: StorageProvider = {
  async upload(input, onProgress, signal) {
    const { data, error } = await supabase.auth.getSession()
    if (!data.session || error) throw new Error('Sign in again to upload files.')
    const token = data.session.access_token
    if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError')
    const form = new FormData()
    form.append('file', input.file)
    if (input.room) form.append('room', input.room)
    if (input.caption) form.append('caption', input.caption)
    if (input.pixelated) form.append('pixelated', '1')
    if (input.avatar) form.append('avatar', '1')
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const abort = () => xhr.abort()
      xhr.open('POST', url + '/functions/v1/media')
      xhr.setRequestHeader('Authorization', 'Bearer ' + token)
      xhr.setRequestHeader('apikey', key || '')
      xhr.timeout = 120000
      xhr.upload.onprogress = event => event.lengthComputable && onProgress(Math.min(99, Math.round(100 * event.loaded / event.total)))
      xhr.onload = () => {
        let payload
        try { payload = JSON.parse(xhr.responseText) } catch { /* gateway error */ }
        if (xhr.status >= 200 && xhr.status < 300 && payload) {
          onProgress(100)
          resolve(payload as Attachment)
        } else reject(new Error(payload?.error ?? 'Upload failed. Try again.'))
      }
      xhr.onerror = xhr.ontimeout = () => reject(new Error('Connection interrupted. Try again.'))
      xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
      xhr.onloadend = () => signal.removeEventListener('abort', abort)
      signal.addEventListener('abort', abort, { once: true })
      xhr.send(form)
    })
  },
  async download(path, avatar, signal) {
    const options = { signal, cache: 'no-store' as RequestCache }
    const result = await supabase.storage.from(avatar ? 'jewgle-avatars' : 'jewgle-media').download(path, undefined, options)
    if (result.error) throw result.error
    return result.data
  },
}

export function saveBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500)
}
