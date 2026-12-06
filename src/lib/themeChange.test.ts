import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { THEME_FADE_MS, changeTheme, supportsViewTransitions } from './themeChange'

describe('changeTheme', () => {
  beforeEach(() => {
    document.documentElement.dataset.motion = 'on'
  })

  afterEach(() => {
    document.documentElement.dataset.motion = ''
    document.documentElement.classList.remove('theme-lerp')
    vi.restoreAllMocks()
  })

  it('reports View Transitions support from the document', () => {
    const doc = document as unknown as { startViewTransition?: unknown }
    doc.startViewTransition = () => undefined
    expect(supportsViewTransitions()).toBe(true)
    delete doc.startViewTransition
    expect(supportsViewTransitions()).toBe(false)
  })

  it('wraps the paint+write into startViewTransition when available', () => {
    let calls = 0
    const doc = document as unknown as { startViewTransition: (cb: () => void) => void }
    let written = false
    doc.startViewTransition = (cb: () => void) => {
      calls += 1
      cb()
    }
    changeTheme(
      'light',
      () => {
        written = true
      },
      (theme) => {
        document.documentElement.dataset.theme = theme
      },
    )
    expect(calls).toBe(1)
    expect(written).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.classList.contains('theme-lerp')).toBe(false)
  })

  it('falls back to the colour-lerp window without View Transitions', () => {
    const doc = document as unknown as { startViewTransition?: unknown }
    delete doc.startViewTransition
    let written = false
    changeTheme(
      'dark',
      () => {
        written = true
      },
      (theme) => {
        expect(theme).toBe('dark')
      },
    )
    expect(written).toBe(true)
    expect(document.documentElement.classList.contains('theme-lerp')).toBe(true)
  })

  it('applies instantly when in-app motion is off', () => {
    document.documentElement.dataset.motion = 'off'
    let written = false
    let painted = 0
    changeTheme(
      'light',
      () => {
        written = true
      },
      () => {
        painted += 1
      },
    )
    expect(written).toBe(true)
    expect(painted).toBe(1)
    expect(document.documentElement.classList.contains('theme-lerp')).toBe(false)
  })

  it('keeps the lerp window just above the fade duration', () => {
    expect(THEME_FADE_MS).toBeGreaterThanOrEqual(280)
    expect(THEME_FADE_MS).toBeLessThanOrEqual(340)
  })
})
