import { readFileSync } from 'node:fs'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { resolveSupabaseConfig } from './config/supabase.ts'

export default defineConfig(({ mode }) => {
  let file: unknown
  try {
    file = JSON.parse(readFileSync(new URL('./supabase.client.json', import.meta.url), 'utf8'))
  } catch {
    throw new Error('Could not read supabase.client.json. Check that the file exists and contains valid JSON.')
  }
  const clientConfig = resolveSupabaseConfig(file, loadEnv(mode, process.cwd(), 'VITE_SUPABASE_'))

  return {
    plugins: [react(), tailwind()],
    build: { rolldownOptions: { input: ['index.html', 'privacy.html', 'terms.html'] } },
    define: { __JEWGLE_SUPABASE_CONFIG__: JSON.stringify(clientConfig) },
  }
})
