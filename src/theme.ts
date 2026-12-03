const themeKey = 'jewgle.theme'

export function prefersDarkTheme(): boolean {
  try {
    const preference = localStorage.getItem(themeKey)
    if (preference) return preference === 'dark'
  } catch { /* A browser may block storage. */ }
  return matchMedia('(prefers-color-scheme: dark)').matches
}

export function applyTheme(dark: boolean, persist = true): void {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#132018' : '#f7f9f6')
  if (persist) {
    try { localStorage.setItem(themeKey, dark ? 'dark' : 'light') }
    catch { /* The theme still applies to the current page. */ }
  }
}
