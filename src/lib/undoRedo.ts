/**
 * Undo / Redo — history for every mixer parameter the user can touch.
 *
 * The first version only remembered channel and bus FX, so Ctrl+Z after moving
 * a fader (or muting a channel, or editing the master EQ) did nothing or jumped
 * to an unrelated FX state. The snapshot now covers faders, pan, mute, solo,
 * routing, names, FX, bus state, master EQ/gain and VCA groups.
 */

import { useCallback, useRef, useState } from 'react'
import type {
  AiSettings,
  Bus,
  BusFx,
  EngineSettings,
  EqBand,
  Macro,
  Preset,
  RecorderSettings,
  Strip,
  StripFx,
  StripId,
  VcaGroup,
} from '../types'
import { BUS_ORDER, STRIP_ORDER } from '../data/defaults'
import type { MixerStore } from '../store/useMixer'

export interface StripSnapshot {
  name: string
  /** Endpoint binding: undo of a removal must bring the device back. */
  deviceId: string
  color: string
  gainDb: number
  pan: number
  mute: boolean
  solo: boolean
  mono: boolean
  phase: boolean
  voiceTiltDb: number
  cue: boolean
  phantom: boolean
  aiPresetId: string | null
  fx: StripFx
  routing: Record<string, { on: boolean; levelDb: number }>
}

export interface BusSnapshot {
  /** Endpoint binding (audit-4 #16): undo must restore the output device. */
  deviceId: string
  gainDb: number
  mute: boolean
  mono: boolean
  dim: boolean
  fx: BusFx
}

export interface MixerSnapshotState {
  strips: Record<string, StripSnapshot>
  buses: Record<string, BusSnapshot>
  masterEq: EqBand[]
  masterEqEnabled: boolean
  masterGainDb: number
  vcaGroups: VcaGroup[]
  /** Global AI settings (audit-3 #4): an undo must restore the voice stage. */
  ai?: AiSettings
  /** Engine/recorder configuration (not live status). */
  engine?: EngineSettings
  recorder?: RecorderSettings
  macros?: Macro[]
  presets?: Preset[]
  /**
   * Visible-source count. An undo after `removeSource` must bring the removed
   * source back into view, not just restore its (hidden) strip config.
   */
  sourceCount?: number
  /** Blank holes left by source removals (audit-4 #2): undo of a removal
   * must clear them, otherwise the next add overwrites the restored channel. */
  vacantSlots?: StripId[]
}

/** Kept as an alias so existing imports keep working. */
export type FxSnapshot = MixerSnapshotState

export interface UndoRedoStore {
  past: MixerSnapshotState[]
  future: MixerSnapshotState[]
}

const MAX_HISTORY = 50

type MixerSource = {
  strips: Record<string, Strip>
  buses: Record<string, Bus>
  masterEq: EqBand[]
  masterEqEnabled: boolean
  masterGainDb: number
  vcaGroups: VcaGroup[]
  ai?: AiSettings
  engine?: EngineSettings
  recorder?: RecorderSettings
  macros?: Macro[]
  presets?: Preset[]
  sourceCount?: number
  vacantSlots?: readonly StripId[]
}

export function captureMixer(state: MixerSource): MixerSnapshotState {
  const strips: Record<string, StripSnapshot> = {}
  for (const id of STRIP_ORDER) {
    const strip = state.strips[id]
    if (!strip) continue
    strips[id] = {
      name: strip.name,
      deviceId: strip.deviceId,
      color: strip.color,
      gainDb: strip.gainDb,
      pan: strip.pan,
      mute: strip.mute,
      solo: strip.solo,
      cue: strip.cue,
      mono: strip.mono,
      phase: strip.phase,
      phantom: strip.phantom,
      voiceTiltDb: strip.voiceTiltDb,
      aiPresetId: strip.aiPresetId,
      fx: structuredClone(strip.fx) as StripFx,
      routing: structuredClone(strip.routing) as StripSnapshot['routing'],
    }
  }
  const buses: Record<string, BusSnapshot> = {}
  for (const id of BUS_ORDER) {
    const bus = state.buses[id]
    if (!bus) continue
    buses[id] = {
      deviceId: bus.deviceId,
      gainDb: bus.gainDb,
      mute: bus.mute,
      mono: bus.mono,
      dim: bus.dim,
      fx: structuredClone(bus.fx) as BusFx,
    }
  }
  return {
    strips,
    buses,
    masterEq: structuredClone(state.masterEq),
    masterEqEnabled: state.masterEqEnabled,
    masterGainDb: state.masterGainDb,
    vcaGroups: structuredClone(state.vcaGroups),
    ...(state.ai ? { ai: structuredClone(state.ai) } : {}),
    ...(state.engine ? { engine: structuredClone(state.engine) } : {}),
    ...(state.recorder ? { recorder: structuredClone(state.recorder) } : {}),
    ...(state.macros ? { macros: structuredClone(state.macros) } : {}),
    ...(state.presets ? { presets: structuredClone(state.presets) } : {}),
    ...(typeof state.sourceCount === 'number' ? { sourceCount: state.sourceCount } : {}),
    ...(Array.isArray(state.vacantSlots) ? { vacantSlots: [...state.vacantSlots] } : {}),
  }
}

/**
 * Restore a snapshot through the store actions. Exported for tests and reuse
 * by the undo hook; the store's applying-guard in the hook keeps the restore
 * itself out of the history.
 */
export function applyMixerSnapshot(snapshot: MixerSnapshotState, state: MixerStore): void {
  for (const [id, data] of Object.entries(snapshot.strips)) {
    const stripId = id as Parameters<typeof state.setStrip>[0]
    state.setStrip(stripId, {
      name: data.name,
      deviceId: data.deviceId,
      color: data.color,
      gainDb: data.gainDb,
      pan: data.pan,
      mute: data.mute,
      solo: data.solo,
      mono: data.mono,
      phase: data.phase,
      cue: data.cue,
      phantom: data.phantom,
      voiceTiltDb: data.voiceTiltDb,
      aiPresetId: data.aiPresetId,
    })
    state.setStripFx(stripId, structuredClone(data.fx) as never)
    for (const [busId, route] of Object.entries(data.routing)) {
      state.setRoute(stripId, busId as Parameters<typeof state.setRoute>[1], {
        on: route.on,
        levelDb: route.levelDb,
      })
    }
  }
  for (const [id, data] of Object.entries(snapshot.buses)) {
    const busId = id as Parameters<typeof state.setBus>[0]
    state.setBus(busId, {
      deviceId: data.deviceId,
      gainDb: data.gainDb,
      mute: data.mute,
      mono: data.mono,
      dim: data.dim,
    })
    state.setBusFx(busId, structuredClone(data.fx) as never)
  }
  for (const band of snapshot.masterEq) {
    state.setMasterEqBand(band.id, band)
  }
  state.setMasterEqEnabled(snapshot.masterEqEnabled)
  state.setMasterGainDb(snapshot.masterGainDb)
  state.setVcaGroups(structuredClone(snapshot.vcaGroups) as never)
  if (snapshot.ai) state.setAi(structuredClone(snapshot.ai) as never)
  if (snapshot.engine) state.setEngine(structuredClone(snapshot.engine) as never)
  if (snapshot.recorder) state.setRecorder(structuredClone(snapshot.recorder) as never)
  if (snapshot.macros) state.setMacros(structuredClone(snapshot.macros) as never)
  if (snapshot.presets) state.setPresets(structuredClone(snapshot.presets) as never)
  if (typeof snapshot.sourceCount === 'number') {
    state.setSourceCount(snapshot.sourceCount)
  }
  if (snapshot.vacantSlots) {
    state.setVacantSlots([...snapshot.vacantSlots])
  }
}

/**
 * Fingerprint of everything undo covers. Kept for callers that need a stable
 * deep-compare (applySnapshot bookkeeping); the hot subscribe path now uses a
 * reference comparison instead of this.
 */
export function mixerFingerprint(state: MixerSource): string {
  return JSON.stringify(captureMixer(state))
}
export function useUndoRedo() {
  const stack = useRef<UndoRedoStore>({ past: [], future: [] })
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)

  const updateFlags = useCallback(() => {
    setCanUndo(stack.current.past.length > 0)
    setCanRedo(stack.current.future.length > 0)
  }, [])

  const clone = (snapshot: MixerSnapshotState): MixerSnapshotState =>
    structuredClone(snapshot) as MixerSnapshotState

  const capture = useCallback(
    (snapshot: MixerSnapshotState) => {
      const { past, future } = stack.current
      const current = past[past.length - 1]
      if (current && JSON.stringify(current) === JSON.stringify(snapshot)) return
      past.push(clone(snapshot))
      if (past.length > MAX_HISTORY) past.shift()
      future.length = 0
      updateFlags()
    },
    [updateFlags]
  )

  const undo = useCallback(
    (current: MixerSnapshotState): MixerSnapshotState | null => {
      const { past, future } = stack.current
      if (past.length === 0) return null
      const previous = past.pop()!
      future.push(clone(current))
      updateFlags()
      return previous
    },
    [updateFlags]
  )

  const redo = useCallback(
    (current: MixerSnapshotState): MixerSnapshotState | null => {
      const { past, future } = stack.current
      if (future.length === 0) return null
      const next = future.pop()!
      past.push(clone(current))
      updateFlags()
      return next
    },
    [updateFlags]
  )

  const reset = useCallback(() => {
    stack.current = { past: [], future: [] }
    updateFlags()
  }, [updateFlags])

  return { capture, undo, redo, canUndo, canRedo, reset }
}
