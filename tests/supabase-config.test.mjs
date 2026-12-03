import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveSupabaseConfig } from '../config/supabase.ts'

const empty = { url: '', publishableKey: '' }
const file = { url: 'https://example.supabase.co', publishableKey: 'sb_publishable_fixture' }
const env = {
  VITE_SUPABASE_URL: 'http://127.0.0.1:54321/',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local',
}

function legacyKey(role) {
  const claims = Buffer.from(JSON.stringify({ role })).toString('base64url')
  return 'header.' + claims + '.fixtureSignature'
}

test('the public project file configures the client with or without build variables', () => {
  assert.deepEqual(resolveSupabaseConfig({ ...file, url: file.url + '/' }, {}), file)
  assert.deepEqual(resolveSupabaseConfig(file, env), file)
  assert.deepEqual(resolveSupabaseConfig(file, { VITE_SUPABASE_PUBLISHABLE_KEY: 'invalid' }), file)
})

test('blank public settings retain the environment fallback and unconfigured screen', () => {
  assert.equal(resolveSupabaseConfig(empty, {}), null)
  assert.deepEqual(resolveSupabaseConfig(empty, env), { url: 'http://127.0.0.1:54321', publishableKey: env.VITE_SUPABASE_PUBLISHABLE_KEY })
  assert.equal(resolveSupabaseConfig(empty, { ...env, VITE_SUPABASE_PUBLISHABLE_KEY: legacyKey('anon') }).publishableKey, legacyKey('anon'))
})

test('partial configurations, invalid project URLs, and privileged keys fail the build without echoing values', () => {
  for (const candidate of [
    { ...empty, url: file.url },
    { ...file, url: 'https://other.example.com' },
    { ...file, url: file.url + '/rest/v1' },
    { ...file, url: env.VITE_SUPABASE_URL },
    { ...file, publishableKey: 'sb_secret_fixture' },
    { ...file, publishableKey: legacyKey('service_role') },
    { ...file, extra: 'private' },
  ]) {
    assert.throws(() => resolveSupabaseConfig(candidate, env), error => {
      assert.match(error.message, /^supabase\.client\.json must|^supabase\.client\.json requires/)
      assert.doesNotMatch(error.message, /sb_secret_fixture|fixtureSignature|other\.example\.com/)
      return true
    })
  }
  assert.throws(() => resolveSupabaseConfig(empty, { ...env, VITE_SUPABASE_PUBLISHABLE_KEY: legacyKey('service_role') }), /requires a Supabase project URL/)
})
