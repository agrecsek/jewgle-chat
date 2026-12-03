import { cp, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'

const root = resolve('node_modules/.cache/jewgle-browser-source')
const outDir = resolve('node_modules/.cache/jewgle-browser')
await mkdir(root, { recursive: true })
for (const entry of ['src', 'public', 'config', 'index.html', 'privacy.html', 'terms.html', 'vite.config.ts', 'tsconfig.json']) {
  await cp(entry, resolve(root, entry), { recursive: true, force: true })
}
await writeFile(resolve(root, 'supabase.client.json'), JSON.stringify({
  url: 'https://fixture.supabase.co',
  publishableKey: 'sb_publishable_browser-test-key',
}))

// Exercise the production GitHub-file fallback without modifying the checkout
// or allowing the runner's environment to supply the fixture configuration.
delete process.env.VITE_SUPABASE_URL
delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY
process.chdir(root)
await build({ build: { outDir, emptyOutDir: true } })
