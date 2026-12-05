import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { emojiChoices } from '../src/emoji.ts'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const migrations = new URL('../supabase/migrations/', import.meta.url)
const accounts = Object.fromEntries(['admin','alice','bob','charlie','outsider','expired','unverified','banned'].map((name, index) => [name, 'd1b3dce0-81bd-42f1-9998-10b5aca3500' + index]))
const messages = Object.fromEntries(['general','direct','reply','withFile','edit','delete'].map((name, index) => [name, '41b3dce0-81bd-42f1-9998-10b5aca3500' + index]))

async function setupDatabase(t, upgrade = true) {
  const db = await PGlite.create({ extensions: { pgcrypto } })
  t.after(async () => { await db.close() })
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema storage;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,email text);
    create table auth.identities(user_id uuid not null references auth.users, provider text not null, provider_id text not null, identity_data jsonb not null, primary key(provider,provider_id));
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated;
    create table storage.buckets(id text primary key,name text,public bool,file_size_limit integer);
    create table storage.objects(bucket_id text references storage.buckets(id),name text,metadata jsonb, primary key(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated,anon,service_role;
    grant select,insert,update,delete on storage.objects to authenticated,anon,service_role;
    create publication supabase_realtime;
  `)
  for (const file of (await readdir(migrations)).sort()) {
    if (!file.endsWith('_notification_preferences_and_emoji.sql') && !file.endsWith('_direct_leaving_and_invitation_inbox.sql') && !file.endsWith('_space_roles_quoted_replies.sql') && !file.endsWith('_space_email_invitations.sql') && (upgrade || !file.endsWith('_member_spaces.sql'))) await db.exec(await readFile(new URL(file, migrations), 'utf8'))
  }
  return db
}

test('PostgreSQL migrations, role boundaries and messaging', async t => {
  const db = await setupDatabase(t)
  for (const [name, id] of Object.entries(accounts)) {
    await db.query('insert into auth.users(id,email_confirmed_at) values($1, now())', [id])
    await db.query('insert into auth.identities values($1,\'google\',$2,$3)', [id, 'google-' + name, JSON.stringify({
      name: name[0].toUpperCase() + name.slice(1),
      picture: 'https://lh3.googleusercontent.com/test',
      email_verified: name !== 'unverified',
    })])
  }
  const as = async (name, fn) => {
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [name ? accounts[name] : ''])
    await db.exec('set role ' + (name ? 'authenticated' : 'anon'))
    try { return await fn() } finally { await db.exec('reset role') }
  }
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows
  const value = async (sql, params = []) => Object.values((await rows(sql, params))[0])[0]
  const issue = (limit = 10) => as('admin', async () => (await rows("select * from create_invite($1,now()+interval '1 day')", [limit]))[0])
  const redeem = (name, code) => as(name, () => value('select redeem_invite($1)', [code]))
  let general, projects, direct, restricted, attachment

  await t.test('bootstrap is server-only and a fresh workspace starts without spaces', async () => {
    await assert.rejects(as('alice', () => rows('select private.bootstrap_admin($1)', [accounts.alice])), /permission denied/)
    await rows('select private.bootstrap_admin($1)', [accounts.admin])
    await assert.rejects(rows('select private.bootstrap_admin($1)', [accounts.bob]), /already exists/)
    assert.equal(await as('admin', () => value('select membership()')), 'admin')
    assert.deepEqual(await as('admin', () => rows('select id,name from spaces')), [])
    general = await as('admin', () => value("select create_space('Photo club','#','Photo discussion',true)"))
    projects = await as('admin', () => value("select create_space('Planning','✦','Share plans',true)"))
  })

  await t.test('verified Google accounts redeem a usage-limited invite and import profiles', async () => {
    const { code, invite_id } = await issue(2)
    assert.match(code, /^[a-f\d]{32}$/)
    assert.equal(await redeem('unverified', code), 'identity')
    assert.equal(await redeem('alice', code), 'member')
    assert.equal(await redeem('alice', code), 'member')
    assert.equal(await redeem('bob', code), 'member')
    assert.equal(await redeem('charlie', code), 'invalid')
    assert.equal(await as('admin', () => value('select uses from invitations where id=$1', [invite_id])), 2)
    assert.equal(await as('alice', () => value('select membership()')), 'member')
    const profile = (await as('alice', () => rows('select display_name,avatar_url from profiles where id=$1', [accounts.alice])))[0]
    assert.deepEqual(profile, { display_name: 'Alice', avatar_url: 'https://lh3.googleusercontent.com/test' })
    assert.equal(await as('alice', () => value('select count(*)::int from space_members where user_id=$1', [accounts.alice])), 2)
    await assert.rejects(as('admin', () => rows('select token_hash from invitations')), /permission denied/)
  })

  await t.test('revoked, expired, and paused invitations are rejected', async () => {
    const revoked = await issue()
    await as('admin', () => rows('select revoke_invite($1)', [revoked.invite_id]))
    assert.equal(await redeem('expired', revoked.code), 'invalid')
    const expired = await issue()
    await db.query("update invitations set expires_at=now()-interval '1 second' where id=$1", [expired.invite_id])
    assert.equal(await redeem('expired', expired.code), 'invalid')
    const available = await issue()
    await db.exec('update app_settings set registrations_open=false')
    assert.equal(await redeem('expired', available.code), 'closed')
    await db.exec('update app_settings set registrations_open=true')
    assert.equal(await redeem('charlie', available.code), 'member')
  })

  await t.test('anonymous and unenrolled accounts have no directory, messages, invitations, or storage', async () => {
    await assert.rejects(as('', () => rows('select * from messages')), /permission denied/)
    await assert.rejects(as('', () => rows('select * from profiles')), /permission denied/)
    assert.deepEqual(await as('outsider', () => rows('select * from messages')), [])
    assert.deepEqual(await as('outsider', () => rows('select * from profiles')), [])
    assert.deepEqual(await as('outsider', () => rows('select id from invitations')), [])
    assert.deepEqual(await as('outsider', () => rows('select * from storage.objects')), [])
    assert.equal(await as('outsider', () => value('select membership()')), 'invite')
  })

  await t.test('members cannot manage invitations, grant privileges, or change another profile', async () => {
    await assert.rejects(as('alice', () => rows("select create_invite(10,now()+interval '1 day')")), /Administrator required/)
    await assert.rejects(as('alice', () => rows("select admin_member($1,'promote')", [accounts.alice])), /Administrator required/)
    await assert.rejects(as('alice', () => rows("update profiles set display_name='Imposter' where id=$1", [accounts.bob])), /permission denied/)
    await assert.rejects(as('alice', () => rows("select private.enroll($1,'admin')", [accounts.outsider])), /permission denied/)
    await as('alice', () => rows("select update_profile('Alice A.','Making art','away')"))
    assert.equal(await as('bob', () => value('select display_name from profiles where id=$1', [accounts.alice])), 'Alice A.')
  })

  await t.test('space owners manage their spaces without workspace administrator privileges', async () => {
    await assert.rejects(as('', () => rows("select create_space('Anonymous','#','',false)")), /permission denied/)
    await assert.rejects(as('outsider', () => rows("select create_space('Unauthorized','#','',false)")), /Membership required/)
    await assert.rejects(as('alice', () => rows("select create_space('Invalid','#','',false,array[$1::uuid])", [accounts.outsider])), /Choose active workspace members/)
    assert.deepEqual(await as('outsider', () => rows('select * from space_member_candidates()')), [])
    const candidates = await as('alice', () => rows('select id from space_member_candidates()'))
    assert.deepEqual(candidates.map(person => person.id).sort(), [accounts.admin, accounts.alice, accounts.bob, accounts.charlie].sort())

    const room = await as('alice', () => value("select create_space('Hiking','^','Trail planning',true,array[$1::uuid])", [accounts.bob]))
    const [space] = await as('bob', () => rows('select * from spaces where id=$1', [room]))
    assert.equal(space.name, 'Hiking')
    assert.equal(space.icon, '^')
    assert.equal(space.description, 'Trail planning')
    assert.deepEqual(await as('charlie', () => rows('select * from spaces where id=$1', [room])), [])
    assert.equal(await as('alice', () => value('select created_by from conversations where id=$1', [room])), accounts.alice)
    assert.equal(await as('alice', () => value('select membership()')), 'member')

    for (const operation of ['update', 'archive', 'delete']) {
      await assert.rejects(as('bob', () => rows("select manage_space($1,'Hijacked','#','',false,$2)", [room, operation])), /Space manager required/)
    }
    await assert.rejects(as('bob', () => rows('select change_space_member($1,$2,true)', [room, accounts.charlie])), /Space manager required/)
    await assert.rejects(as('alice', () => rows('select change_space_member($1,$2,false)', [room, accounts.alice])), /owner cannot be removed/)
    await assert.rejects(as('alice', () => rows('select change_space_member($1,$2,true)', [room, accounts.outsider])), /Active member required/)
    await assert.rejects(as('alice', () => rows("update conversations set created_by=$1 where id=$2", [accounts.bob, room])), /permission denied/)
    await assert.rejects(as('alice', () => rows("select create_invite(2,now()+interval '1 day')")), /Administrator required/)

    const [post] = await as('alice', () => rows("select * from send_message(gen_random_uuid(),$1,'Original history')", [room]))
    await as('alice', () => rows('select change_space_member($1,$2,true)', [room, accounts.charlie]))
    await as('alice', () => rows('select change_space_member($1,$2,false)', [room, accounts.bob]))
    assert.equal(await as('charlie', () => value('select body from messages where id=$1', [post.id])), 'Original history')
    assert.deepEqual(await as('bob', () => rows('select * from messages where id=$1', [post.id])), [])

    const { code } = await issue()
    assert.equal(await redeem('banned', code), 'member')
    assert.equal(await as('banned', () => value('select count(*)::int from space_members where conversation_id=$1 and user_id=$2', [room, accounts.banned])), 1)

    await as('admin', () => rows("select manage_space($1,'Trail club','^','Routes',false,'update')", [room]))
    assert.equal(await as('alice', () => value('select name from spaces where id=$1', [room])), 'Trail club')
    assert.deepEqual(await as('admin', () => rows('select * from messages where id=$1', [post.id])), [])
    await as('alice', () => rows("select manage_space($1,null,null,null,false,'archive')", [room]))
    await assert.rejects(as('alice', () => rows("select send_message(gen_random_uuid(),$1,'Archived')", [room])), /unavailable/)
    await as('alice', () => rows("select manage_space($1,null,null,null,false,'restore')", [room]))
    assert.equal(await as('alice', () => value('select archived_at from conversations where id=$1', [room])), null)
    await as('alice', () => rows("select manage_space($1,null,null,null,false,'delete')", [room]))
    assert.deepEqual(await as('alice', () => rows('select * from spaces where id=$1', [room])), [])
    assert.deepEqual(await as('charlie', () => rows('select * from messages where id=$1', [post.id])), [])
    assert.equal(await value('select body from messages where id=$1', [post.id]), 'Original history')

    await as('admin', () => rows("select admin_member($1,'ban')", [accounts.banned]))
    await assert.rejects(as('banned', () => rows("select create_space('Disabled','#','',false)")), /Membership required/)
  })

  await t.test('private direct and restricted-space messages are invisible to nonparticipants and search', async () => {
    direct = await as('alice', () => value('select start_conversation(array[$1::uuid],null)', [accounts.bob]))
    assert.equal(await as('bob', () => value('select start_conversation(array[$1::uuid],null)', [accounts.alice])), direct)
    restricted = await as('admin', () => value("select manage_space(null,'Restricted','#','',false,'create')"))
    await as('admin', () => rows('select change_space_member($1,$2,true)', [restricted, accounts.alice]))
    await as('alice', () => rows("select send_message($1,$2,'private dragon parchment')", [messages.direct, direct]))
    await as('admin', () => rows("select send_message(gen_random_uuid(),$1,'private dragon vault')", [restricted]))
    assert.equal(await as('alice', () => value("select count(*)::int from search_messages('dragon')")), 2)
    assert.equal(await as('bob', () => value("select count(*)::int from search_messages('dragon')")), 1)
    assert.equal(await as('admin', () => value("select count(*)::int from search_messages('dragon')")), 1)
    assert.deepEqual(await as('charlie', () => rows("select * from search_messages('dragon')")), [])
    assert.deepEqual(await as('admin', () => rows('select id from messages where conversation_id=$1', [direct])), [])
    assert.deepEqual(await as('bob', () => rows('select id from messages where conversation_id=$1', [restricted])), [])
    await assert.rejects(as('admin', () => rows('select export_space($1)', [direct])), /administrator membership required/)
  })

  await t.test('sending is durable and idempotent and forbids sender forgery or cross-conversation replies', async () => {
    const send = () => as('alice', () => rows("select (send_message($1,$2,'Good morning',null,'{}',array[$3::uuid])).*", [messages.general, general, accounts.bob]))
    await send()
    await send()
    assert.equal(await as('bob', () => value('select count(*)::int from message_page($1)', [general])), 1)
    assert.equal(await as('bob', () => value('select sender_id from messages where id=$1', [messages.general])), accounts.alice)
    assert.equal(await as('bob', () => value("select count(*)::int from search_messages('',null,'mentions')")), 1)
    await assert.rejects(as('bob', () => rows("select send_message($1,$2,'Cross-room', $3)", [messages.reply, projects, messages.general])), /Thread unavailable/)
    await as('bob', () => rows("select send_message($1,$2,'A thread reply',$3)", [messages.reply, general, messages.general]))
    assert.equal(await as('alice', () => value('select count(*)::int from message_page($1,$2)', [general, messages.general])), 1)
    await assert.rejects(as('bob', () => rows("insert into messages(id,conversation_id,sender_id,body) values(gen_random_uuid(),$1,$2,'spoof')", [general, accounts.alice])), /permission denied/)
  })

  await t.test('edits, reactions, personal stars, pins and unread tracking enforce ownership', async () => {
    assert.equal(await as('bob', () => value('select unread::int from room_summary() where conversation_id=$1', [general])), 1)
    await as('bob', () => rows('select mark_read($1,$2)', [general, messages.general]))
    assert.equal(await as('bob', () => value('select unread::int from room_summary() where conversation_id=$1', [general])), 0)
    await assert.rejects(as('bob', () => rows("select edit_message($1,'Forged')", [messages.general])), /cannot be edited/)
    await as('alice', () => rows("select edit_message($1,'Good morning, edited')", [messages.general]))
    assert.equal(await as('bob', () => value('select body from messages where id=$1', [messages.general])), 'Good morning, edited')
    await as('bob', () => rows("select set_reaction($1,'👍',true)", [messages.general]))
    assert.equal(await as('alice', () => value('select user_id from message_reactions where message_id=$1', [messages.general])), accounts.bob)
    await as('bob', () => rows('select set_message_star($1,true)', [messages.general]))
    assert.equal(await as('bob', () => value("select count(*)::int from search_messages('',null,'starred')")), 1)
    assert.equal(await as('alice', () => value("select count(*)::int from search_messages('',null,'starred')")), 0)
    await as('alice', () => rows('select set_message_pin($1,true)', [messages.general]))
    assert.equal(await as('bob', () => value("select count(*)::int from search_messages('',null,'pinned')")), 1)
    await assert.rejects(as('charlie', () => rows("select set_reaction($1,'👍',true)", [messages.direct])), /unavailable/)
    await assert.rejects(as('bob', () => rows('select remove_message($1)', [messages.general])), /cannot be removed/)
  })

  await t.test('storage requires an owned reservation, verified metadata and conversation access', async () => {
    const reserve = async (name, bytes, actor = 'alice') => (await rows('select * from reserve_upload($1,$2,$3,$4,$5,true)', [accounts[actor], direct, name, bytes, 'Caption']))[0]
    await assert.rejects(as('alice', () => rows("select reserve_upload($1,$2,'blocked.png',100)", [accounts.alice, direct])), /permission denied/)
    await assert.rejects(reserve('malware.exe', 22), /File type is not allowed/)
    await assert.rejects(reserve('large.png', 5242881), /size limit/)
    await assert.rejects(reserve('outsider.png', 22, 'charlie'), /unavailable/)
    attachment = await reserve('image.png', 120)
    assert.equal(attachment.media_type, 'image/png')
    assert.equal(attachment.caption, 'Caption')
    const probe = p => rows("insert into storage.objects values('jewgle-media',$1,$2)", [attachment.object_path, JSON.stringify(p)])
    await db.exec('begin')
    try { await probe({ mimetype: 'image/png', contentLength: 120 }) }
    finally { await db.exec('rollback') }
    assert.equal(await value('select uploaded_at from message_attachments where id=$1', [attachment.id]), null)
    assert.equal(await value('select confirm_media_upload($1,$2)', [accounts.alice, attachment.id]), null)
    await assert.rejects(as('alice', () => rows('select confirm_media_upload($1,$2)', [accounts.alice, attachment.id])), /permission denied/)
    await assert.rejects(probe({ mimetype: 'image/png', contentLength: 120 }), /size or MIME type/)
    await assert.rejects(probe({ size: 120, mimetype: 'image/jpeg' }), /size or MIME type/)
    assert.equal(await value('select count(*)::int from storage.objects where name=$1', [attachment.object_path]), 0)
    await assert.rejects(as('alice', () => rows("insert into storage.objects values('jewgle-media',$1,$2)", [attachment.object_path, '{"size":120,"mimetype":"image/png"}'])), /row-level security/)
    await assert.rejects(rows("insert into storage.objects values('jewgle-media',$1,$2)", [attachment.object_path, '{"size":121,"mimetype":"image/png"}']), /does not match/)
    await rows("insert into storage.objects values('jewgle-media',$1,$2)", [attachment.object_path, '{"size":120,"mimetype":"image/png"}'])
    assert.ok(await value('select confirm_media_upload($1,$2)', [accounts.alice, attachment.id]))
    assert.equal(await value('select confirm_media_upload($1,$2)', [accounts.bob, attachment.id]), null)
    assert.equal(await as('alice', () => value('select count(*)::int from storage.objects where name=$1', [attachment.object_path])), 1)
    await assert.rejects(rows("update storage.objects set metadata=$2 where name=$1", [attachment.object_path, '{"size":120,"mimetype":"image/png"}']), /immutable/)
    await assert.rejects(rows("update storage.objects set name=name||'/renamed' where name=$1", [attachment.object_path]), /cannot be moved/)
    assert.equal(await as('bob', () => value('select count(*)::int from storage.objects where name=$1', [attachment.object_path])), 0)
    await assert.rejects(as('bob', () => rows("select send_message($1,$2,'', null, array[$3::uuid])", [messages.withFile, direct, attachment.id])), /unavailable/)
    await as('alice', () => rows("select send_message($1,$2,'', null, array[$3::uuid])", [messages.withFile, direct, attachment.id]))
    assert.equal(await as('bob', () => value("select count(*)::int from media_page($1,'image')", [direct])), 1)
    assert.equal(await as('bob', () => value('select count(*)::int from storage.objects where name=$1', [attachment.object_path])), 1)
    for (const name of ['admin','outsider','charlie']) {
      assert.equal(await as(name, () => value('select count(*)::int from storage.objects where name=$1', [attachment.object_path])), 0)
    }
    await assert.rejects(as('admin', () => rows('select remove_attachment($1)', [attachment.id])), /cannot be removed/)
    await as('admin', () => rows("select update_app_settings(true,5242880,10485760,26214400,5,1048576,array['png','txt'])"))
    await assert.rejects(reserve('large.txt', 1048576), /storage budget/)
  })

  await t.test('disabling a member revokes access and blocks redeeming a new invitation', async () => {
    const invitation = await issue()
    await as('admin', () => rows("select admin_member($1,'ban')", [accounts.bob]))
    assert.equal(await as('bob', () => value('select membership()')), 'disabled')
    assert.equal(await as('bob', () => value('select membership from membership_signals')), 'disabled')
    assert.deepEqual(await as('bob', () => rows('select * from messages')), [])
    assert.deepEqual(await as('bob', () => rows('select * from storage.objects')), [])
    assert.equal(await redeem('bob', invitation.code), 'disabled')
    await assert.rejects(as('bob', () => rows("select send_message(gen_random_uuid(),$1,'Blocked')", [general])), /unavailable/)
  })

  await t.test('explicit removal hides storage immediately and cleanup preserves attached files', async () => {
    await as('alice', () => rows('select remove_attachment($1)', [attachment.id]))
    assert.deepEqual(await as('alice', () => rows('select * from storage.objects')), [])
    assert.deepEqual(await as('alice', () => rows('select * from media_page($1)', [direct])), [])
    assert.deepEqual(await rows('select * from claim_media_cleanup()'), [])
    await rows("update message_attachments set removed_at=now()-interval '11 minutes' where id=$1", [attachment.id])
    assert.equal(await value('select id from claim_media_cleanup()'), attachment.id)
    await assert.rejects(as('alice', () => rows('select claim_media_cleanup()')), /permission denied/)
    await rows('delete from storage.objects where name=$1', [attachment.object_path])
    await rows('select finish_media_cleanup(array[$1::uuid])', [attachment.id])
    assert.equal(await as('admin', () => value('select used_bytes::int from admin_storage()')), 0)
  })

  await t.test('removal from a restricted space revokes all history and the typing RPC cannot spoof identities', async () => {
    await as('alice', () => rows('select indicate_typing($1)', [restricted]))
    assert.equal(await as('admin', () => value('select user_id from conversation_typing where conversation_id=$1', [restricted])), accounts.alice)
    await assert.rejects(as('alice', () => rows('update conversation_typing set user_id=$1 where conversation_id=$2', [accounts.admin, restricted])), /permission denied/)
    await as('admin', () => rows('select change_space_member($1,$2,false)', [restricted, accounts.alice]))
    assert.deepEqual(await as('alice', () => rows('select * from messages where conversation_id=$1', [restricted])), [])
    assert.deepEqual(await as('alice', () => rows('select * from conversation_typing where conversation_id=$1', [restricted])), [])
  })
})

test('legacy seed retirement preserves history, files, user spaces and direct messages', async t => {
  const db = await setupDatabase(t, false)
  await db.exec(`
    with defaults(name,description,icon) as (values
      ('General','The place for everyday conversations.','#'),('Projects','Share ideas and work in progress.','✦')),
    rooms as (insert into public.conversations(kind,title) select 'space',name from defaults returning id,title)
    insert into public.spaces select rooms.id,defaults.name,defaults.description,defaults.icon,true from rooms join defaults on defaults.name=rooms.title;
  `)
  for (const name of ['admin','alice']) {
    const id = accounts[name]
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())', [id])
    await db.query("insert into auth.identities values($1,'google',$2,$3)", [id, 'legacy-' + name, JSON.stringify({ name, email_verified: true })])
  }
  await db.query('select private.bootstrap_admin($1)', [accounts.admin])
  await db.query("select private.enroll($1,'member')", [accounts.alice])
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [accounts.admin])

  const { id: original } = (await db.query("select id from spaces where name='General'")).rows[0]
  await db.query("select manage_space($1,'Renamed by admin','#','Renamed description',false,'update')", [original])
  const { id: another } = (await db.query("select manage_space(null,'General','#','User-created',false,'create') as id")).rows[0]
  const { id: direct } = (await db.query('select start_conversation(array[$1::uuid],null) as id', [accounts.alice])).rows[0]
  const { id: file, object_path: objectPath } = (await db.query("select * from reserve_upload($1,$2,'legacy.png',120)", [accounts.admin, original])).rows[0]
  await db.query("insert into storage.objects values('jewgle-media',$1,$2)", [objectPath, '{"size":120,"mimetype":"image/png"}'])
  const message = crypto.randomUUID()
  await db.query("select send_message($1,$2,'Legacy history',null,array[$3::uuid])", [message, original, file])
  await db.query("select send_message(gen_random_uuid(),$1,'Direct history')", [direct])

  const upgradeSql = await readFile(new URL('202612030001_member_spaces.sql', migrations), 'utf8')
  const { id: unknown } = (await db.query("insert into conversations(kind,title) values('space','Manually created') returning id")).rows[0]
  await db.query("insert into spaces(id,name) values($1,'Manually created')", [unknown])
  await assert.rejects(db.exec(upgradeSql), /Unexpected ownerless spaces/)
  await db.exec('rollback')
  assert.equal((await db.query('select deleted_at from conversations where id=$1', [original])).rows[0].deleted_at, null)
  await db.query('delete from spaces where id=$1', [unknown])
  await db.query('delete from conversations where id=$1', [unknown])
  await db.exec(upgradeSql)
  const retired = (await db.query("select c.id from conversations c join spaces s on s.id=c.id where c.created_by is null and c.deleted_at is not null and c.archived_at is not null and not s.join_by_default")).rows
  assert.equal(retired.length, 2)
  assert.ok(retired.some(space => space.id === original))
  assert.equal((await db.query('select body from messages where id=$1', [message])).rows[0].body, 'Legacy history')
  assert.equal((await db.query('select removed_at from message_attachments where id=$1', [file])).rows[0].removed_at, null)
  assert.equal((await db.query('select name from storage.objects')).rows[0].name, objectPath)
  assert.deepEqual((await db.query('select * from claim_media_cleanup()')).rows, [])

  await db.exec('set role authenticated')
  try {
    assert.deepEqual((await db.query('select id from spaces')).rows, [{ id: another }])
    assert.deepEqual((await db.query('select body from messages')).rows, [{ body: 'Direct history' }])
    assert.deepEqual((await db.query('select name from storage.objects')).rows, [])
    await assert.rejects(db.query("select manage_space($1,null,null,null,false,'delete')", [direct]), /Space manager required/)
  } finally { await db.exec('reset role') }
})

test('email invitations bind verified accounts to one space and track delivery and revocation', async t => {
  const db = await setupDatabase(t)
  for (const [name, id] of Object.entries(accounts)) {
    const email = name + '@example.test'
    await db.query('insert into auth.users values($1,now(),$2)', [id, email])
    await db.query("insert into auth.identities values($1,'google',$2,$3)", [id, 'email-' + name, JSON.stringify({
      email, email_verified: name !== 'unverified', name,
    })])
  }
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows
  const value = async (sql, args = []) => Object.values((await rows(sql, args))[0])[0]
  const as = async (name, sql, args = []) => {
    await rows("select set_config('request.jwt.claim.sub',$1,false)", [accounts[name] ?? ''])
    await db.exec('set role ' + (name ? 'authenticated' : 'anon'))
    try { return await rows(sql, args) } finally { await db.exec('reset role') }
  }
  const call = async (name, sql, args = []) => Object.values((await as(name, sql, args))[0])[0]
  await rows('select private.bootstrap_admin($1)', [accounts.admin])
  await rows("select private.enroll($1,'member')", [accounts.alice])
  await rows("select private.enroll($1,'member')", [accounts.bob])
  const legacy = (await as('admin', "select code from create_invite(10,now()+interval '1 day')"))[0].code
  const room = await call('alice', "select create_space('Photo club','#','',false)")
  const unrelated = await call('admin', "select create_space('Restricted','#','',false)")
  const autoJoin = await call('admin', "select create_space('Open on entry','#','',true)")
  await db.exec(await readFile(new URL('202612040002_space_email_invitations.sql', migrations), 'utf8'))
  await assert.rejects(as('charlie', 'select redeem_invite($1)', [legacy]), /permission denied/)
  await assert.rejects(as('admin', "select create_invite(2,now()+interval '1 day')"), /permission denied/)
  assert.equal(await value('select count(*)::int from invitations where revoked_at is not null'), 1)
  assert.equal(await call('charlie', 'select membership()'), 'invite')
  assert.equal(await call('alice', 'select membership()'), 'member')
  assert.equal(await call('admin', 'select membership()'), 'admin')
  const prepare = (name, email, member = null, resend = null, space = room) => value(
    'select prepare_space_email_invite($1,$2,$3,$4,$5)', [accounts[name], space, email, member, resend],
  )
  const accept = (name, token) => call(name, 'select accept_space_email_invite($1)', [token])
  const listed = name => as(name, 'select * from space_email_invitations($1)', [room])

  await assert.rejects(as('alice', "select prepare_space_email_invite($1,$2,'someone@example.test')", [accounts.alice,room]), /permission denied/)
  await assert.rejects(as('alice', 'select * from private.space_email_invitations'), /permission denied/)
  await assert.rejects(prepare('bob','charlie@example.test'), /Space manager required/)
  await assert.rejects(listed('bob'), /Space manager required/)
  const existing = await prepare('alice', null, accounts.bob)
  assert.equal(existing.email, 'bob@example.test')
  assert.equal((await listed('alice'))[0].recipient, 'bob')
  assert.match(existing.token, /^[a-f0-9]{64}$/)
  assert.equal(await value("select token_hash=extensions.digest($1,'sha256') from private.space_email_invitations where id=$2", [existing.token, existing.id]), true)
  assert.equal((await prepare('alice', ' BOB@example.test ')).status, 'duplicate')
  assert.equal((await accept('charlie', existing.token)).status, 'wrong_account')
  assert.equal(await call('charlie', 'select membership()'), 'invite')
  assert.deepEqual(await accept('bob', existing.token), { status: 'accepted', space_id: room, role: 'member' })
  assert.equal((await accept('bob', existing.token)).status, 'unavailable')
  assert.equal((await listed('admin'))[0].status, 'accepted')

  const fresh = await prepare('admin', 'charlie@example.test')
  assert.equal((await accept('unverified', fresh.token)).status, 'identity')
  await rows('update app_settings set registrations_open=false')
  assert.equal((await accept('charlie', fresh.token)).status, 'closed')
  await rows('update app_settings set registrations_open=true')
  assert.deepEqual(await accept('charlie', fresh.token), { status: 'accepted', space_id: room, role: 'member' })
  const joined = await as('charlie', 'select conversation_id from conversation_members where user_id=$1', [accounts.charlie])
  assert.deepEqual(joined.map(row => row.conversation_id).sort(), [room, autoJoin].sort())
  assert.deepEqual(await as('charlie', 'select id from spaces where id=$1', [unrelated]), [])

  const expired = await prepare('alice', 'expired@example.test')
  assert.equal(await value("select expires_at-requested_at=interval '7 days' from private.space_email_invitations where id=$1", [expired.id]), true)
  await rows("update private.space_email_invitations set expires_at=now()-interval '1 second' where id=$1", [expired.id])
  assert.equal((await accept('expired', expired.token)).status, 'unavailable')
  assert.equal((await listed('alice')).find(i => i.id === expired.id).status, 'expired')
  await assert.rejects(as('bob', 'select revoke_space_email_invite($1,$2)', [room,expired.id]), /Space manager required/)
  await as('alice', 'select revoke_space_email_invite($1,$2)', [room,expired.id])
  assert.equal((await listed('alice')).find(i => i.id === expired.id).status, 'revoked')
  assert.equal((await prepare('alice',null,null,expired.id)).status, 'unavailable')

  const failed = await prepare('alice','outsider@example.test')
  await rows('select record_space_email_delivery($1,$2,false)', [failed.id,failed.generation])
  assert.equal((await listed('alice')).find(i => i.id === failed.id).delivery, 'failed')
  assert.equal((await prepare('alice',null,null,failed.id)).status, 'cooldown')
  await rows("update private.space_email_invitations set requested_at=now()-interval '2 minutes' where id=$1", [failed.id])
  const retry = await prepare('alice',null,null,failed.id)
  assert.notEqual(retry.token, failed.token)
  assert.equal((await accept('outsider',failed.token)).status, 'unavailable')
  await rows('select record_space_email_delivery($1,$2,false)', [failed.id,failed.generation])
  assert.equal((await listed('alice')).find(i => i.id === failed.id).delivery, 'sending')
  await rows('select record_space_email_delivery($1,$2,true)', [retry.id,retry.generation])
  assert.equal((await listed('alice')).find(i => i.id === failed.id).delivery, 'sent')
  await as('alice','select revoke_space_email_invite($1,$2)',[room,retry.id])
  assert.equal((await accept('outsider',retry.token)).status, 'unavailable')

  const spamTarget = 'repeat@example.test'
  for (let i=0; i<5; i++) {
    const item = await prepare('alice',spamTarget)
    assert.equal(item.status,'ready')
    await as('alice','select revoke_space_email_invite($1,$2)',[room,item.id])
  }
  assert.equal((await prepare('alice',spamTarget)).status,'rate_limit')
  for (const alias of ['testmail@gmail.com', 'test.mail@gmail.com', 'testmail+1@gmail.com', 'test.mail@googlemail.com', 'test.mail+2@gmail.com']) {
    assert.equal((await prepare('admin', alias)).status, 'ready')
  }
  assert.equal((await prepare('alice', 'testmail+3@googlemail.com')).status, 'rate_limit')
  for (let i=0; i<9; i++) {
    const item = await accept('banned','f'.repeat(64))
    assert.equal(item.status,i===8?'rate_limit':'unavailable')
  }
})

test('space roles, leaving, realtime details and private quote references upgrade existing data securely', async t => {
  const db = await setupDatabase(t)
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows
  const value = async (sql, args = []) => Object.values((await rows(sql, args))[0])[0]
  const as = async (name, sql, args = []) => {
    await rows("select set_config('request.jwt.claim.sub',$1,false)", [accounts[name] ?? ''])
    await db.exec('set role ' + (name ? 'authenticated' : 'anon'))
    try { return await rows(sql, args) } finally { await db.exec('reset role') }
  }
  const call = async (name, sql, args = []) => Object.values((await as(name, sql, args))[0])[0]
  for (const [name, id] of Object.entries(accounts)) {
    const email = name + '@example.test'
    await rows('insert into auth.users values($1,now(),$2)', [id, email])
    await rows("insert into auth.identities values($1,'google',$2,$3)", [id, 'upgrade-' + name, JSON.stringify({ email, email_verified: true, name })])
  }
  await rows('select private.bootstrap_admin($1)', [accounts.admin])
  for (const name of ['alice','bob','charlie','outsider']) await rows("select private.enroll($1,'member')", [accounts[name]])
  const room = await call('alice', "select create_space('Weekend club','#aura','',true,$1)", [[accounts.bob, accounts.charlie, accounts.outsider]])
  const direct = await call('alice', 'select start_conversation($1)', [[accounts.bob]])
  const group = await call('alice', "select start_conversation($1,'Group DM')", [[accounts.bob, accounts.charlie]])
  const historical = await call('charlie', "select (send_message(gen_random_uuid(),$1,'Historical post')).id", [room])
  await db.exec(await readFile(new URL('202612040002_space_email_invitations.sql', migrations), 'utf8'))
  const pending = await value('select prepare_space_email_invite($1,$2,$3)', [accounts.alice,room,'expired@example.test'])
  const pendingTransfer = await value('select prepare_space_email_invite($1,$2,$3)', [accounts.alice,room,'unverified@example.test'])
  await db.exec(await readFile(new URL('202612040003_space_roles_quoted_replies.sql', migrations), 'utf8'))

  const kind = id => value('select kind from conversations where id=$1',[id])
  assert.deepEqual(await Promise.all([room,direct,group].map(kind)), ['space','direct','group'])
  assert.equal(await value('select created_by from conversations where id=$1',[room]), accounts.alice)
  assert.deepEqual(await rows("select distinct space_role from conversation_members where conversation_id=$1", [room]), [{ space_role: 'member' }])
  assert.equal(await value("select count(*)::int from pg_publication_tables where pubname='supabase_realtime' and tablename='spaces'"), 1)

  const lifecycle = (name, operation, target = room) => call(name,"select manage_space($1,'Weekend club','#aura','',true,$2)",[target,operation])
  const setRole = (name, target, role) => call(name,'select set_space_role($1,$2,$3)',[room, accounts[target], role])
  const transfer = (name, target) => call(name,'select transfer_space_ownership($1,$2)',[room,accounts[target]])
  const leave = name => call(name,'select leave_space($1)',[room])
  const memberRole = name => value('select space_role from conversation_members where conversation_id=$1 and user_id=$2',[room,accounts[name]])
  const edit = (name, title, description) => call(name,'select edit_space_details($1,$2,$3)',[room,title,description])
  const prepare = (name, email) => value('select prepare_space_email_invite($1,$2,$3)',[accounts[name],room,email])

  await assert.rejects(lifecycle('charlie','delete'), /Space manager required/)
  await assert.rejects(setRole('charlie','bob','manager'), /Space manager required/)
  await assert.rejects(prepare('charlie','new@example.test'), /Space manager required/)
  await assert.rejects(as('charlie','update conversation_members set space_role=\'manager\''), /permission denied/)
  await assert.rejects(leave('alice'), /Transfer ownership/)
  await assert.rejects(edit('expired','Uninvited',''), /Space membership required/)
  await assert.rejects(edit('charlie',' '.repeat(3),'Blank'), /check constraint/)
  await assert.rejects(edit('charlie','x'.repeat(81),''), /check constraint/)
  await edit('charlie',' \tWeekend   outings\u202e  ','\r\nFirst\r\nsecond\u2066\n')
  assert.deepEqual(await as('bob','select name,description,icon,join_by_default from spaces where id=$1',[room]), [
    { name: 'Weekend outings', description: 'First\nsecond', icon: '#aura', join_by_default: true },
  ])
  assert.equal(await memberRole('charlie'), 'member')

  await setRole('alice','bob','manager')
  assert.equal(await memberRole('bob'), 'manager')
  await call('bob', "select manage_space($1,'Weekend outings','#aura','Updated by manager',false,'update')",[room])
  assert.equal(await value('select join_by_default from spaces where id=$1',[room]),true)
  const managerInvite = await prepare('bob','banned@example.test')
  assert.equal(managerInvite.status,'ready')
  await setRole('bob','outsider','manager')
  assert.equal(await memberRole('outsider'),'manager')
  await assert.rejects(call('bob','select change_space_member($1,$2,false)',[room,accounts.outsider]), /Demote this manager/)
  await setRole('bob','outsider','member')
  await call('bob','select change_space_member($1,$2,false)',[room,accounts.outsider])
  assert.equal(await value('select removed_at is not null from conversation_members where conversation_id=$1 and user_id=$2',[room,accounts.outsider]),true)
  await assert.rejects(setRole('bob','alice','member'), /Cannot change this space role/)
  await assert.rejects(setRole('bob','charlie','owner'), /Choose Member or Manager/)
  await assert.rejects(transfer('bob','charlie'), /Space owner required/)
  await assert.rejects(transfer('alice','outsider'), /active space member/)
  await assert.rejects(lifecycle('bob','delete'), /Space owner required/)
  await assert.rejects(lifecycle('bob','archive'), /Space owner required/)
  await assert.rejects(call('bob','select change_space_member($1,$2,false)',[room,accounts.alice]), /space owner/)
  assert.equal(await call('bob','select membership()'),'member')

  const sendQuote = (name, target, source, parent = null, id = crypto.randomUUID()) => call(name,
    "select (send_message_with_quote($1,$2,'A quote',$3,'{}','{}',$4)).quoted_message_id", [id,target,parent,source])
  const preview = (name, target, id) => as(name,'select * from message_quote_previews($1,$2)',[target,[id]])
  const directMessage = await call('bob',"select (send_message(gen_random_uuid(),$1,'Private DM')).id",[direct])
  const groupMessage = await call('bob',"select (send_message(gen_random_uuid(),$1,'Group message')).id",[group])
  await assert.rejects(sendQuote('alice',room,directMessage), /Quoted message unavailable/)
  await assert.rejects(sendQuote('charlie',direct,directMessage), /Conversation unavailable/)
  assert.deepEqual(await preview('charlie',direct,directMessage),[])
  assert.deepEqual(await preview('bob',room,directMessage),[])
  assert.equal(await sendQuote('alice',direct,directMessage),directMessage)
  assert.equal(await sendQuote('alice',group,groupMessage),groupMessage)
  const quoteId = crypto.randomUUID()
  assert.equal(await sendQuote('bob',room,historical,historical,quoteId),historical)
  assert.equal(await sendQuote('bob',room,historical,historical,quoteId),historical)
  const page = await as('charlie','select parent_id,quoted_message_id from message_page($1,$2)',[room,historical])
  assert.deepEqual(page,[{ parent_id: historical, quoted_message_id: historical }])
  const attachment = (await rows("select * from reserve_upload($1,$2,'quote.png',120)",[accounts.alice,room]))[0]
  await rows("insert into storage.objects values('jewgle-media',$1,'{\"size\":120,\"mimetype\":\"image/png\"}')",[attachment.object_path])
  assert.ok(await value('select confirm_media_upload($1,$2)',[accounts.alice,attachment.id]))
  const attachmentMessage = await call('alice',"select (send_message(gen_random_uuid(),$1,'',null,$2)).id",[room,[attachment.id]])
  assert.equal(await sendQuote('bob',room,attachmentMessage),attachmentMessage)
  assert.deepEqual(await preview('charlie',room,attachmentMessage),[
    { id: attachmentMessage, sender_id: accounts.alice, excerpt: '', has_attachment: true },
  ])
  assert.equal(await call('charlie','select count(*)::int from storage.objects where name=$1',[attachment.object_path]),1)

  await leave('charlie')
  assert.equal(await call('charlie','select membership()'),'member')
  assert.deepEqual(await as('charlie','select id from spaces where id=$1',[room]),[])
  assert.deepEqual(await as('charlie','select id from message_page($1)',[room]),[])
  assert.deepEqual(await preview('charlie',room,attachmentMessage),[])
  assert.equal(await call('charlie','select count(*)::int from storage.objects where name=$1',[attachment.object_path]),0)
  await assert.rejects(edit('charlie','Blocked',''), /Space membership required/)
  assert.equal(await call('bob','select body from messages where id=$1',[historical]), 'Historical post')
  assert.equal((await call('expired','select accept_space_email_invite($1)',[pending.token])).status,'accepted')
  assert.deepEqual(await as('charlie','select id from spaces where id=$1',[room]),[])
  const rejoin = await prepare('bob','charlie@example.test')
  assert.equal((await call('charlie','select accept_space_email_invite($1)',[rejoin.token])).status,'accepted')
  assert.equal(await memberRole('charlie'),'member')

  await transfer('alice','bob')
  assert.equal(await value('select created_by from conversations where id=$1',[room]),accounts.bob)
  assert.equal(await memberRole('alice'),'manager')
  await leave('alice')
  assert.equal(await memberRole('alice'),'member')
  await assert.rejects(leave('bob'),/Transfer ownership/)
  assert.equal((await call('unverified','select accept_space_email_invite($1)',[pendingTransfer.token])).status,'accepted')
  assert.equal((await call('banned','select accept_space_email_invite($1)',[managerInvite.token])).status,'accepted')
  await call('charlie','select remove_message($1)',[historical])
  assert.deepEqual(await preview('bob',room,historical),[])
  await assert.rejects(sendQuote('bob',room,historical), /Quoted message unavailable/)
  await lifecycle('bob','archive')
  await lifecycle('bob','restore')
  await lifecycle('bob','delete')
  assert.ok(await value('select deleted_at from conversations where id=$1',[room]))
  assert.equal(await value('select count(*)::int from storage.objects where name=$1',[attachment.object_path]),1)
  assert.equal(await value('select count(*)::int from messages where id=$1',[attachmentMessage]),1)
  assert.deepEqual(await as('charlie','select id from conversations where id=$1',[room]),[])
  assert.equal(await kind(group),'group')
  assert.equal(await kind(direct),'direct')
  const adminTarget = await call('alice',"select create_space('Admin managed','#','',false)")
  await call('admin', "select admin_member($1,'remove')",[accounts.alice])
  assert.deepEqual(await as('alice','select id from spaces where id=$1',[adminTarget]),[])
  await call('admin', "select admin_member($1,'restore')",[accounts.alice])
  assert.equal(await call('alice','select id from spaces where id=$1',[adminTarget]),adminTarget)
  assert.deepEqual(await as('alice','select conversation_id from conversation_members where user_id=$1 and removed_at is null',[accounts.alice]),[{ conversation_id: adminTarget }])
  await lifecycle('admin','delete',adminTarget)
  assert.ok(await value('select deleted_at from conversations where id=$1',[adminTarget]))
})

test('DM departures, group conversion and the verified-email inbox enforce upgrade boundaries', async t => {
  const db = await setupDatabase(t)
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows
  const first = async (sql,args = []) => Object.values((await rows(sql,args))[0])[0]
  const as = async (who, sql, args = []) => {
    await rows("select set_config('request.jwt.claim.sub',$1,false)", [accounts[who] ?? ''])
    await db.exec('set role ' + (who ? 'authenticated' : 'anon'))
    try { return await rows(sql,args) } finally { await db.exec('reset role') }
  }
  const value = async (who, sql,args = []) => Object.values((await as(who,sql,args))[0])[0]
  for (const [name,id] of Object.entries(accounts)) {
    const email = name === 'charlie' ? 'external@outlook.com' : name + '@example.test'
    await rows('insert into auth.users values($1,now(),$2)',[id,email])
    await rows("insert into auth.identities values($1,'google',$2,$3)",[id,'google-' + name,JSON.stringify({ name,email,email_verified:name!=='unverified' })])
  }
  await rows('select private.bootstrap_admin($1)',[accounts.admin])
  for (const who of ['alice','bob']) await rows("select private.enroll($1,'member')",[accounts[who]])
  const initial = await value('alice','select start_conversation($1)',[[accounts.bob]])
  const group = await value('alice',"select start_conversation($1,'Prior chat')",[[accounts.bob,accounts.admin]])
  const msg = await value('alice',"select (send_message(gen_random_uuid(),$1,'Old DM')).id",[initial])
  const groupMsg = await value('bob',"select (send_message(gen_random_uuid(),$1,'Old group')).id",[group])
  const attachment = (await rows("select * from reserve_upload($1,$2,'history.png',120)",[accounts.alice,initial]))[0]
  await rows("insert into storage.objects values('jewgle-media',$1,'{\"size\":120,\"mimetype\":\"image/png\"}')",[attachment.object_path])
  assert.ok(await first('select confirm_media_upload($1,$2)',[accounts.alice,attachment.id]))
  await as('alice',"select send_message(gen_random_uuid(),$1,'',null,$2)",[initial,[attachment.id]])
  const space = await value('alice',"select create_space('Invited space','#','',false)")
  const another = await value('bob',"select create_space('Another space','#','',false)")
  for (const filename of ['202612040002_space_email_invitations.sql','202612040003_space_roles_quoted_replies.sql']) {
    await db.exec(await readFile(new URL(filename,migrations),'utf8'))
  }
  const prepare = (who, room, email) => first('select prepare_space_email_invite($1,$2,$3)',[accounts[who],room,email])
  const pending = await prepare('alice',space,'external@outlook.com')
  const second = await prepare('bob',another,'external@outlook.com')
  const other = await prepare('bob',another,'outsider@example.test')
  const expired = await prepare('alice',space,'expired@example.test')
  const revoked = await prepare('alice',space,'banned@example.test')
  await rows("update private.space_email_invitations set expires_at=now()-interval '1 minute' where id=$1",[expired.id])
  await as('alice','select revoke_space_email_invite($1,$2)',[space,revoked.id])
  await db.exec(await readFile(new URL('202612050001_direct_leaving_and_invitation_inbox.sql',migrations),'utf8'))

  assert.equal(await value('alice','select start_conversation($1)',[[accounts.bob]]),initial)
  await assert.rejects(as('alice','select start_conversation($1)',[[accounts.bob,accounts.admin]]),/Choose one recipient/)
  await assert.rejects(as('alice',"select start_conversation($1,'Group')",[[accounts.bob]]),/Choose one recipient/)
  await assert.rejects(as('alice','select start_conversation($1)',[[accounts.alice]]),/active member/)
  await assert.rejects(as('alice','select leave_direct_conversation($1)',[group]),/unavailable/)
  await assert.rejects(as('admin','select leave_direct_conversation($1)',[initial]),/unavailable/)
  await as('alice','select leave_direct_conversation($1)',[initial])
  assert.deepEqual(await as('alice','select id from messages where conversation_id=$1',[initial]),[])
  assert.equal(await value('bob','select body from messages where id=$1',[msg]),'Old DM')
  assert.ok(await value('bob','select left_at from conversation_members where conversation_id=$1 and user_id=$2',[initial,accounts.alice]))
  assert.equal(await value('bob','select count(*)::int from storage.objects where name=$1',[attachment.object_path]),1)
  assert.equal(await value('alice','select count(*)::int from storage.objects where name=$1',[attachment.object_path]),0)
  await assert.rejects(as('bob',"select send_message(gen_random_uuid(),$1,'Closed')",[initial]),/unavailable/)
  const fresh = await value('bob','select start_conversation($1)',[[accounts.alice]])
  assert.notEqual(fresh,initial)
  assert.equal(await first('select count(*)::int from conversation_members where conversation_id=$1',[fresh]),2)
  assert.deepEqual(await as('alice','select * from message_page($1)',[fresh]),[])
  await as('bob','select leave_direct_conversation($1)',[initial])
  assert.ok(await first('select deleted_at from conversations where id=$1',[initial]))
  assert.equal(await first('select count(*)::int from messages where conversation_id=$1',[initial]),2)
  assert.equal(await first('select count(*)::int from storage.objects where name=$1',[attachment.object_path]),1)
  assert.deepEqual(await as('bob','select * from message_page($1)',[initial]),[])
  assert.equal(await value('alice','select membership()'),'member')

  assert.equal(await value('bob','select kind from conversations where id=$1',[group]),'group')
  await assert.rejects(as('bob',"select convert_group_to_space($1,'Converted')",[group]),/group creator/)
  assert.equal(await value('alice',"select convert_group_to_space($1,'Converted')",[group]),group)
  assert.equal(await value('bob','select name from spaces where id=$1',[group]),'Converted')
  assert.equal(await value('bob','select body from messages where id=$1',[groupMsg]),'Old group')
  assert.equal(await value('bob','select count(*)::int from conversation_members where conversation_id=$1',[group]),3)

  const inbox = who => as(who,'select * from my_space_email_invitations()')
  const token = (who,raw) => value(who,'select accept_space_email_invite($1)',[raw])
  const respond = (who,id,decline = false) => value(who,'select respond_to_space_email_invite($1,$2)',[id,decline])
  const pendingRows = await inbox('charlie')
  assert.deepEqual(new Set(pendingRows.map(item => item.id)),new Set([pending.id,second.id]))
  assert.deepEqual(Object.keys(pendingRows[0]).sort(),['expires_at','id','inviter','space_name'])
  assert.equal((await inbox('outsider'))[0].id,other.id)
  assert.deepEqual(await inbox('unverified'),[])
  assert.deepEqual(await inbox('expired'),[])
  await assert.rejects(inbox(''),/permission denied/)
  assert.equal((await respond('outsider',pending.id)).status,'invalid_token')
  assert.equal((await token('outsider',pending.token)).status,'wrong_account')
  assert.equal((await token('expired',expired.token)).status,'expired')
  assert.equal((await token('banned',revoked.token)).status,'revoked')
  assert.equal((await token('charlie','bad')).status,'invalid_token')
  assert.equal((await respond('charlie',second.id,true)).status,'declined')
  assert.equal((await token('charlie',second.token)).status,'declined')
  assert.equal(await value('charlie','select membership()'),'invite')
  assert.deepEqual(await respond('charlie',pending.id),{ status:'accepted',space_id:space,role:'member' })
  assert.equal((await token('charlie',pending.token)).status,'already_accepted')
  assert.equal(await value('charlie','select membership()'),'member')
  assert.deepEqual(await as('charlie','select id from spaces'),[{id:space}])
  assert.deepEqual(await token('outsider',other.token),{ status:'accepted',space_id:another,role:'member' })
  const activeMember = await prepare('bob',another,'alice@example.test')
  assert.equal((await inbox('alice'))[0].id,activeMember.id)
  assert.equal((await respond('alice',activeMember.id)).status,'accepted')
})

test('notification preferences are private and every displayed emoji is allowed by the reaction RPC', async t => {
  const db = await setupDatabase(t)
  for (const filename of [
    '202612040002_space_email_invitations.sql', '202612040003_space_roles_quoted_replies.sql',
    '202612050001_direct_leaving_and_invitation_inbox.sql', '202612050002_notification_preferences_and_emoji.sql',
  ]) await db.exec(await readFile(new URL(filename, migrations), 'utf8'))
  const rows = async (sql,args = []) => (await db.query(sql,args)).rows
  const as = async (who,sql,args = []) => {
    await rows("select set_config('request.jwt.claim.sub',$1,false)", [accounts[who] ?? ''])
    await db.exec('set role ' + (who ? 'authenticated' : 'anon'))
    try { return await rows(sql,args) } finally { await db.exec('reset role') }
  }
  for (const who of ['alice','bob','charlie']) {
    const email = who + '@example.test'
    await rows('insert into auth.users values($1,now(),$2)',[accounts[who],email])
    await rows("insert into auth.identities values($1,'google',$2,$3)",[accounts[who],who,JSON.stringify({ name:who, email, email_verified:true })])
  }
  for (const who of ['alice','bob']) await rows("select private.enroll($1,'member')",[accounts[who]])
  assert.deepEqual(await as('alice','select notification_sounds, desktop_notifications from user_settings'),
    [{ notification_sounds: true, desktop_notifications: false }])
  await assert.rejects(as('', 'select set_notification_sounds(false)'), /permission denied/)
  await as('charlie','select set_notification_sounds(false)')
  assert.deepEqual(await as('charlie','select * from user_settings'), [])
  await as('alice','select set_notification_sounds(false)')
  assert.deepEqual(await as('alice','select notification_sounds, desktop_notifications from user_settings'),
    [{ notification_sounds: false, desktop_notifications: false }])
  assert.deepEqual(await as('bob','select notification_sounds from user_settings'), [{ notification_sounds: true }])
  assert.deepEqual(await rows("select tablename from pg_publication_tables where pubname='supabase_realtime' and tablename in ('message_reads','user_settings') order by tablename"),
    [{ tablename: 'message_reads' }, { tablename: 'user_settings' }])
  const [{ id: room }] = await as('alice','select start_conversation($1) as id',[[accounts.bob]])
  const [{ id }] = await as('alice',"select (send_message(gen_random_uuid(),$1,'**Older formatting**')).id",[room])
  await assert.rejects(as('alice','select set_reaction($1,$2,true)',[id,'🧪']),/Unsupported reaction/)
  for (const [emoji] of emojiChoices) await as('bob','select set_reaction($1,$2,true)',[id,emoji])
  assert.deepEqual(new Set((await as('alice','select emoji from message_reactions where message_id=$1',[id])).map(row => row.emoji)),
    new Set(emojiChoices.map(([emoji]) => emoji)))
  await as('bob','select mark_read($1,$2)',[room,id])
  assert.equal((await as('alice','select * from message_reads')).length,0)
  assert.equal((await as('bob','select * from message_reads')).length,1)
})
