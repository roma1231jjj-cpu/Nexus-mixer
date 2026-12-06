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
