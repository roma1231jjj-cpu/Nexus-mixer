import { useMixer } from '../store/useMixer'
import { STRIP_ORDER, BUS_ORDER } from '../data/defaults'
import type { StripId, BusId } from '../types'

/**
 * Full mixer preset as ONE file: every strip (fader, pan, mute/solo/mono,
 * FX, routing), buses, engine/recorder/AI settings, macros, VCA groups,
 * master EQ and even the saved presets. Scenes (ScenePanel) intentionally
 * stay file-per-scene; this is the "backup / move to another PC" format.
 */

export interface FullPresetFile {
  app: 'nexus-mixer'
  kind: 'full-preset'
  version: 1
  name: string
  savedAt: string
  state: Record<string, unknown>
}

export function exportFullPreset(name: string): FullPresetFile {
  const s = useMixer.getState()
  return {
    app: 'nexus-mixer',
    kind: 'full-preset',
    version: 1,
    name,
    savedAt: new Date().toISOString(),
    state: {
      strips: s.strips,
      sourceCount: s.sourceCount,
      buses: s.buses,
      engine: s.engine,
      recorder: s.recorder,
      ai: s.ai,
      macros: s.macros,
      vcaGroups: s.vcaGroups,
      masterEq: s.masterEq,
      masterEqEnabled: s.masterEqEnabled,
      masterGainDb: s.masterGainDb,
      presets: s.presets,
    },
  }
}

export function validateFullPreset(value: unknown): FullPresetFile {
  if (!value || typeof value !== 'object') throw new Error('bad file')
  const file = value as Partial<FullPresetFile>
  if (file.app !== 'nexus-mixer' || file.kind !== 'full-preset' || file.version !== 1) {
    throw new Error('wrong kind')
  }
  const state = file.state as Record<string, unknown> | undefined
  if (!state || typeof state !== 'object') throw new Error('no state')
  const strips = state.strips as Record<string, unknown> | undefined
  if (!strips || typeof strips !== 'object') throw new Error('no strips')
  for (const id of Object.keys(strips)) {
    if (!(STRIP_ORDER as string[]).includes(id)) throw new Error(`unknown strip ${id}`)
  }
  const buses = state.buses as Record<string, unknown> | undefined
  if (!buses || typeof buses !== 'object') throw new Error('no buses')
  for (const id of Object.keys(buses)) {
    if (!(BUS_ORDER as string[]).includes(id as BusId)) throw new Error(`unknown bus ${id}`)
  }
  return file as FullPresetFile
}

/** Apply a validated file. Undo captures the pre-change state automatically. */
export function applyFullPreset(file: FullPresetFile): void {
  const s = useMixer.getState()
  const state = file.state
  const strips = state.strips as Record<string, Record<string, unknown>>

  for (const id of STRIP_ORDER) {
    const data = strips[id]
    if (!data) continue
    const { fx, routing, ...patch } = data as never as {
      fx?: unknown
      routing?: Record<string, { on: boolean; levelDb: number }>
    } & Record<string, unknown>
    delete (patch as Record<string, unknown>).id
    s.setStrip(id, patch as never)
    if (fx && typeof fx === 'object') s.setStripFx(id, structuredClone(fx) as never)
    if (routing) {
      for (const [busId, route] of Object.entries(routing)) {
        if (route && typeof route.on === 'boolean') {
          s.setRoute(id, busId as BusId, { on: route.on, levelDb: route.levelDb ?? 0 })
        }
      }
    }
  }

  const buses = state.buses as Record<string, Record<string, unknown>>
  for (const id of BUS_ORDER) {
    const data = buses[id]
    if (!data) continue
    const { fx, ...patch } = data as never as { fx?: unknown } & Record<string, unknown>
    s.setBus(id, patch as never)
    if (fx && typeof fx === 'object') s.setBusFx(id, structuredClone(fx) as never)
  }

  if (state.engine && typeof state.engine === 'object') s.setEngine(state.engine as never)
  if (state.recorder && typeof state.recorder === 'object') s.setRecorder(state.recorder as never)
  if (state.ai && typeof state.ai === 'object') s.setAi(state.ai as never)
  if (Array.isArray(state.macros)) s.setMacros(state.macros as never)
  if (Array.isArray(state.vcaGroups)) s.setVcaGroups(state.vcaGroups as never)
  if (Array.isArray(state.presets)) s.setPresets(state.presets as never)
  if (Array.isArray(state.masterEq)) {
    // Bulk master EQ: replace wholesale, then restore the enabled flag.
    s.setMasterEq(state.masterEq as never)
  }
  if (typeof state.masterEqEnabled === 'boolean') s.setMasterEqEnabled(state.masterEqEnabled)
  if (typeof state.masterGainDb === 'number') s.setMasterGainDb(state.masterGainDb)
  if (typeof state.sourceCount === 'number') s.setSourceCount(state.sourceCount)
}

export function stripIdOf(id: string): StripId {
  return id as StripId
}
