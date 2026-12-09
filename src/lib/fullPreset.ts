import { useMixer } from '../store/useMixer'
import { STRIP_ORDER, BUS_ORDER } from '../data/defaults'
import type { StripId, BusId } from '../types'

/**
 * Full mixer preset as ONE file: every strip (fader, pan, mute/solo/mono,
 * FX, routing), buses, engine/recorder/AI settings, macros, VCA groups,
 * master EQ and even the saved presets. Scenes (ScenePanel) intentionally
 * stay file-per-scene; this is the "backup / move to another PC" format.
 *
 * The validator (audit-3 #3) checks the full nested structure — types,
 * ranges, FX, routing, devices, macros, version — and returns a NORMALIZED
 * file, so apply can never inject half-valid data into the store: a preset
 * applies entirely or not at all.
 */

export interface FullPresetFile {
  app: 'nexus-mixer'
  kind: 'full-preset'
  version: 1
  name: string
  savedAt: string
  /** Short human note shown on the preset shelf (optional, ignored on apply). */
  note?: string
  state: Record<string, unknown>
}

export function exportFullPreset(name: string, note?: string): FullPresetFile {
  const s = useMixer.getState()
  return {
    app: 'nexus-mixer',
    kind: 'full-preset',
    version: 1,
    name,
    savedAt: new Date().toISOString(),
    ...(note ? { note } : {}),
    state: {
      strips: s.strips,
      sourceCount: s.sourceCount,
      vacantSlots: s.vacantSlots,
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

// ---------------------------------------------------------------------------
// Validation primitives
// ---------------------------------------------------------------------------

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

function bad(message: string): never {
  throw new Error(`Повреждённый полный пресет: ${message}`)
}

function obj(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad(`${what} должен быть объектом`)
  return value as Record<string, unknown>
}

function bool(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') bad(`${what} должен быть boolean`)
  return value
}

function str(value: unknown, what: string): string {
  if (typeof value !== 'string') bad(`${what} должен быть строкой`)
  return value
}

function num(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) bad(`${what} должен быть числом`)
  return clamp(value as number, min, max)
}

function int(value: unknown, what: string, min: number, max: number): number {
  return Math.round(num(value, what, min, max))
}

function oneOf<T extends string>(value: unknown, what: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    bad(`${what}: недопустимое значение ${JSON.stringify(value)}`)
  }
  return value as T
}

function oneOfNum<T extends number>(value: unknown, what: string, allowed: readonly T[]): T {
  if (typeof value !== 'number' || !(allowed as readonly number[]).includes(value)) {
    bad(`${what}: недопустимое значение ${JSON.stringify(value)}`)
  }
  return value as T
}

function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) bad(`${what} должен быть массивом`)
  return value
}

function optional<T>(value: unknown, present: (v: unknown) => T, fallback: T): T {
  return value === undefined || value === null ? fallback : present(value)
}

const EQ_TYPES = ['peaking', 'lowshelf', 'highshelf', 'highpass', 'lowpass'] as const
const ENGINES = ['wasapi-shared', 'wasapi-exclusive', 'asio', 'wdm-ks'] as const
const AI_MODES = ['off', 'dsp', 'ai', 'hybrid'] as const
const CHUNK_MS = [40, 80, 120, 160, 240, 320] as const
const BUFFER_SIZES = [64, 128, 256, 512, 1024, 2048] as const
const RATES = [44100, 48000, 88200, 96000, 192000] as const
const CHANNELS = [2, 6, 8] as const
const FORMATS = ['wav', 'flac', 'mp3'] as const
const DEPTHS = [16, 24, 32] as const
const MACRO_ACTIONS = ['mute', 'route', 'preset', 'ai', 'gain', 'panic'] as const
const PRESET_CATEGORIES = ['voice', 'music', 'broadcast', 'fx', 'ai', 'custom'] as const

function validateEqBands(value: unknown, what: string): unknown[] {
  return array(value, what).map((band, index) => {
    const raw = obj(band, `${what}[${index}]`)
    return {
      id: str(raw.id, `${what}[${index}].id`),
      type: oneOf(raw.type, `${what}[${index}].type`, EQ_TYPES),
      freq: num(raw.freq, `${what}[${index}].freq`, 20, 20_000),
      gain: num(raw.gain, `${what}[${index}].gain`, -24, 24),
      q: num(raw.q, `${what}[${index}].q`, 0.1, 18),
      enabled: bool(raw.enabled, `${what}[${index}].enabled`),
    }
  })
}

function validateGate(value: unknown, what: string): Record<string, unknown> {
  const gate = obj(value, what)
  return {
    enabled: bool(gate.enabled, `${what}.enabled`),
    threshold: num(gate.threshold, `${what}.threshold`, -90, 0),
    attack: num(gate.attack, `${what}.attack`, 0.1, 100),
    hold: num(gate.hold, `${what}.hold`, 0, 500),
    release: num(gate.release, `${what}.release`, 5, 2000),
    range: num(gate.range, `${what}.range`, -90, 0),
  }
}

function validateCompressor(value: unknown, what: string): Record<string, unknown> {
  const compressor = obj(value, what)
  return {
    enabled: bool(compressor.enabled, `${what}.enabled`),
    threshold: num(compressor.threshold, `${what}.threshold`, -60, 0),
    ratio: num(compressor.ratio, `${what}.ratio`, 1, 20),
    attack: num(compressor.attack, `${what}.attack`, 0.1, 250),
    release: num(compressor.release, `${what}.release`, 5, 2000),
    makeup: num(compressor.makeup, `${what}.makeup`, 0, 24),
    knee: num(compressor.knee, `${what}.knee`, 0, 24),
  }
}

function validateDeEsser(value: unknown, what: string): Record<string, unknown> {
  const deesser = obj(value, what)
  return {
    enabled: bool(deesser.enabled, `${what}.enabled`),
    frequency: num(deesser.frequency, `${what}.frequency`, 2000, 12_000),
    threshold: num(deesser.threshold, `${what}.threshold`, -60, 0),
    amount: num(deesser.amount, `${what}.amount`, 0, 100),
  }
}

function validateSaturator(value: unknown, what: string): Record<string, unknown> {
  const saturator = obj(value, what)
  return {
    enabled: bool(saturator.enabled, `${what}.enabled`),
    drive: num(saturator.drive, `${what}.drive`, 0, 100),
    mix: num(saturator.mix, `${what}.mix`, 0, 100),
    tone: num(saturator.tone, `${what}.tone`, -100, 100),
  }
}

function validateStripFx(value: unknown, what: string): Record<string, unknown> {
  const fx = obj(value, what)
  return {
    gate: validateGate(fx.gate, `${what}.gate`),
    compressor: validateCompressor(fx.compressor, `${what}.compressor`),
    eq: validateEqBands(fx.eq, `${what}.eq`),
    deesser: validateDeEsser(fx.deesser, `${what}.deesser`),
    saturator: validateSaturator(fx.saturator, `${what}.saturator`),
  }
}

function validateBusFx(value: unknown, what: string): Record<string, unknown> {
  const fx = obj(value, what)
  const limiter = obj(fx.limiter, `${what}.limiter`)
  return {
    eq: validateEqBands(fx.eq, `${what}.eq`),
    limiter: {
      enabled: bool(limiter.enabled, `${what}.limiter.enabled`),
      ceiling: num(limiter.ceiling, `${what}.limiter.ceiling`, -12, 0),
      release: num(limiter.release, `${what}.limiter.release`, 5, 1000),
    },
    delayMs: num(fx.delayMs, `${what}.delayMs`, 0, 500),
    width: num(fx.width, `${what}.width`, 0, 200),
  }
}

function validateRouting(value: unknown, what: string): Record<string, unknown> {
  const routing = obj(value, what)
  const out: Record<string, unknown> = {}
  for (const busId of BUS_ORDER) {
    const route = routing[busId]
    if (route === undefined) continue
    const raw = obj(route, `${what}.${busId}`)
    out[busId] = {
      on: bool(raw.on, `${what}.${busId}.on`),
      levelDb: num(raw.levelDb, `${what}.${busId}.levelDb`, -60, 12),
    }
  }
  return out
}

const AI_FIELDS = [
  'enabled',
  'mode',
  'source',
  'local',
  'robot',
  'modelId',
  'pitch',
  'indexRate',
  'formant',
  'chunkMs',
  'extraContext',
  'crossfadeMs',
  'gpuIndex',
  'denoise',
  'mix',
  'gateDb',
] as const

/** Applies a complete AI block (audit-4 #4): every field must be present — a
 * partial object would otherwise replace the whole AI settings and lose the
 * rest. Preset-level AI stays partial via the same validator. */
function requireCompleteAi(ai: Record<string, unknown>, what: string): void {
  const missing = AI_FIELDS.filter((field) => ai[field] === undefined)
  if (missing.length > 0) bad(`${what}: нет полей ${missing.join(', ')}`)
}

function validateAi(value: unknown, what: string): Record<string, unknown> {
  // Partial validation: the top-level call site re-checks completeness, but
  // presets carry only the fields they override. Present fields are checked strictly.
  const ai = obj(value, what)
  const out: Record<string, unknown> = {}
  if (ai.enabled !== undefined) out.enabled = bool(ai.enabled, `${what}.enabled`)
  if (ai.mode !== undefined) out.mode = oneOf(ai.mode, `${what}.mode`, AI_MODES)
  if (ai.source !== undefined) out.source = oneOf(ai.source, `${what}.source`, STRIP_ORDER)
  if (ai.local !== undefined) out.local = bool(ai.local, `${what}.local`)
  if (ai.robot !== undefined) out.robot = bool(ai.robot, `${what}.robot`)
  if (ai.modelId !== undefined) out.modelId = str(ai.modelId, `${what}.modelId`)
  if (ai.pitch !== undefined) out.pitch = num(ai.pitch, `${what}.pitch`, -24, 24)
  if (ai.indexRate !== undefined) out.indexRate = num(ai.indexRate, `${what}.indexRate`, 0, 1)
  if (ai.formant !== undefined) out.formant = num(ai.formant, `${what}.formant`, -12, 12)
  if (ai.chunkMs !== undefined) out.chunkMs = oneOfNum(ai.chunkMs, `${what}.chunkMs`, CHUNK_MS)
  if (ai.extraContext !== undefined) out.extraContext = num(ai.extraContext, `${what}.extraContext`, 0, 4000)
  if (ai.crossfadeMs !== undefined) out.crossfadeMs = num(ai.crossfadeMs, `${what}.crossfadeMs`, 0, 500)
  if (ai.gpuIndex !== undefined) out.gpuIndex = int(ai.gpuIndex, `${what}.gpuIndex`, -1, 16)
  if (ai.denoise !== undefined) out.denoise = bool(ai.denoise, `${what}.denoise`)
  if (ai.mix !== undefined) out.mix = num(ai.mix, `${what}.mix`, 0, 100)
  if (ai.gateDb !== undefined) out.gateDb = num(ai.gateDb, `${what}.gateDb`, -90, 0)
  return out
}

function validateEngine(value: unknown, what: string): Record<string, unknown> {
  const engine = obj(value, what)
  return {
    api: oneOf(engine.api, `${what}.api`, ENGINES),
    sampleRate: oneOfNum(engine.sampleRate, `${what}.sampleRate`, RATES),
    bufferSize: oneOfNum(engine.bufferSize, `${what}.bufferSize`, BUFFER_SIZES),
    virtualChannels: oneOfNum(engine.virtualChannels, `${what}.virtualChannels`, CHANNELS),
    safetyMs: num(engine.safetyMs, `${what}.safetyMs`, 0, 500),
    clockMaster: oneOf(engine.clockMaster, `${what}.clockMaster`, BUS_ORDER),
    followDefaultDevices: bool(engine.followDefaultDevices, `${what}.followDefaultDevices`),
    runInTray: bool(engine.runInTray, `${what}.runInTray`),
    startWithWindows: bool(engine.startWithWindows, `${what}.startWithWindows`),
  }
}

function validateRecorder(value: unknown, what: string): Record<string, unknown> {
  const recorder = obj(value, what)
  return {
    enabled: bool(recorder.enabled, `${what}.enabled`),
    directory: str(recorder.directory, `${what}.directory`),
    format: oneOf(recorder.format, `${what}.format`, FORMATS),
    bitDepth: oneOfNum(recorder.bitDepth, `${what}.bitDepth`, DEPTHS),
    buses: array(recorder.buses, `${what}.buses`).map((bus, index) =>
      oneOf(bus, `${what}.buses[${index}]`, BUS_ORDER),
    ),
    splitMinutes: num(recorder.splitMinutes, `${what}.splitMinutes`, 0, 1440),
  }
}

function validateMacros(value: unknown, what: string): unknown[] {
  return array(value, what).map((macro, index) => {
    const raw = obj(macro, `${what}[${index}]`)
    const action = obj(raw.action, `${what}[${index}].action`)
    const type = oneOf(action.type, `${what}[${index}].action.type`, MACRO_ACTIONS)
    return {
      id: str(raw.id, `${what}[${index}].id`),
      label: str(raw.label, `${what}[${index}].label`),
      color: str(raw.color, `${what}[${index}].color`),
      shortcut: str(raw.shortcut, `${what}[${index}].shortcut`),
      momentary: bool(raw.momentary, `${what}[${index}].momentary`),
      action: {
        type,
        target: optional(action.target, (v) => oneOf(v, `${what}[${index}].action.target`, STRIP_ORDER), undefined),
        bus: optional(action.bus, (v) => oneOf(v, `${what}[${index}].action.bus`, BUS_ORDER), undefined),
        value: optional(
          action.value,
          (v) => (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' ? v : bad(`${what}[${index}].action.value`)),
          undefined as unknown as undefined,
        ),
      },
    }
  })
}

function validatePresets(value: unknown, what: string): unknown[] {
  return array(value, what).map((preset, index) => {
    const raw = obj(preset, `${what}[${index}]`)
    const fxRaw = obj(raw.fx, `${what}[${index}].fx`)
    const fx: Record<string, unknown> = {}
    if (fxRaw.gate !== undefined) fx.gate = validateGate(fxRaw.gate, `${what}[${index}].fx.gate`)
    if (fxRaw.compressor !== undefined) fx.compressor = validateCompressor(fxRaw.compressor, `${what}[${index}].fx.compressor`)
    if (fxRaw.deesser !== undefined) fx.deesser = validateDeEsser(fxRaw.deesser, `${what}[${index}].fx.deesser`)
    if (fxRaw.saturator !== undefined) fx.saturator = validateSaturator(fxRaw.saturator, `${what}[${index}].fx.saturator`)
    if (fxRaw.eq !== undefined) fx.eq = validateEqBands(fxRaw.eq, `${what}[${index}].fx.eq`)
    return {
      id: str(raw.id, `${what}[${index}].id`),
      name: str(raw.name, `${what}[${index}].name`),
      category: oneOf(raw.category, `${what}[${index}].category`, PRESET_CATEGORIES),
      description: str(raw.description, `${what}[${index}].description`),
      fx,
      ai: optional(raw.ai, (v) => validateAi(v, `${what}[${index}].ai`) as never, undefined),
      builtin: bool(raw.builtin, `${what}[${index}].builtin`),
    }
  })
}

function validateVcaGroups(value: unknown, what: string): unknown[] {
  return array(value, what).map((group, index) => {
    const raw = obj(group, `${what}[${index}]`)
    return {
      id: str(raw.id, `${what}[${index}].id`),
      name: str(raw.name, `${what}[${index}].name`),
      color: str(raw.color, `${what}[${index}].color`),
      strips: array(raw.strips, `${what}[${index}].strips`).map((sid, i) =>
        oneOf(sid, `${what}[${index}].strips[${i}]`, STRIP_ORDER),
      ),
      gainDb: num(raw.gainDb, `${what}[${index}].gainDb`, -60, 12),
      mute: bool(raw.mute, `${what}[${index}].mute`),
    }
  })
}

// ---------------------------------------------------------------------------
// Top-level validation → normalized file
// ---------------------------------------------------------------------------

export function validateFullPreset(value: unknown): FullPresetFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad('файл должен быть объектом')
  const file = value as Partial<FullPresetFile>
  if (file.app !== 'nexus-mixer' || file.kind !== 'full-preset') bad('это не файл полного пресета Nexus-Mixer')
  if (file.version !== 1) bad(`неподдерживаемая версия схемы: ${String(file.version)}`)
  const state = obj(file.state, 'state')

  const stripsIn = obj(state.strips, 'state.strips')
  // The full-preset contract (audit-4 #4): every channel must be present.
  // A file with strips: {} would otherwise pass validation and wipe hw1
  // (and the rest) from the store in one atomic write.
  for (const id of STRIP_ORDER) {
    if (stripsIn[id] === undefined) bad(`в пресете нет канала ${id}`)
  }
  const strips: Record<string, unknown> = {}
  for (const id of STRIP_ORDER) {
    const raw = stripsIn[id]
    if (raw === undefined) continue
    const strip = obj(raw, `strips.${id}`)
    strips[id] = {
      id,
      kind: oneOf(optional(strip.kind, (v) => oneOf(v, `strips.${id}.kind`, ['hardware', 'virtual'] as const), 'hardware' as const), `strips.${id}.kind`, ['hardware', 'virtual'] as const),
      name: str(strip.name, `strips.${id}.name`),
      deviceId: str(strip.deviceId, `strips.${id}.deviceId`),
      color: str(strip.color, `strips.${id}.color`),
      gainDb: num(strip.gainDb, `strips.${id}.gainDb`, -60, 12),
      pan: num(strip.pan, `strips.${id}.pan`, -1, 1),
      mute: bool(strip.mute, `strips.${id}.mute`),
      solo: bool(strip.solo, `strips.${id}.solo`),
      cue: bool(strip.cue, `strips.${id}.cue`),
      mono: bool(strip.mono, `strips.${id}.mono`),
      phase: bool(strip.phase, `strips.${id}.phase`),
      phantom: bool(strip.phantom, `strips.${id}.phantom`),
      voiceTiltDb: num(strip.voiceTiltDb, `strips.${id}.voiceTiltDb`, -20, 20),
      routing: validateRouting(strip.routing, `strips.${id}.routing`),
      fx: validateStripFx(strip.fx, `strips.${id}.fx`),
      aiPresetId: optional(strip.aiPresetId, (v) => (typeof v === 'string' ? v : bad(`strips.${id}.aiPresetId`)), null as unknown as string),
    }
  }
  for (const id of Object.keys(stripsIn)) {
    if (!(STRIP_ORDER as string[]).includes(id)) bad(`неизвестный канал ${id}`)
  }

  const busesIn = obj(state.buses, 'state.buses')
  // Same contract for buses (audit-4 #4).
  for (const id of BUS_ORDER) {
    if (busesIn[id] === undefined) bad(`в пресете нет шины ${id}`)
  }
  const buses: Record<string, unknown> = {}
  for (const id of BUS_ORDER) {
    const raw = busesIn[id]
    if (raw === undefined) continue
    const bus = obj(raw, `buses.${id}`)
    buses[id] = {
      id,
      kind: oneOf(optional(bus.kind, (v) => oneOf(v, `buses.${id}.kind`, ['physical', 'virtual'] as const), 'physical' as const), `buses.${id}.kind`, ['physical', 'virtual'] as const),
      name: str(bus.name, `buses.${id}.name`),
      // The output device is part of the full restore (audit-4 #3): the old
      // validator dropped it, so importing your own preset erased every
      // hardware output binding.
      deviceId: optional(bus.deviceId, (v) => str(v, `buses.${id}.deviceId`), ''),
      color: str(bus.color, `buses.${id}.color`),
      gainDb: num(bus.gainDb, `buses.${id}.gainDb`, -60, 12),
      mute: bool(bus.mute, `buses.${id}.mute`),
      mono: bool(bus.mono, `buses.${id}.mono`),
      dim: bool(bus.dim, `buses.${id}.dim`),
      fx: validateBusFx(bus.fx, `buses.${id}.fx`),
    }
  }
  for (const id of Object.keys(busesIn)) {
    if (!(BUS_ORDER as string[]).includes(id as BusId)) bad(`неизвестная шина ${id}`)
  }

  // Devices must be strings, and one endpoint can feed only one source: the
  // first claim wins, later duplicates are dropped instead of breaking WASAPI.
  const usedDevices = new Set<string>()
  for (const id of STRIP_ORDER) {
    const strip = strips[id] as Record<string, unknown> | undefined
    if (!strip) continue
    const device = strip.deviceId as string
    if (device && usedDevices.has(device)) strip.deviceId = ''
    else if (device) usedDevices.add(device)
  }

  const sourceCountRaw = state.sourceCount
  if (typeof sourceCountRaw !== 'number' || !Number.isInteger(sourceCountRaw)) bad('state.sourceCount должен быть целым числом')
  const sourceCount = clamp(sourceCountRaw, 1, STRIP_ORDER.length)

  const vacantSlots = optional(
    state.vacantSlots,
    (v) => array(v, 'state.vacantSlots').map((sid, index) => oneOf(sid, `state.vacantSlots[${index}]`, STRIP_ORDER)),
    [] as StripId[],
  ).filter((sid) => {
    // A hole that still owns a device in the same file is not vacant: the
    // device claim wins and the hole claim (and its hiding of a live source
    // from the UI) is dropped instead of applied.
    const strip = strips[sid] as Record<string, unknown> | undefined
    if (strip && typeof strip.deviceId === 'string' && strip.deviceId) return false
    return STRIP_ORDER.indexOf(sid) >= sourceCount || strips[sid] !== undefined
  })

  return {
    app: 'nexus-mixer',
    kind: 'full-preset',
    version: 1,
    name: str(file.name, 'name'),
    savedAt: str(file.savedAt, 'savedAt'),
    ...(file.note === undefined ? {} : { note: str(file.note, 'note') }),
    state: {
      strips,
      sourceCount,
      vacantSlots,
      buses,
      engine: optional(state.engine, (v) => validateEngine(v, 'state.engine'), undefined),
      recorder: optional(state.recorder, (v) => validateRecorder(v, 'state.recorder'), undefined),
      ai: optional(state.ai, (v) => {
        const ai = validateAi(v, 'state.ai')
        requireCompleteAi(ai, 'state.ai')
        return ai
      }, undefined),
      macros: optional(state.macros, (v) => validateMacros(v, 'state.macros'), undefined),
      vcaGroups: optional(state.vcaGroups, (v) => validateVcaGroups(v, 'state.vcaGroups'), undefined),
      presets: optional(state.presets, (v) => validatePresets(v, 'state.presets'), undefined),
      masterEq: optional(state.masterEq, (v) => validateEqBands(v, 'state.masterEq'), undefined),
      masterEqEnabled: optional(state.masterEqEnabled, (v) => bool(v, 'state.masterEqEnabled'), undefined),
      masterGainDb: optional(state.masterGainDb, (v) => num(v, 'state.masterGainDb', -60, 12), undefined),
    },
  } as FullPresetFile
}

/** Apply a validated file: one atomic store transaction, undo captures the rest. */
export function applyFullPreset(file: FullPresetFile): void {
  const validated = validateFullPreset(file)
  const s = useMixer.getState()
  // The preset brings its own mutes: the PANIC latch would otherwise fight
  // them (same rule as scene import).
  s.discardPanicLatch()
  s.applyMixerPatch(validated.state as never)
  // A held momentary macro keeps owning its fields: the preset must not
  // unmute the microphone while its mute key is down (audit-4 #5).
  s.reassertMomentary()
}
