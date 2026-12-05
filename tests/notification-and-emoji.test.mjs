import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { emojiChoices, insertEmoji } from '../src/emoji.ts'
import { claimNotificationSound } from '../src/notificationSound.ts'

test('a sound claim suppresses repeats and rapid bursts across shared state', () => {
  let state = { lastPlayed: 0, recent: [] }
  const trigger = (id, stamp) => {
    const next = claimNotificationSound(state, id, stamp)
    state = next.state
    return next.play
  }
  assert.equal(trigger('A', 1000), true)
  assert.equal(trigger('A', 4000), false)
  assert.equal(trigger('B', 4000), true)
  assert.equal(trigger('C', 4100), false)
  assert.equal(trigger('C', 6000), false)
  assert.equal(trigger('A', 601001), true)
  for (let i = 0; i < 200; i++) trigger(String(i), 602000 + i)
  assert.equal(state.recent.length, 128)
})

test('50 unique named emoji insert or replace at the UTF-16 cursor without disturbing the draft', () => {
  assert.equal(new Set(emojiChoices.map(([symbol]) => symbol)).size, 50)
  assert.equal(new Set(emojiChoices.map(([, name]) => name)).size, 50)
  for (const [symbol] of emojiChoices) {
    assert.deepEqual(insertEmoji('Hello world', 5, 5, symbol), { text: 'Hello' + symbol + ' world', cursor: 5 + symbol.length })
    assert.deepEqual(insertEmoji('Hold x please', 5, 6, symbol), { text: 'Hold ' + symbol + ' please', cursor: 5 + symbol.length })
  }
  const full = 'x'.repeat(8000)
  assert.deepEqual(insertEmoji(full, 2, 2, '❤️'), { text: full, cursor: 2 })
})

test('unread favicon preserves resolution and the bundled chime is a short PCM WAV', async () => {
  const asset = path => readFile(new URL('../public/' + path, import.meta.url))
  const [logo, unread, wav] = await Promise.all([asset('jewgle.png'), asset('jewgle-unread.png'), asset('message-chime.wav')])
  assert.equal(logo.readUInt32BE(16), unread.readUInt32BE(16))
  assert.equal(logo.readUInt32BE(20), unread.readUInt32BE(20))
  assert.notDeepEqual(logo, unread)
  assert.equal(wav.toString('ascii',0,4),'RIFF')
  assert.equal(wav.toString('ascii',8,12),'WAVE')
  assert.equal(wav.readUInt16LE(20),1)
  assert.ok(wav.readUInt32LE(40) / wav.readUInt32LE(28) < .25)
})
