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
