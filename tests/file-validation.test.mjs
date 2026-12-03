import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validContent } from '../supabase/functions/media/file-validation.ts'

const bytes = (...numbers) => Uint8Array.from(numbers)
const ascii = value => Uint8Array.from(Buffer.from(value))
test('trusted upload validation rejects renamed files and binary executable content', () => {
  assert.equal(validContent(ascii('<script>alert(1)</script>'), 'image/png', 'fake.png'), false)
  assert.equal(validContent(ascii('<svg></svg>'), 'image/webp', 'fake.webp'), false)
  assert.equal(validContent(bytes(77, 90, 0, 27), 'application/octet-stream', 'program.txt'), false)
  assert.equal(validContent(ascii('%PDF-1.7'), 'application/pdf', 'preview.pdf'), true)
  assert.equal(validContent(ascii('alert(1)'), 'application/octet-stream', 'example.js'), true)
  assert.equal(validContent(bytes(80, 75, 3, 4), 'application/octet-stream', 'paper.docx'), true)
  assert.equal(validContent(ascii('GIF89a'), 'image/gif', 'animation.gif'), true)
  assert.equal(validContent(ascii('RIFFxxxxWEBP'), 'image/webp', 'transparent.webp'), true)
})
