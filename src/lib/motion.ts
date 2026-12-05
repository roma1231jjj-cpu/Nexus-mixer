/**
 * App-level animation preference.
 *
 * Windows "Animation effects" off (and some GPU drivers) report
 * `prefers-reduced-motion: reduce`, which used to kill every transition and
 * entrance — the owner literally could not see any of the 0.5.11 motion work.
 * Animations are now controlled in-app: `on` (default) plays everything,
 * `off` restores the quiet mode. The `data-motion` attribute on <html> is what
 * the reduced-motion stylesheet keys off.
 */
const MOTION_KEY = 'nexus.motion'

export type MotionPref = 'on' | 'off'

export function readMotionPref(): MotionPref {
  try {
    return localStorage.getItem(MOTION_KEY) === 'off' ? 'off' : 'on'
  } catch {
    return 'on'
  }
}

export function applyMotion(pref: MotionPref): void {
  document.documentElement.dataset.motion = pref
  try {
    localStorage.setItem(MOTION_KEY, pref)
  } catch {
    /* storage may be unavailable (private mode) */
  }
}
