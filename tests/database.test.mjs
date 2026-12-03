import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const migrations = new URL('../supabase/migrations/', import.meta.url)
const accounts = Object.fromEntries(['admin','alice','bob','charlie','outsider','expired','unverified','banned'].map((name, index) => [name, 'd1b3dce0-81bd-42f1-9998-10b5aca3500' + index]))
const messages = Object.fromEntries(['general','direct','reply','withFile','edit','delete'].map((name, index) => [name, '41b3dce0-81bd-42f1-9998-10b5aca3500' + index]))

test('PostgreSQL migrations, role boundaries and messaging', async t => {
  const db = await PGlite.create({ extensions: { pgcrypto } })
  t.after(async () => { await db.close() })
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema storage;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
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
  for (const file of (await readdir(migrations)).sort()) await db.exec(await readFile(new URL(file, migrations), 'utf8'))
  for (const [name, id] of Object.entries(accounts)) {
    await db.query('insert into auth.users values($1, now())', [id])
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

  await t.test('bootstrap is server-only and seeds General and Projects', async () => {
    await assert.rejects(as('alice', () => rows('select private.bootstrap_admin($1)', [accounts.alice])), /permission denied/)
    await rows('select private.bootstrap_admin($1)', [accounts.admin])
    await assert.rejects(rows('select private.bootstrap_admin($1)', [accounts.bob]), /already exists/)
    assert.equal(await as('admin', () => value('select membership()')), 'admin')
    const spaces = await as('admin', () => rows('select id,name from spaces order by name'))
    assert.deepEqual(spaces.map(space => space.name), ['General', 'Projects'])
    ;[general, projects] = spaces.map(space => space.id)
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
    await assert.rejects(as('alice', () => rows("insert into storage.objects values('jewgle-media',$1,$2)", [attachment.object_path, '{"size":120,"mimetype":"image/png"}'])), /row-level security/)
    await assert.rejects(rows("insert into storage.objects values('jewgle-media',$1,$2)", [attachment.object_path, '{"size":121,"mimetype":"image/png"}']), /does not match/)
    await rows("insert into storage.objects values('jewgle-media',$1,$2)", [attachment.object_path, '{"size":120,"mimetype":"image/png"}'])
    assert.equal(await as('alice', () => value('select count(*)::int from storage.objects where name=$1', [attachment.object_path])), 1)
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
