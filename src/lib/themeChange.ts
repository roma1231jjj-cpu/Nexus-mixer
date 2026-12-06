/**
 * Theme switch motion.
 *
 * Owner rule: a theme never snaps. Preferred path is the View Transitions API
 * (WebView2 is Edge/Chromium 111+), which snapshots the old look and crossfades
 * it into the new one (~300 ms ease-out) with zero repaint tricks. Browsers
 * without it get a short "lerp" window where colour transitions are enabled
 * across the tree; the in-app Анимации toggle keeps both instant.
 */
import type { Theme } from '../types'

let lerpTimer: number | undefined

export function supportsViewTransitions(): boolean {
  if (typeof document === 'undefined') return false
  return typeof (document as unknown as { startViewTransition?: unknown }).startViewTransition === 'function'
}

// 340 ms window covers the 300 ms colour lerp; removed afterwards so long
// lists and canvases keep their own transition timings.
export const THEME_FADE_MS = 300

function applyLerpFallback(theme: Theme): void {
  const root = document.documentElement
  root.classList.add('theme-lerp')
  root.dataset.theme = theme
  window.clearTimeout(lerpTimer)
  lerpTimer = window.setTimeout(() => root.classList.remove('theme-lerp'), THEME_FADE_MS + 40)
}

/**
 * Runs `write` (store set) and paints the new theme; `paint` must set the DOM
 * attribute inside the same synchronous block as `write` so React state and
 * surface never disagree.
 */
export function changeTheme(theme: Theme, write: () => void, paint: (t: Theme) => void): void {
  const root = document.documentElement
  if (root.dataset.motion === 'off') {
    root.classList.remove('theme-lerp')
    paint(theme)
    write()
    return
  }
  const start = supportsViewTransitions()
    ? (document as unknown as { startViewTransition: (cb: () => void) => unknown }).startViewTransition.bind(document)
    : null
  if (start) {
    start(() => {
      paint(theme)
      write()
    })
    return
  }
  paint(theme)
  applyLerpFallback(theme)
  write()
}
