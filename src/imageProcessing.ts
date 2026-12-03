export type ImageMode = 'auto' | 'photo' | 'pixel'
const format = /(\.(?:jpe?g|png|webp|gif|heic|heif|avif))$/i

async function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image could not be encoded.')), type, quality))
}

async function animatedImage(file: Blob, name = '') {
  if (/\.gif$/i.test(name) || file.type === 'image/gif') return true
  if (!/\.(png|webp)$/i.test(name) && !['image/png', 'image/webp'].includes(file.type)) return false
  const data = new DataView(await file.arrayBuffer())
  const webp = data.byteLength >= 12 && data.getUint32(8) === 0x57454250
  let offset = webp ? 12 : 8
  while (offset + 8 <= data.byteLength) {
    const type = data.getUint32(webp ? offset : offset + 4)
    if (type === 0x4143544c || type === 0x6163544c || type === 0x414e494d) return true
    const length = data.getUint32(webp ? offset + 4 : offset, webp)
    if (length > data.byteLength - offset - (webp ? 8 : 12)) return false
    offset += length + (webp ? 8 + length % 2 : 12)
  }
  return false
}

export async function optimizeImage(file: File, mode: ImageMode = 'auto', avatar = false): Promise<File> {
  if (!file.type.startsWith('image/') && !format.test(file.name)) return file
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
    if (avatar) throw new Error('Choose a JPG, PNG, or WebP profile photo.')
    return file
  }
  if (!avatar && await animatedImage(file, file.name)) return file
  const extension = file.name.split('.').pop()?.toLowerCase()
  const pixel = mode === 'pixel' && !avatar
  if (pixel && /\.(png|webp)$/i.test(file.name)) return file
  const source = await createImageBitmap(file)
  try {
    const max = avatar ? 224 : 1600
    const preserveGraphicDimensions = !avatar && mode === 'auto' && (extension === 'png' || extension === 'webp' || file.type === 'image/png')
    const ratio = preserveGraphicDimensions && file.size < 4 * 1024 * 1024 ? 1 : Math.min(1, max / Math.max(source.width, source.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(source.width * ratio))
    canvas.height = Math.max(1, Math.round(source.height * ratio))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image processing is unavailable.')
    context.imageSmoothingEnabled = !pixel
    context.imageSmoothingQuality = 'high'
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    const lossless = !avatar && (pixel || (mode === 'auto' && !/^(jpe?g|heic|heif)$/.test(extension ?? '')))
    let blob = await canvasBlob(canvas, lossless ? 'image/png' : 'image/webp', avatar ? 0.84 : 0.86)
    if (lossless && /\.(png|webp)$/i.test(file.name) && file.size <= blob.size && ratio === 1) return file
    if (!lossless && !avatar) {
      for (const quality of [0.78, 0.69, 0.60]) {
        if (blob.size <= 256000) break
        blob = await canvasBlob(canvas, 'image/webp', quality)
      }
    }
    const suffix = blob.type === 'image/webp' ? '.webp' : '.png'
    return new File([blob], file.name.replace(format, '').replace(/\.[^.]+$/, '') + suffix, { type: blob.type })
  } finally { source.close() }
}

// Derive grid previews from the single optimized private object already fetched.
export async function imageThumbnail(blob: Blob, pixelated: boolean): Promise<Blob> {
  if (blob.size < 125_000 || await animatedImage(blob)) return blob
  const bitmap = await createImageBitmap(blob)
  try {
    const ratio = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height))
    if (ratio === 1) return blob
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio))
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio))
    const context = canvas.getContext('2d')
    if (!context) return blob
    context.imageSmoothingEnabled = !pixelated
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await canvasBlob(canvas, pixelated ? 'image/png' : 'image/webp', .85)
  } finally { bitmap.close() }
}
