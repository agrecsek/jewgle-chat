import { applyTheme, prefersDarkTheme } from './theme'
import './style.css'

const toggle = document.querySelector<HTMLButtonElement>('[data-theme-toggle]')
let dark = prefersDarkTheme()
applyTheme(dark, false)
if (toggle) {
  toggle.hidden = false
  toggle.textContent = dark ? 'Use light mode' : 'Use dark mode'
  toggle.addEventListener('click', () => {
    dark = !dark
    applyTheme(dark)
    toggle.textContent = dark ? 'Use light mode' : 'Use dark mode'
  })
}
