import type { StateStorage } from 'zustand/middleware'

/**
 * Coalesces persistent state writes. Zustand-persist calls setItem on every
 * store update, which during a fader drag is ~60 writes/sec of a ~50 KB JSON blob.
 * This keeps the in-memory write synchronous and defers the localStorage write by
 * `delay` ms after the last change, flushing on page hide/unload so a quick
 * close never loses the last edits.
 */
export function createDebouncedStorage(base: StateStorage, delay = 350): StateStorage {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: string | null = null
  let pendingKey: string | null = null

  const flush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    const key = pendingKey
    if (key !== null) {
      const value = pending ?? ''
      pendingKey = null
      pending = null
      void base.setItem(key, value)
    }
  }

  const schedule = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, delay)
  }

  const storage: StateStorage = {
    getItem: (name) => base.getItem(name),
    setItem: (name, value) => {
      pendingKey = name
      pending = value
      schedule()
    },
    removeItem: (name) => {
      if (pendingKey === name) {
        pendingKey = null
        pending = null
        if (timer) clearTimeout(timer)
        timer = null
      }
      base.removeItem(name)
    },
  }

  const flushNow = () => flush()
  if (typeof window !== 'undefined') {
    window.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushNow()
    })
    window.addEventListener('pagehide', flushNow)
    window.addEventListener('beforeunload', flushNow)
  }

  return storage
}