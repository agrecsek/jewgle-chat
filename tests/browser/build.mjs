import { build } from 'vite'

// The test uses an intercepted origin and fake credentials. Production builds use their own environment.
process.env.VITE_SUPABASE_URL = 'https://fixture.supabase.co'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'browser-test-key'
await build({ build: { outDir: 'node_modules/.cache/jewgle-browser', emptyOutDir: true } })
