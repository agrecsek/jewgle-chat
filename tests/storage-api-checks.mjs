import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const png = await readFile(new URL('../public/icon-192.png', import.meta.url))
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAIDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAGCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AD3VTB3/2Q==', 'base64')
const gif = Buffer.from('R0lGODlhAgACAPAAAAAA/wAAACH5BAAAAAAALAAAAAACAAIAAAIChFEAOw==', 'base64')
const webp = Buffer.from('UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoCAAIAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA==', 'base64')

export async function checkStorageApi({ operator, admin, member, outsider, space, group, direct, reserve, cancel, publish, getUploadedAt, confirm, expire, getAvatarPath }) {
  const bucket = operator.storage.from('jewgle-media')
  const cases = [
    ['space.png', 'image/png', png, space, admin, member],
    ['group.jpg', 'image/jpeg', jpeg, group, member, admin],
    ['direct.gif', 'image/gif', gif, direct, member, admin],
    ['direct.txt', 'application/octet-stream', Buffer.from('Jewgle Chat test attachment'), direct, admin, member],
  ]
  for (const [name, type, bytes, room, sender, reader] of cases) {
    const reservation = await reserve(sender, room, name, bytes.length)
    assert.equal(reservation.media_type, type)
    const ownBucket = sender.client.storage.from('jewgle-media')
    assert.ok((await ownBucket.upload(reservation.object_path, bytes, { contentType: type })).error)
    const sent = await bucket.upload(reservation.object_path, bytes, { contentType: type, upsert: false })
    assert.equal(sent.error?.message, undefined, name + ' was rejected by the Storage API')
    assert.ok(await confirm(sender, reservation.id))
    assert.ok((await reader.client.storage.from('jewgle-media').download(reservation.object_path)).error, 'Pending media stays private to the uploader')
    await publish(sender, room, reservation.id)
    const download = await reader.client.storage.from('jewgle-media').download(reservation.object_path)
    assert.equal(download.error?.message, undefined)
    assert.deepEqual(Buffer.from(await download.data.arrayBuffer()), bytes)
    assert.ok((await outsider.client.storage.from('jewgle-media').download(reservation.object_path)).error)
  }

  const invalid = await reserve(member, direct, 'retry.png', png.length + 1)
  // Older Storage versions can reply 200 when the deferred check rolls back.
  // The committed row, not the HTTP response, is authoritative.
  await bucket.upload(invalid.object_path, png, { contentType: 'image/png' })
  assert.equal(await confirm(member, invalid.id), null)
  assert.equal(await getUploadedAt(invalid.id), null)
  assert.ok((await bucket.download(invalid.object_path)).error, 'A metadata mismatch must not commit an object row')
  await cancel(member, invalid.id)
  const retry = await reserve(member, direct, 'retry.png', png.length)
  assert.notEqual(retry.object_path, invalid.object_path)
  assert.equal((await bucket.upload(retry.object_path, png, { contentType: 'image/png' })).error?.message, undefined)
  assert.ok(await confirm(member, retry.id))

  const wrongMime = await reserve(admin, space, 'mismatch.png', png.length)
  await bucket.upload(wrongMime.object_path, png, { contentType: 'image/jpeg' })
  assert.equal(await confirm(admin, wrongMime.id), null)
  assert.equal(await getUploadedAt(wrongMime.id), null)
  await cancel(admin, wrongMime.id)

  const expired = await reserve(admin, space, 'expired.png', png.length)
  await expire(expired.id)
  await bucket.upload(expired.object_path, png, { contentType: 'image/png' })
  assert.equal(await confirm(admin, expired.id), null)
  assert.equal(await getUploadedAt(expired.id), null)
  const unreserved = space + '/' + crypto.randomUUID()
  await bucket.upload(unreserved, png, { contentType: 'image/png' })
  assert.ok((await bucket.download(unreserved)).error)

  const avatarPath = member.id + '.webp'
  const avatars = operator.storage.from('jewgle-avatars')
  for (let pass = 0; pass < 2; pass++) {
    assert.equal((await avatars.upload(avatarPath, webp, { upsert: true, contentType: 'image/webp' })).error?.message, undefined)
  }
  assert.equal(await getAvatarPath(member.id), avatarPath)
  assert.ok((await avatars.upload(avatarPath, png, { upsert: true, contentType: 'image/png' })).error)
  const priorAvatar = await avatars.download(avatarPath)
  assert.equal(priorAvatar.error?.message, undefined)
  assert.deepEqual(Buffer.from(await priorAvatar.data.arrayBuffer()), webp)
  assert.ok((await outsider.client.storage.from('jewgle-avatars').download(avatarPath)).error)
}
