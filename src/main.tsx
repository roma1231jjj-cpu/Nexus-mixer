import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { useMixer } from './store/useMixer'
import { useLang } from './i18n'
import { applyMotion, readMotionPref } from './lib/motion'
import './styles/base.css'
import './styles/layout.css'
import './styles/panels.css'
import './styles/premium.css'
import './styles/redesign.css'
import './styles/panel.css'
import './styles/theme.css'
import './styles/guide.css'
import './styles/studio.css'
import './styles/console-v2.css'

import './styles/lang.css'
import './styles/motion.css'

// Re-apply the persisted theme before the first paint. `?theme=studio|light|dark`
// keeps theme previews and screenshots deterministic.
const requestedTheme = new URLSearchParams(window.location.search).get('theme')
if (requestedTheme === 'studio' || requestedTheme === 'light' || requestedTheme === 'dark') {
  // Deterministic preview: touch the DOM only. Writing the store would persist
  // the preview theme into the user's saved settings.
  document.documentElement.dataset.theme = requestedTheme
} else {
  document.documentElement.dataset.theme = useMixer.getState().theme
}

const requestedLang = new URLSearchParams(window.location.search).get('lang')
if (requestedLang === 'ru' || requestedLang === 'en') {
  useLang.setState({ lang: requestedLang })
  document.documentElement.lang = requestedLang
  document.documentElement.dataset.lang = requestedLang
}

applyMotion(readMotionPref())

// Pause the drifting orbs whenever the window is hidden or loses focus, so they
// never composite behind the console while nobody is looking (audit 3.3).
const syncDriftVisibility = () => {
  const hidden = document.visibilityState === 'hidden'
  document.documentElement.dataset.windowHidden = hidden ? 'true' : 'false'
}
document.addEventListener('visibilitychange', syncDriftVisibility)
window.addEventListener('blur', syncDriftVisibility)
window.addEventListener('focus', syncDriftVisibility)
syncDriftVisibility()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
