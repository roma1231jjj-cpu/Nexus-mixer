/**
 * Scene Snapshots — save & load full mixer state (all strips, buses, FX, routing)
 */

import type { AiSettings, Bus, BusFx, EngineSettings, EqBand, Strip, StripFx, VcaGroup } from '../types'
import { STRIP_ORDER, BUS_ORDER } from '../data/defaults'
import type { MixerStore } from '../store/useMixer'
import { uid } from './format'

/* ──────────────────── types ──────────────────── */

export interface SceneSnapshot {
  id: string
  name: string
  /** ISO timestamp */
  savedAt: string
  strips: Record<string, {
    gainDb: number
    pan: number
    mute: boolean
    solo: boolean
    mono: boolean
    phase: boolean
    voiceTiltDb: number
    fx: StripFx
    routing: Record<string, { on: boolean; levelDb: number }>
    /** Optional for snapshots created before cue/phantom/preset capture. */
    cue?: boolean
    phantom?: boolean
    aiPresetId?: string | null
  }>
  buses: Record<string, { gainDb: number; mute: boolean; mono: boolean; dim: boolean; fx: BusFx }>
  /** Optional for snapshots created before the master section existed. */
  masterEq?: EqBand[]
  masterEqEnabled?: boolean
  masterGainDb?: number
  vcaGroups?: VcaGroup[]
  /** Optional for snapshots created before devices/names/engine were captured. */
  names?: { strips: Record<string, string>; buses: Record<string, string> }
  devices?: { strips: Record<string, string>; buses: Record<string, string> }
  engine?: EngineSettings
  ai?: AiSettings
}

export type SceneStore = SceneSnapshot[]

const STORAGE_KEY = 'nexus-mixer.scenes'

/* ──────────────────── capture ──────────────────── */

export function captureSnapshot(name: string, state: MixerStore): SceneSnapshot {
  const strips: SceneSnapshot['strips'] = {} as SceneSnapshot['strips']
  for (const id of STRIP_ORDER) {
    const s = state.strips[id]
    strips[id] = {
      gainDb: s.gainDb,
      pan: s.pan,
      mute: s.mute,
      solo: s.solo,
      mono: s.mono,
      phase: s.phase,
      voiceTiltDb: s.voiceTiltDb,
      fx: structuredClone(s.fx),
      routing: structuredClone(s.routing) as SceneSnapshot['strips'][string]['routing'],
      cue: s.cue,
      phantom: s.phantom,
      aiPresetId: s.aiPresetId,
    }
  }

  const buses: SceneSnapshot['buses'] = {} as SceneSnapshot['buses']
  for (const id of BUS_ORDER) {
    const b = state.buses[id]
    buses[id] = {
      gainDb: b.gainDb,
      mute: b.mute,
      mono: b.mono,
      dim: b.dim,
      fx: structuredClone(b.fx),
    }
  }

  const stripNames: Record<string, string> = {}
  const stripDevices: Record<string, string> = {}
  for (const id of STRIP_ORDER) {
    stripNames[id] = state.strips[id].name
    stripDevices[id] = state.strips[id].deviceId
  }
  const busNames: Record<string, string> = {}
  const busDevices: Record<string, string> = {}
  for (const id of BUS_ORDER) {
    busNames[id] = state.buses[id].name
    busDevices[id] = state.buses[id].deviceId
  }

  return {
    id: uid('scene'),
    name,
    savedAt: new Date().toISOString(),
    strips,
    buses,
    masterEq: structuredClone(state.masterEq),
    masterEqEnabled: state.masterEqEnabled,
    masterGainDb: state.masterGainDb,
    vcaGroups: structuredClone(state.vcaGroups),
    names: { strips: stripNames, buses: busNames },
    devices: { strips: stripDevices, buses: busDevices },
    engine: structuredClone(state.engine),
    ai: structuredClone(state.ai),
  }
}

/* ───────────────────── validation ──────────────────── */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const isRouting = (value: unknown): boolean => {
  if (!isRecord(value)) return false
  return Object.values(value).every(
    (route) => isRecord(route) && typeof route.on === 'boolean' && isFiniteNumber(route.levelDb),
  )
}

// Deep FX checks (audit-4 #15): the audit pass only verified the fx object
// node — `fx.eq: null` slipped through and a component later crashed. Every
// nested block must carry its full field set with the right primitive types.
const EQ_TYPES = new Set(['peaking', 'lowshelf', 'highshelf', 'highpass', 'lowpass'])

const numericFields = (value: Record<string, unknown>, fields: string[]): boolean =>
  fields.every((field) => isFiniteNumber(value[field]))

const isEqBands = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every(
    (band) =>
      isRecord(band) &&
      typeof band.id === 'string' &&
      typeof band.type === 'string' &&
      EQ_TYPES.has(band.type as string) &&
      isFiniteNumber(band.freq) &&
      isFiniteNumber(band.gain) &&
      isFiniteNumber(band.q) &&
      typeof band.enabled === 'boolean',
  )

const isStripFx = (value: unknown): boolean =>
  isRecord(value) &&
  isRecord(value.gate) &&
  typeof value.gate.enabled === 'boolean' &&
  numericFields(value.gate, ['threshold', 'attack', 'hold', 'release', 'range']) &&
  isRecord(value.compressor) &&
  typeof value.compressor.enabled === 'boolean' &&
  numericFields(value.compressor, ['threshold', 'ratio', 'attack', 'release', 'makeup', 'knee']) &&
  isEqBands(value.eq) &&
  isRecord(value.deesser) &&
  numericFields(value.deesser, ['frequency', 'threshold', 'amount']) &&
  isRecord(value.saturator) &&
  numericFields(value.saturator, ['drive', 'mix', 'tone'])

const isBusFx = (value: unknown): boolean =>
  isRecord(value) &&
  isEqBands(value.eq) &&
  isRecord(value.limiter) &&
  typeof value.limiter.enabled === 'boolean' &&
  isFiniteNumber(value.limiter.ceiling) &&
  isFiniteNumber(value.limiter.release) &&
  isFiniteNumber(value.delayMs) &&
  isFiniteNumber(value.width)

const isStripEntry = (value: unknown): boolean =>
  isRecord(value) &&
  isStripFx(value.fx) &&
  isFiniteNumber(value.gainDb) &&
  isFiniteNumber(value.pan) &&
  typeof value.mute === 'boolean' &&
  typeof value.solo === 'boolean' &&
  typeof value.mono === 'boolean' &&
  typeof value.phase === 'boolean' &&
  isFiniteNumber(value.voiceTiltDb) &&
  isRecord(value.fx) &&
  isRouting(value.routing)

const isBusEntry = (value: unknown): boolean =>
  isRecord(value) &&
  isBusFx(value.fx) &&
  isFiniteNumber(value.gainDb) &&
  typeof value.mute === 'boolean' &&
  typeof value.mono === 'boolean' &&
  typeof value.dim === 'boolean'

/**
 * Accepts only a structurally complete snapshot: every captured strip and bus
 * must carry its full numeric/boolean field set. Half-written JSON throws here
 * instead of surviving an import and blowing up later, mid-apply.
 */
export function validateSceneSnapshot(value: unknown): SceneSnapshot {
  if (!isRecord(value)) throw new Error('scene is not an object')
  if (!isRecord(value.strips) || !isRecord(value.buses)) throw new Error('scene lacks strips/buses')
  if (typeof value.name !== 'string') throw new Error('scene lacks a name')
  const strips = Object.values(value.strips)
  const buses = Object.values(value.buses)
  if (!strips.some(isStripEntry) && !buses.some(isBusEntry)) {
    throw new Error('scene has no valid strip or bus')
  }
  if (!strips.every(isStripEntry)) throw new Error('scene has a broken strip')
  if (!buses.every(isBusEntry)) throw new Error('scene has a broken bus')
  return {
    id: typeof value.id === 'string' && value.id ? value.id : uid('scene'),
    name: value.name,
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : new Date().toISOString(),
    strips: value.strips as SceneSnapshot['strips'],
    buses: value.buses as SceneSnapshot['buses'],
    masterEq: isRecord(value.masterEq) ? (value.masterEq as unknown as SceneSnapshot['masterEq']) : undefined,
    masterEqEnabled: typeof value.masterEqEnabled === 'boolean' ? value.masterEqEnabled : undefined,
    masterGainDb: isFiniteNumber(value.masterGainDb) ? value.masterGainDb : undefined,
    vcaGroups: Array.isArray(value.vcaGroups) ? (value.vcaGroups as SceneSnapshot['vcaGroups']) : undefined,
    names: isRecord(value.names) ? (value.names as SceneSnapshot['names']) : undefined,
    devices: isRecord(value.devices) ? (value.devices as SceneSnapshot['devices']) : undefined,
    engine: isRecord(value.engine) ? (value.engine as unknown as SceneSnapshot['engine']) : undefined,
    ai: isRecord(value.ai) ? (value.ai as unknown as SceneSnapshot['ai']) : undefined,
  }
}

/* ──────────────────── apply ──────────────────── */

export function applySnapshot(
  snapshot: SceneSnapshot,
  ctx: {
    setStrip: (id: string, patch: Partial<Strip>) => void
    setStripFx: (id: string, patch: Partial<StripFx>) => void
    setBus: (id: string, patch: Partial<Bus>) => void
    setBusFx: (id: string, patch: Partial<BusFx>) => void
    setBusEqBand: (id: string, bandId: string, patch: Record<string, unknown>) => void
    setStripEqBand: (id: string, bandId: string, patch: Record<string, unknown>) => void
    toggleRoute: (id: string, bus: string) => void
    setRoute: (id: string, bus: string, patch: { on: boolean; levelDb: number }) => void
    setMasterEqBand: (bandId: string, patch: Partial<EqBand>) => void
    setMasterEqEnabled: (enabled: boolean) => void
    setMasterGainDb: (gainDb: number) => void
    setVcaGroups: (groups: VcaGroup[]) => void
    setEngine: (patch: Partial<EngineSettings>) => void
    setAi: (patch: Partial<AiSettings>) => void
    /**
     * PANIC latch access. A scene says "make it sound like THIS": a latched
     * PANIC must not keep owning the mutes and silently swallowing the
     * scene's mute fields, so applySnapshot breaks the latch first.
     */
    panic?: { latched: () => boolean; discard: () => void }
  },
): string[] {
  const details: string[] = []

  if (ctx.panic?.latched()) ctx.panic.discard()

  for (const id of STRIP_ORDER) {
    const data = snapshot.strips[id]
    if (!data) continue
    const patch: Partial<Strip> = {
      gainDb: data.gainDb,
      pan: data.pan,
      mute: data.mute,
      solo: data.solo,
      mono: data.mono,
      phase: data.phase,
      voiceTiltDb: data.voiceTiltDb,
    }
    if (typeof data.cue === 'boolean') patch.cue = data.cue
    if (typeof data.phantom === 'boolean') patch.phantom = data.phantom
    if (snapshot.names?.strips[id]) patch.name = snapshot.names.strips[id]
    if (snapshot.devices?.strips[id] !== undefined) patch.deviceId = snapshot.devices.strips[id]
    if ('aiPresetId' in data) {
      patch.aiPresetId = typeof data.aiPresetId === 'string' ? data.aiPresetId : null
    }
    ctx.setStrip(id, patch)
    ctx.setStripFx(id, structuredClone(data.fx) as StripFx)

    // Restore routing
    for (const [busId, route] of Object.entries(data.routing)) {
      ctx.setRoute(id, busId, { on: route.on, levelDb: route.levelDb })
    }

    details.push(`${id}: restored`)
  }

  if (snapshot.masterEq) {
    for (const band of snapshot.masterEq) {
      ctx.setMasterEqBand(band.id, band)
    }
    if (typeof snapshot.masterEqEnabled === 'boolean') ctx.setMasterEqEnabled(snapshot.masterEqEnabled)
    if (typeof snapshot.masterGainDb === 'number') ctx.setMasterGainDb(snapshot.masterGainDb)
  }
  if (snapshot.vcaGroups) ctx.setVcaGroups(structuredClone(snapshot.vcaGroups))
  if (snapshot.engine) ctx.setEngine(structuredClone(snapshot.engine))
  if (snapshot.ai) ctx.setAi(structuredClone(snapshot.ai))

  for (const id of BUS_ORDER) {
    const data = snapshot.buses[id]
    if (!data) continue
    ctx.setBus(id, {
      gainDb: data.gainDb,
      mute: data.mute,
      mono: data.mono,
      dim: data.dim,
      ...(snapshot.names?.buses[id] ? { name: snapshot.names.buses[id] } : {}),
      ...(snapshot.devices?.buses[id] !== undefined ? { deviceId: snapshot.devices.buses[id] } : {}),
    })
    ctx.setBusFx(id, structuredClone(data.fx) as BusFx)
    details.push(`${id}: restored`)
  }

  return details
}

/* ───────────────────── storage ──────────────────── */

export function loadScenes(): SceneStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as SceneStore) : []
  } catch { return [] }
}

/**
 * A scene read back from localStorage is untrusted data: a half-written or
 * ancient entry must not reach applySnapshot and crash the console mid-apply.
 * Broken entries are dropped and the cleaned list is written back once.
 */
export function loadValidScenes(): SceneStore {
  const raw = loadScenes()
  const valid: SceneStore = []
  for (const scene of raw) {
    try {
      valid.push(validateSceneSnapshot(scene))
    } catch { /* a broken entry is silently dropped */ }
  }
  if (valid.length !== raw.length) saveScenes(valid)
  return valid
}

/** Returns false when the browser refused to store the scene list. */
export function saveScenes(scenes: SceneStore): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(scenes))
    return true
  } catch {
    return false
  }
}

export function deleteScene(scenes: SceneStore, id: string): SceneStore {
  return scenes.filter((s) => s.id !== id)
}