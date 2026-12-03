export function validContent(file: Uint8Array, type: string, name: string): boolean {
  const bytes = (...expected: number[]) => expected.every((byte, index) => file[index] === byte)
  const ascii = (start: number, value: string) => [...value].every((char, offset) => file[start + offset] === char.charCodeAt(0))
  const zip = () => bytes(80, 75, 3, 4) || bytes(80, 75, 5, 6)
  const ole = () => bytes(208, 207, 17, 224, 161, 177, 26, 225)
  switch (type) {
    case 'image/jpeg': return bytes(255, 216, 255)
    case 'image/png': return bytes(137, 80, 78, 71, 13, 10, 26, 10)
    case 'image/webp': return ascii(0, 'RIFF') && ascii(8, 'WEBP')
    case 'image/gif': return ascii(0, 'GIF89a') || ascii(0, 'GIF87a')
    case 'video/mp4':
    case 'video/quicktime':
    case 'audio/mp4': return ascii(4, 'ftyp') || (type === 'video/quicktime' && (ascii(4, 'moov') || ascii(4, 'mdat')))
    case 'video/webm': return bytes(26, 69, 223, 163)
    case 'audio/mpeg': return ascii(0, 'ID3') || (file[0] === 255 && (file[1] & 224) === 224)
    case 'audio/wav': return ascii(0, 'RIFF') && ascii(8, 'WAVE')
    case 'audio/ogg': return ascii(0, 'OggS')
    case 'audio/flac': return ascii(0, 'fLaC')
    case 'application/pdf': return ascii(0, '%PDF-')
    case 'application/octet-stream': {
      const extension = name.split('.').pop()?.toLowerCase()
      if (['zip', 'docx', 'xlsx', 'pptx'].includes(extension ?? '')) return zip()
      if (['doc', 'xls', 'ppt'].includes(extension ?? '')) return ole()
      if (file.includes(0)) return false
      try { new TextDecoder('utf-8', { fatal: true }).decode(file); return true } catch { return false }
    }
    default: return false
  }
}
