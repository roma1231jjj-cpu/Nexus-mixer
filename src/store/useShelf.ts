import { create } from 'zustand'
import { engineBridge } from '../lib/engineBridge'

/**
 * Preset shelf: named full-mixer snapshots on disk (Documents/Nexus-Mixer/
 * Presets), same `full-preset` JSON as the manual file export/import, so a
 * shelf entry can be saved back to a file and an imported file can join the
 * shelf without any conversion.
 */
export interface ShelfEntry {
  stem: string
  name: string
  note: string
  savedAt: string
}

interface ShelfState {
  entries: ShelfEntry[]
  dir: string
  /** Empty in the browser build (no Tauri), filled by `refresh()`. */
  refresh: () => Promise<void>
  save: (
    name: string,
    payload: string,
    overwrite?: boolean,
  ) => Promise<{ ok: boolean; error: string | null }>
  load: (stem: string) => Promise<{ ok: boolean; payload: string | null; error: string | null }>
  rename: (stem: string, name: string) => Promise<{ ok: boolean; error: string | null }>
  remove: (stem: string) => Promise<{ ok: boolean; error: string | null }>
}


export const useShelf = create<ShelfState>((set) => ({
  entries: [],
  dir: '',
  refresh: async () => {
    const list = await engineBridge.callResult<ShelfEntry[]>('shelf_list')
    const dir = await engineBridge.callResult<string>('shelf_dir')
    set({
      entries: list.ok && Array.isArray(list.value) ? list.value : [],
      dir: dir.ok && typeof dir.value === 'string' ? dir.value : '',
    })
  },
  save: async (name, payload, overwrite = false) => {
    const result = await engineBridge.callResult<string>('shelf_save', { name, payload, overwrite })
    if (!result.ok) return { ok: false, error: result.error }
    await useShelf.getState().refresh()
    return { ok: true, error: null }
  },
  load: async (stem) => {
    const result = await engineBridge.callResult<string>('shelf_load', { stem })
    return result.ok
      ? { ok: true, payload: result.value, error: null }
      : { ok: false, payload: null, error: result.error }
  },
  rename: async (stem, name) => {
    const result = await engineBridge.callResult<null>('shelf_rename', { from: stem, to: name })
    if (!result.ok) return { ok: false, error: result.error }
    await useShelf.getState().refresh()
    return { ok: true, error: null }
  },
  remove: async (stem) => {
    const result = await engineBridge.callResult<null>('shelf_delete', { stem })
    if (!result.ok) return { ok: false, error: result.error }
    await useShelf.getState().refresh()
    return { ok: true, error: null }
  },
}))
