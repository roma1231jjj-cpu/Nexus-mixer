import { beforeEach, describe, expect, it } from 'vitest'
import { useMixer } from '../store/useMixer'
import { applyFullPreset, exportFullPreset, validateFullPreset } from './fullPreset'

const state = () => useMixer.getState()

beforeEach(() => {
  localStorage.clear()
  state().resetAll()
})

describe('full preset file', () => {
  it('round-trips a full mixer state through export → mutate → import', () => {
    state().setStrip('hw2', { gainDb: -7.5, mute: true, pan: 0.4 })
    const file = validateFullPreset(exportFullPreset('test'))
    expect(file.kind).toBe('full-preset')

    // Diverge the mixer after the export.
    state().setStrip('hw2', { gainDb: 3, mute: false, pan: 0 })
    const added = state().addSource('in:test', 'Лишний')
    expect(added).not.toBeNull()

    applyFullPreset(file)

    const hw2 = state().strips.hw2
    expect(hw2.gainDb).toBe(-7.5)
    expect(hw2.mute).toBe(true)
    expect(hw2.pan).toBeCloseTo(0.4)
    expect(state().sourceCount).toBe(5)
  })

  it('rejects foreign JSON', () => {
    expect(() => validateFullPreset({ hello: 1 })).toThrow()
    expect(() => validateFullPreset(JSON.parse('null'))).toThrow()
  })
})

describe('full preset deep validation (audit-3 #3)', () => {
  const baseFile = (): Record<string, unknown> => JSON.parse(JSON.stringify(exportFullPreset('test')))

  it('rejects wrong-typed strip fields instead of injecting them', () => {
    const file = baseFile()
    ;(file.state as Record<string, unknown>).strips = {
      ...(file.state as Record<string, unknown>).strips as object,
      hw1: { ...((file.state as Record<string, unknown>).strips as Record<string, object>).hw1, gainDb: 'bad' },
    }
    expect(() => validateFullPreset(file)).toThrow()
  })

  it('rejects a macro without an action', () => {
    const file = baseFile()
    ;(file.state as Record<string, unknown>).macros = [{ id: 'm1', label: 'X' }]
    expect(() => validateFullPreset(file)).toThrow()
  })

  it('rejects broken FX, routing and engine blocks', () => {
    const file = baseFile()
    const state = file.state as Record<string, unknown>
    const strips = state.strips as Record<string, Record<string, unknown>>
    strips.hw1.fx = { gate: { enabled: 'yes' } }
    expect(() => validateFullPreset(file)).toThrow()

    const file2 = baseFile()
    ;((file2.state as Record<string, unknown>).strips as Record<string, Record<string, unknown>>).hw2.routing = {
      A1: { on: true, levelDb: 'loud' },
    }
    expect(() => validateFullPreset(file2)).toThrow()

    const file3 = baseFile()
    ;(file3.state as Record<string, unknown>).engine = { api: 'magic-api' }
    expect(() => validateFullPreset(file3)).toThrow()

    const file4 = baseFile()
    ;(file4.state as Record<string, unknown>).ai = { pitch: 'high' }
    expect(() => validateFullPreset(file4)).toThrow()
  })

  it('rejects an unknown schema version', () => {
    const file = baseFile()
    file.version = 99
    expect(() => validateFullPreset(file)).toThrow()
  })

  it('applies entirely or not at all', () => {
    state().setStrip('hw2', { gainDb: -5, mute: true })
    const broken = baseFile()
    ;((broken.state as Record<string, unknown>).strips as Record<string, Record<string, unknown>>).hw1 = {
      gainDb: 999,
    }
    expect(() => applyFullPreset(broken as never)).toThrow()
    // Nothing changed: the failed import must not half-apply.
    expect(state().strips.hw2.gainDb).toBe(-5)
    expect(state().strips.hw2.mute).toBe(true)
  })

  it('clamps out-of-range numbers instead of rejecting hand-tuned files', () => {
    const file = baseFile()
    const strips = (file.state as Record<string, unknown>).strips as Record<string, Record<string, unknown>>
    strips.hw1.gainDb = 30
    const validated = validateFullPreset(file)
    expect((validated.state.strips as Record<string, Record<string, unknown>>).hw1.gainDb).toBe(12)
  })

  it('drops duplicate device claims and keeps the first', () => {
    const file = baseFile()
    const strips = (file.state as Record<string, unknown>).strips as Record<string, Record<string, unknown>>
    strips.hw1.deviceId = 'in:x'
    strips.hw2.deviceId = 'in:x'
    const validated = validateFullPreset(file)
    expect((validated.state.strips as Record<string, Record<string, unknown>>).hw1.deviceId).toBe('in:x')
    expect((validated.state.strips as Record<string, Record<string, unknown>>).hw2.deviceId).toBe('')
  })
})

describe('vacantSlots validation (audit-5 #5)', () => {
  const baseFile = (): Record<string, unknown> => JSON.parse(JSON.stringify(exportFullPreset('test')))
  const validatedVacant = (file: unknown): string[] =>
    validateFullPreset(file).state.vacantSlots as unknown as string[]

  it('a genuine hole (removeSource) stays vacant through export → import', () => {
    state().removeSource('hw3')
    expect(state().vacantSlots).toContain('hw3')
    const validated = validateFullPreset(baseFile())
    expect((validated.state.vacantSlots as string[])).toContain('hw3')
    const strips = validated.state.strips as Record<string, Record<string, unknown>>
    expect(strips.hw3.deviceId).toBe('')
  })

  it('drops a vacantSlots claim for a slot with a device in the same file', () => {
    const file = baseFile()
    const stateObj = file.state as Record<string, unknown>
    stateObj.vacantSlots = ['hw3', 'hw5']
    const strips = stateObj.strips as Record<string, Record<string, unknown>>
    strips.hw3.deviceId = 'in:x'
    strips.hw5.deviceId = ''
    const vacant = validatedVacant(file)
    expect(vacant).not.toContain('hw3')
    expect(vacant).toContain('hw5')
    // The device claim survives: the slot stays a live source.
    const validatedStrips = validateFullPreset(file).state.strips as Record<string, Record<string, unknown>>
    expect(validatedStrips.hw3.deviceId).toBe('in:x')
  })

  it('drops a hole claim whose device lost a duplicate fight (dedup ran first)', () => {
    const file = baseFile()
    const stateObj = file.state as Record<string, unknown>
    stateObj.vacantSlots = ['hw3']
    const strips = stateObj.strips as Record<string, Record<string, unknown>>
    strips.hw1.deviceId = 'in:x'
    strips.hw3.deviceId = 'in:x'
    // hw3 loses the duplicate claim, so its hole claim is still honoured.
    const validated = validateFullPreset(file)
    expect((validated.state.vacantSlots as string[])).toContain('hw3')
    expect((validated.state.strips as Record<string, Record<string, unknown>>).hw3.deviceId).toBe('')
  })
})

describe('full preset completeness (audit-4 #3 and #4)', () => {
  const baseFile = (): Record<string, unknown> => JSON.parse(JSON.stringify(exportFullPreset('test')))

  it('keeps bus output devices through export → import (audit-4 #3)', () => {
    state().setBus('A1', { deviceId: 'out:test' })
    const file = baseFile()
    state().setBus('A1', { deviceId: '' })
    applyFullPreset(validateFullPreset(file))
    expect(state().buses.A1.deviceId).toBe('out:test')
  })

  it('rejects a preset whose strips or buses are incomplete (audit-4 #4)', () => {
    const noStrips = baseFile()
    ;(noStrips.state as Record<string, unknown>).strips = {}
    expect(() => validateFullPreset(noStrips)).toThrow(/hw1/)

    const noBuses = baseFile()
    ;(noBuses.state as Record<string, unknown>).buses = {}
    expect(() => validateFullPreset(noBuses)).toThrow(/A1/)

    const missing = baseFile()
    const strips = (missing.state as Record<string, unknown>).strips as Record<string, unknown>
    delete strips.hw3
    expect(() => validateFullPreset(missing)).toThrow(/hw3/)

    // A half-applied import must not touch the working state.
    state().setStrip('hw2', { gainDb: -4 })
    expect(() => applyFullPreset(missing as never)).toThrow()
    expect(state().strips.hw2.gainDb).toBe(-4)
  })

  it('rejects a partial top-level AI block (audit-4 #4)', () => {
    const file = baseFile()
    ;(file.state as Record<string, unknown>).ai = { enabled: true }
    expect(() => validateFullPreset(file)).toThrow(/state\.ai/)

    // The complete AI block keeps passing.
    const full = baseFile()
    const ai = (full.state as Record<string, unknown>).ai as Record<string, unknown>
    ai.pitch = -2
    const validated = validateFullPreset(full)
    expect((validated.state.ai as Record<string, unknown>).pitch).toBe(-2)
  })
})
