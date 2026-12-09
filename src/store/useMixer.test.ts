import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMixer, visibleStripIds } from '../store/useMixer'
import type { StripId } from '../types'
import { captureSnapshot, validateSceneSnapshot, applySnapshot, type SceneSnapshot } from '../lib/sceneSnapshot'
import { captureMixer } from '../lib/undoRedo'

type Store = ReturnType<typeof useMixer.getState>

const state = (): Store => useMixer.getState()
beforeEach(() => {
  localStorage.clear()
  state().resetAll()
})

function addMomentaryMute(target: 'hw1' | 'hw2'): string {
  state().addMacro()
  const macros = state().macros
  const id = macros[macros.length - 1].id
  state().updateMacro(id, {
    momentary: true,
    label: 'TEST',
    action: { type: 'mute', target },
  })
  return id
}

describe('momentary macro held by two sources', () => {
  it('stays held until every source releases, in any order', () => {
    const id = addMomentaryMute('hw1')

    state().pressMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    // Mouse joins the keyboard hold; the second press must not reset the baseline.
    state().pressMacro(id, 'panel')
    expect(state().strips.hw1.mute).toBe(true)

    // The old bug: the mouse release deleted the single snapshot while the
    // key was still down, unmuting a live microphone.
    state().releaseMacro(id, 'panel')
    expect(state().strips.hw1.mute).toBe(true)

    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(false)
  })

  it('is not unmuted when the panel unmounts during a keyboard hold', () => {
    const id = addMomentaryMute('hw1')
    state().pressMacro(id, 'keyboard')
    state().pressMacro(id, 'panel')
    state().releaseAllMacros()
    expect(state().strips.hw1.mute).toBe(true)
    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(false)
  })
})

describe('two momentary macros on one channel', () => {
  it('restores the original value in both release orders', () => {
    const a = addMomentaryMute('hw1')
    const b = addMomentaryMute('hw1')

    state().pressMacro(a, 'keyboard')
    state().pressMacro(b, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    state().releaseMacro(b, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)
    state().releaseMacro(a, 'keyboard')
    expect(state().strips.hw1.mute).toBe(false)

    // Reverse order: release the older hold first.
    state().pressMacro(a, 'keyboard')
    state().pressMacro(b, 'keyboard')
    state().releaseMacro(a, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)
    state().releaseMacro(b, 'keyboard')
    expect(state().strips.hw1.mute).toBe(false)
  })
})

describe('PANIC intersected with scenes and undo', () => {
  it('a scene patch applies its non-mute fields while a momentary mute owns the channel', () => {
    state().runMacro('macro-mute-all') // latch PANIC
    expect(state().strips.hw1.mute).toBe(true)

    const id = addMomentaryMute('hw1')
    state().pressMacro(id, 'keyboard')

    // A scene (and equally an undo) restoring mute + gain must not lose the
    // gain just because the mute change is rejected by the held overlay.
    state().setStrip('hw1', { mute: false, gainDb: -30 })
    expect(state().strips.hw1.gainDb).toBe(-30)
    expect(state().strips.hw1.mute).toBe(true)

    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    state().runMacro('macro-mute-all') // release PANIC
    expect(state().strips.hw1.mute).toBe(false)
    expect(state().strips.hw1.gainDb).toBe(-30)
  })

  it('a mute edit without a held owner unlatches PANIC and restores the baseline', () => {
    state().setStrip('hw1', { mute: false, gainDb: -7 })
    state().runMacro('macro-mute-all')
    expect(state().strips.hw1.mute).toBe(true)

    state().setStrip('hw1', { mute: false, gainDb: -12 })
    expect(state().strips.hw1.mute).toBe(false)
    expect(state().strips.hw1.gainDb).toBe(-12)

    state().runMacro('macro-mute-all') // latch PANIC again
    state().runMacro('macro-mute-all') // release: baseline must come back
    expect(state().strips.hw1.mute).toBe(false)
    expect(state().strips.hw1.gainDb).toBe(-12)
  })

  it('a manual mute edit cannot punch through a held momentary while PANIC is latched', () => {
    const id = addMomentaryMute('hw1')
    state().pressMacro(id, 'keyboard')
    state().runMacro('macro-mute-all')

    state().setStrip('hw1', { mute: false })
    expect(state().strips.hw1.mute).toBe(true)

    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    state().runMacro('macro-mute-all')
    expect(state().strips.hw1.mute).toBe(false)
  })
})

describe('PANIC snapshot survives a restart', () => {
  it('restores pre-panic mutes in a freshly imported store', async () => {
    state().setStrip('hw1', { mute: false })
    state().setStrip('hw2', { mute: true })
    state().runMacro('macro-mute-all')
    expect(state().strips.hw1.mute).toBe(true)

    expect(localStorage.getItem('nexus-mixer.panic-snapshot')).not.toBeNull()

    vi.resetModules()
    const fresh = (await import('../store/useMixer')) as typeof import('../store/useMixer')
    // Closing the app mid-PANIC persists muted channels but loses the memory
    // snapshot; the fresh store must still be able to undo the PANIC.
    fresh.useMixer.getState().runMacro('macro-mute-all')
    expect(fresh.useMixer.getState().strips.hw1.mute).toBe(false)
    expect(fresh.useMixer.getState().strips.hw2.mute).toBe(true)
    expect(localStorage.getItem('nexus-mixer.panic-snapshot')).toBeNull()
  })
})

describe('scene import validation', () => {
  // Deep FX fixtures (audit-4 #15): nested blocks are validated field by field.
  const validStripFx = {
    gate: { enabled: false, threshold: -50, attack: 5, hold: 20, release: 150, range: -60 },
    compressor: { enabled: false, threshold: -20, ratio: 3, attack: 10, release: 120, makeup: 0, knee: 6 },
    eq: [],
    deesser: { frequency: 6000, threshold: -30, amount: 50 },
    saturator: { drive: 0, mix: 100, tone: 0 },
  }
  const validBusFx = { eq: [], limiter: { enabled: false, ceiling: -1, release: 100 }, delayMs: 0, width: 100 }
  const validStrip = {
    gainDb: 0,
    pan: 0,
    mute: false,
    solo: false,
    mono: false,
    phase: false,
    voiceTiltDb: 0,
    fx: validStripFx,
    routing: { A1: { on: true, levelDb: -3 } },
  }

  it('accepts a structurally complete snapshot', () => {
    const snap = {
      id: 'scene-x',
      name: 'Test',
      savedAt: new Date().toISOString(),
      strips: { hw1: validStrip },
      buses: { A1: { gainDb: 0, mute: false, mono: false, dim: false, fx: validBusFx } },
    }
    const parsed = validateSceneSnapshot(snap)
    expect(parsed.name).toBe('Test')
    expect(parsed.strips.hw1.mute).toBe(false)
  })

  it('rejects half-written JSON that still has strips/buses', () => {
    const broken = {
      name: 'Broken',
      strips: { hw1: { gainDb: 0, mute: false, fx: validStripFx, routing: {} } },
      buses: { A1: { gainDb: 'loud', fx: validBusFx, mute: false, mono: false, dim: false } },
    }
    expect(() => validateSceneSnapshot(broken)).toThrow()
    expect(() => validateSceneSnapshot({ strips: {} })).toThrow()
    expect(() => validateSceneSnapshot(null)).toThrow()
    expect(() => validateSceneSnapshot({ strips: { hw1: validStrip } })).toThrow()
  })

  it('regenerates id and savedAt for hand-made scenes', () => {
    const parsed = validateSceneSnapshot({
      name: 'Hand',
      strips: { hw1: validStrip },
      buses: {},
    })
    expect(parsed.id).toMatch(/^scene-/)
    expect(typeof parsed.savedAt).toBe('string')
  })

  it('round-trips a captured snapshot through validation', () => {
    state().setStrip('hw1', { gainDb: -20, mute: true })
    const snap: SceneSnapshot = captureSnapshot('Round trip', useMixer.getState())
    const parsed = validateSceneSnapshot(JSON.parse(JSON.stringify(snap)))
    expect(parsed.strips.hw1.gainDb).toBe(-20)
    expect(parsed.strips.hw1.mute).toBe(true)
  })
})

describe('removeSource', () => {
  const findDevice = (kind = 'input'): string => {
    const device = state().devices.find((d) => d.kind === kind)
    return device?.id ?? 'in:test'
  }

  it('removes a source without shifting identities: the slot stays blank', () => {
    const added = state().addSource(findDevice(), 'Гитара')
    expect(added).not.toBeNull()
    const addedId: StripId = added!
    expect(state().sourceCount).toBe(6)
    expect(state().strips[addedId].name).toBe('Гитара')

    state().removeSource('hw3')
    expect(state().sourceCount).toBe(5)
    // No shift: hw3 itself became the blank hole...
    expect(state().strips.hw3.name).not.toBe('Система')
    expect(state().strips.hw3.deviceId).toBe('')
    // ...and every other source kept its slot, identity and routing.
    expect(state().strips.vaio.name).toBe('Система')
    expect(state().strips[addedId].name).toBe('Гитара')
    expect(state().strips.hw2.routing.A1.on).toBe(true)
    // The hole is tracked so the next addSource refills it first.
    expect(state().vacantSlots).toContain('hw3')
  })

  it('refills a vacated slot on the next addSource, keeping the rest in place', () => {
    state().removeSource('hw3')
    expect(state().strips.hw3.deviceId).toBe('')
    const refilled = state().addSource(findDevice(), 'Синтезатор')
    expect(refilled).toBe('hw3')
    expect(state().strips.hw3.name).toBe('Синтезатор')
    expect(state().vacantSlots).not.toContain('hw3')
    expect(state().strips.vaio.name).toBe('Система')
  })

  it('releases the removed device instead of leaving it assigned', () => {
    const device = findDevice()
    const added = state().addSource(device, 'Тест')
    expect(added).not.toBeNull()
    expect(state().strips[added!].deviceId).toBe(device)

    state().removeSource(added!)
    // The removed slot itself is blank again…
    expect(state().strips[added!].deviceId).toBe('')
    // …and the device is not silently bound to another slot.
    expect(Object.values(state().strips).filter((s) => s.deviceId === device)).toHaveLength(0)
  })

  it('keeps hw1 and refuses to remove the last source', () => {
    state().removeSource('hw1')
    expect(state().strips.hw1).toBeDefined()
    expect(state().sourceCount).toBeGreaterThanOrEqual(1)
  })

  it('cleans multi-selection and VCA membership', () => {
    const added = state().addSource(findDevice(), 'Тест')
    expect(added).not.toBeNull()
    const id: StripId = added!
    state().setMultiSelectedStripIds([id, 'hw2'])
    const groupId = state().vcaGroups[0]?.id
    state().vcaAddStrip(groupId!, id)
    state().removeSource(id)
    expect(state().multiSelectedStripIds).not.toContain(id)
    // The group either dropped the strip or disappeared with it (emptied
    // groups are pruned) — but the removed id must be gone either way.
    const group = state().vcaGroups.find((g) => g.id === groupId)
    expect(group?.strips ?? []).not.toContain(id)
  })
})

describe('logic fixes D08-13', () => {
  const findInput = (): string => state().devices.find((d) => d.kind === 'input')?.id ?? 'in:test'

  const sceneCtx = () => {
    const s = state()
    return {
      setStrip: s.setStrip as never,
      setStripFx: s.setStripFx as never,
      setBus: s.setBus as never,
      setBusFx: s.setBusFx as never,
      setBusEqBand: s.setBusEqBand as never,
      setStripEqBand: s.setStripEqBand as never,
      toggleRoute: s.toggleRoute as never,
      setRoute: s.setRoute as never,
      setMasterEqBand: s.setMasterEqBand as never,
      setMasterEqEnabled: s.setMasterEqEnabled,
      setMasterGainDb: s.setMasterGainDb,
      setVcaGroups: s.setVcaGroups as never,
      setEngine: s.setEngine as never,
      setAi: s.setAi as never,
      panic: {
        latched: () => s.isPanicLatched(),
        discard: s.discardPanicLatch,
      },
    }
  }

  it('a scene apply breaks the PANIC latch and its mutes win (sceneSnapshot path)', () => {
    // Baseline: everything unmuted; capture a scene snapshot.
    const snap = captureSnapshot('before', state() as never)
    expect(snap.strips.hw1.mute).toBe(false)

    // Latch PANIC: every strip muted, snapshot stored.
    state().addMacro()
    const macroId = state().macros[state().macros.length - 1].id
    state().updateMacro(macroId, { label: 'PANIC', action: { type: 'panic' } })
    state().runMacro(macroId)
    expect(state().isPanicLatched()).toBe(true)
    expect(state().strips.hw1.mute).toBe(true)

    // The scene brings its own mutes: the latch must not swallow them.
    expect(() => applySnapshot(snap, sceneCtx() as never)).not.toThrow()
    expect(state().strips.hw1.mute).toBe(false)
    expect(state().isPanicLatched()).toBe(false)
  })

  it('captures sourceCount so undo can restore a removed source', () => {
    const added = state().addSource(findInput(), 'Тест')
    expect(added).not.toBeNull()
    const snapshot = captureMixer(state())
    expect(snapshot.sourceCount).toBe(6)
    state().removeSource(added!)
    expect(state().sourceCount).toBe(5)
    const snapshot2 = captureMixer(state())
    expect(snapshot2.sourceCount).toBe(5)
  })

  it('removeSource works while PANIC is latched without corrupting mutes', () => {
    state().addMacro()
    const macroId = state().macros[state().macros.length - 1].id
    state().updateMacro(macroId, { label: 'PANIC', action: { type: 'panic' } })
    state().runMacro(macroId)
    expect(state().strips.hw2.mute).toBe(true)

    const added = state().addSource(findInput(), 'Уходим')
    state().removeSource(added!)
    expect(state().sourceCount).toBe(5)
    // PANIC is still latched and mutes are untouched by the removal.
    expect(state().isPanicLatched()).toBe(true)
    expect(state().strips.hw2.mute).toBe(true)
  })
})

describe('sources added while PANIC is active (audit-3 #1)', () => {
  const panicMacro = (): string => {
    state().addMacro()
    const id = state().macros[state().macros.length - 1].id
    state().updateMacro(id, { label: 'PANIC', action: { type: 'panic' } })
    return id
  }
  const findInput = (): string => state().devices.find((d) => d.kind === 'input')?.id ?? 'in:test'

  it('a source added during a latched PANIC starts muted and stays muted after release', () => {
    const id = panicMacro()
    state().runMacro(id)
    expect(state().isPanicLatched()).toBe(true)

    const added = state().addSource(findInput(), 'Новый')
    expect(added).not.toBeNull()
    expect(state().strips[added!].mute).toBe(true)

    state().runMacro(id)
    expect(state().isPanicLatched()).toBe(false)
    // The slot was not part of the pre-panic snapshot: no surprise hot mic.
    expect(state().strips[added!].mute).toBe(true)
  })

  it('a source added during a held momentary PANIC starts muted', () => {
    const id = panicMacro()
    state().updateMacro(id, { momentary: true })
    state().pressMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    const added = state().addSource(findInput(), 'Новый')
    expect(state().strips[added!].mute).toBe(true)

    state().releaseMacro(id, 'keyboard')
    expect(state().strips[added!].mute).toBe(true)
  })

  it('the vacated slot inherits the panic mute', () => {
    const added = state().addSource(findInput(), 'Тест')
    const id = panicMacro()
    state().runMacro(id)

    state().removeSource(added!)
    expect(state().sourceCount).toBe(5)
    expect(state().strips[added!].mute).toBe(true)
    expect(state().isPanicLatched()).toBe(true)
  })
})

describe('undo snapshot coverage (audit-3 #4)', () => {
  const findInput = (): string => state().devices.find((d) => d.kind === 'input')?.id ?? 'in:test'

  it('captures deviceId, AI, engine, recorder, macros and saved presets', () => {
    state().addSource(findInput(), 'Тест')
    state().setAi({ pitch: 5, modelId: 'custom-x' })
    state().setEngine({ bufferSize: 512 })
    state().setRecorder({ format: 'flac' })
    state().addMacro()
    state().savePreset('Мой пресет')

    const snapshot = captureMixer(state())
    expect(snapshot.strips.hw4.deviceId).toBe(findInput())
    expect(snapshot.ai?.pitch).toBe(5)
    expect(snapshot.ai?.modelId).toBe('custom-x')
    expect(snapshot.engine?.bufferSize).toBe(512)
    expect(snapshot.recorder?.format).toBe('flac')
    expect(snapshot.macros?.length).toBeGreaterThan(0)
    expect(snapshot.presets?.some((p) => p.name === 'Мой пресет')).toBe(true)
  })

  it('an undo restores the removed device and macro/preset state', async () => {
    const { applyMixerSnapshot } = await import('../lib/undoRedo')
    const before = captureMixer(state())

    state().addSource(findInput(), 'Тест')
    state().setAi({ pitch: -3 })
    state().removeSource('hw2')
    expect(state().strips.hw2.deviceId).toBe('')
    expect(state().ai.pitch).toBe(-3)

    applyMixerSnapshot(before, useMixer.getState())
    expect(state().strips.hw2.deviceId).toBe('')
    expect(state().sourceCount).toBe(before.sourceCount)
    expect(state().ai.pitch).toBe(0)
  })

  it('a full preset import returns everything with one undo of the pre-import state', async () => {
    const { applyMixerSnapshot } = await import('../lib/undoRedo')
    state().setStrip('hw1', { gainDb: -3 })
    state().savePreset('До импорта')
    const before = captureMixer(state())

    const { exportFullPreset, applyFullPreset } = await import('../lib/fullPreset')
    const imported = exportFullPreset('Чужой')
    state().setStrip('hw1', { gainDb: 2 })
    state().savePreset('После импорта')
    applyFullPreset(imported)
    expect(state().strips.hw1.gainDb).toBe(2)

    applyMixerSnapshot(before, useMixer.getState())
    expect(state().strips.hw1.gainDb).toBe(-3)
    expect(state().presets.some((p) => p.name === 'До импорта')).toBe(true)
    expect(state().presets.some((p) => p.name === 'После импорта')).toBe(false)
  })
})

describe('removing a source keeps the trailing channel visible (audit-4 #1)', () => {
  it('does not hide the last active source behind a hole', () => {
    state().setStrip('hw2', { deviceId: 'dev-2' })
    state().setStrip('aux', { deviceId: 'dev-aux' })
    state().removeSource('hw2')
    expect(state().sourceCount).toBe(4)
    const visible = visibleStripIds(state().sourceCount, state().vacantSlots)
    // The old slice(0, sourceCount) dropped aux (the 5th slot) out of view
    // while its device kept running.
    expect(visible).toContain('aux')
    expect(visible).toContain('hw2')
    expect(state().strips.aux.deviceId).toBe('dev-aux')

    // Refill goes into the hole, not over the trailing channel.
    const refilled = state().addSource('dev-new')
    expect(refilled).toBe('hw2')
    expect(state().strips.hw2.deviceId).toBe('dev-new')
    expect(state().strips.aux.deviceId).toBe('dev-aux')
  })

  it('shrinks the window when the trailing slot is removed', () => {
    state().setStrip('aux', { deviceId: 'dev-aux' })
    state().removeSource('hw2')
    state().removeSource('aux')
    expect(state().sourceCount).toBe(3)
    const visible = visibleStripIds(state().sourceCount, state().vacantSlots)
    expect(visible).not.toContain('aux')
    expect(visible).toContain('hw3')
    expect(visible).toContain('vaio')
    expect(state().strips.aux.deviceId).toBe('')
  })
})

describe('undo snapshot completeness (audit-4 #2 and #16)', () => {
  const apply = async (): Promise<(typeof import('../lib/undoRedo'))['applyMixerSnapshot']> =>
    (await import('../lib/undoRedo')).applyMixerSnapshot

  it('remove → undo → add keeps the restored channel; redo re-opens the hole', async () => {
    const applyMixerSnapshot = await apply()
    state().setStrip('hw2', { deviceId: 'in:line' })
    state().setStrip('hw3', { deviceId: 'in:mic-usb' })
    const before = captureMixer(state())

    state().removeSource('hw2')
    expect(state().vacantSlots).toContain('hw2')
    const afterRemoval = captureMixer(state())

    applyMixerSnapshot(before, useMixer.getState())
    expect(state().vacantSlots).not.toContain('hw2')
    expect(state().strips.hw2.deviceId).toBe('in:line')
    expect(state().strips.hw2.deviceId).not.toBe('')

    // The next source must go to a fresh slot, not overwrite hw2 back.
    const refilled = state().addSource('in:aux-out', 'Новый')
    expect(refilled).not.toBe('hw2')
    expect(state().strips.hw2.deviceId).toBe('in:line')

    // Redo of the removal: hw2 is a blank hole again, not a live channel.
    applyMixerSnapshot(afterRemoval, useMixer.getState())
    expect(state().vacantSlots).toContain('hw2')
    expect(state().strips.hw2.deviceId).toBe('')
  })

  it('an undo restores the output device of a bus (audit-4 #16)', async () => {
    const applyMixerSnapshot = await apply()
    state().setBus('A1', { deviceId: 'out:one' })
    const before = captureMixer(state())
    expect(before.buses.A1.deviceId).toBe('out:one')

    state().setBus('A1', { deviceId: 'out:two' })
    expect(state().buses.A1.deviceId).toBe('out:two')

    applyMixerSnapshot(before, useMixer.getState())
    expect(state().buses.A1.deviceId).toBe('out:one')
  })

  it('an undo restores cue, phantom, aiPresetId and color of a strip', async () => {
    const applyMixerSnapshot = await apply()
    const before = captureMixer(state())

    state().setStrip('hw2', {
      cue: true,
      phantom: true,
      aiPresetId: 'preset-x',
      color: '#112233',
    })
    applyMixerSnapshot(before, useMixer.getState())
    expect(state().strips.hw2.cue).toBe(false)
    expect(state().strips.hw2.phantom).toBe(false)
    expect(state().strips.hw2.aiPresetId).toBeNull()
    expect(state().strips.hw2.color).toBe(before.strips.hw2.color)
  })
})

describe('bulk state replacement vs held momentary mute (audit-4 #5)', () => {
  it('a full preset cannot unmute the microphone while its mute key is held', async () => {
    const id = addMomentaryMute('hw1')
    state().pressMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    const { exportFullPreset, applyFullPreset } = await import('../lib/fullPreset')
    // The preset says "channel open": a held mute must win over the file.
    const file = JSON.parse(JSON.stringify(exportFullPreset('Открытый канал')))
    const strips = file.state.strips as Record<string, Record<string, unknown>>
    strips.hw1.mute = false
    applyFullPreset(file)
    expect(state().strips.hw1.mute).toBe(true)

    // The key is still physically held: release restores the baseline.
    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(false)
  })

  it('an undo applied by the integration keeps a held mute', async () => {
    const { applyMixerSnapshot } = await import('../lib/undoRedo')
    const id = addMomentaryMute('hw1')
    const before = captureMixer(state())

    state().pressMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    // The undo integration re-asserts held macros after the restore.
    applyMixerSnapshot(before, useMixer.getState())
    state().reassertMomentary()
    expect(state().strips.hw1.mute).toBe(true)

    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(false)
  })

  it('a scene import keeps a held mute and the preset re-asserts the AI hold', async () => {
    const { applySnapshot } = await import('../lib/sceneSnapshot')
    const { applyMixerSnapshot } = await import('../lib/undoRedo')
    const s = state()
    const sceneCtx = {
      setStrip: s.setStrip as never,
      setStripFx: s.setStripFx as never,
      setBus: s.setBus as never,
      setBusFx: s.setBusFx as never,
      setBusEqBand: s.setBusEqBand as never,
      setStripEqBand: s.setStripEqBand as never,
      toggleRoute: s.toggleRoute as never,
      setRoute: s.setRoute as never,
      setMasterEqBand: s.setMasterEqBand as never,
      setMasterEqEnabled: s.setMasterEqEnabled as never,
      setMasterGainDb: s.setMasterGainDb as never,
      setVcaGroups: s.setVcaGroups as never,
      setEngine: s.setEngine as never,
      setAi: s.setAi as never,
      panic: { latched: () => s.isPanicLatched(), discard: s.discardPanicLatch },
    }
    const snap = captureSnapshot('чистая сцена', s as never)
    expect(snap.strips.hw1.mute).toBe(false)

    const id = addMomentaryMute('hw1')
    state().pressMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(true)

    applySnapshot(snap, sceneCtx as never)
    state().reassertMomentary()
    expect(state().strips.hw1.mute).toBe(true)
    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.mute).toBe(false)

    // A held AI macro survives an undo as well: enabled stays on.
    state().addMacro()
    const aiId = state().macros[state().macros.length - 1].id
    state().updateMacro(aiId, { momentary: true, label: 'AI', action: { type: 'ai' } })
    state().pressMacro(aiId, 'keyboard')
    expect(state().ai.enabled).toBe(true)
    const currently = captureMixer(state())
    currently.ai = { ...currently.ai!, enabled: false }
    applyMixerSnapshot(currently, useMixer.getState())
    state().reassertMomentary()
    expect(state().ai.enabled).toBe(true)
  })
})

function addMomentaryPreset(value: string, target: StripId): string {
  state().addMacro()
  const macros = state().macros
  const id = macros[macros.length - 1].id
  state().updateMacro(id, {
    momentary: true,
    label: 'PRESET-HOLD',
    action: { type: 'preset', value, target },
  })
  return id
}

describe('held preset macro vs bulk state replacement (audit-5 #4)', () => {
  it('a full preset cannot overwrite the channel fx of a held preset macro', async () => {
    const { exportFullPreset, applyFullPreset } = await import('../lib/fullPreset')
    const baselineFx = structuredClone(state().strips.hw1.fx)
    expect(state().ai.enabled).toBe(false)

    const id = addMomentaryPreset('ai-aria', 'hw1')
    state().pressMacro(id, 'keyboard')
    expect(state().strips.hw1.fx.gate.threshold).toBe(-52)
    expect(state().strips.hw1.aiPresetId).toBe('ai-aria')
    expect(state().ai.enabled).toBe(true)

    const file = JSON.parse(JSON.stringify(exportFullPreset('Другой пресет')))
    const strips = file.state.strips as Record<string, Record<string, unknown>>
    const hw1 = strips.hw1 as Record<string, any>
    hw1.fx.gate.threshold = 0
    hw1.aiPresetId = null
    file.state.ai = { ...file.state.ai, enabled: false }
    applyFullPreset(file)

    expect(state().strips.hw1.fx.gate.threshold).toBe(-52)
    expect(state().strips.hw1.aiPresetId).toBe('ai-aria')
    expect(state().ai.enabled).toBe(true)

    state().releaseMacro(id, 'keyboard')
    expect(state().strips.hw1.fx).toEqual(baselineFx)
    expect(state().strips.hw1.aiPresetId).toBeNull()
    expect(state().ai.enabled).toBe(false)
  })

  it('two held presets on one channel survive a bulk replace, last one wins', async () => {
    const { exportFullPreset, applyFullPreset } = await import('../lib/fullPreset')
    const baselineFx = structuredClone(state().strips.hw1.fx)

    const a = addMomentaryPreset('ai-aria', 'hw1')
    const b = addMomentaryPreset('ai-narrator', 'hw1')
    state().pressMacro(a, 'keyboard')
    state().pressMacro(b, 'keyboard')
    expect(state().strips.hw1.aiPresetId).toBe('ai-narrator')

    const file = JSON.parse(JSON.stringify(exportFullPreset('Сброс')))
    const hw1 = file.state.strips.hw1 as Record<string, any>
    hw1.aiPresetId = null
    file.state.ai = { ...file.state.ai, enabled: false }
    applyFullPreset(file)

    expect(state().strips.hw1.fx.gate.threshold).toBe(-55)
    expect(state().strips.hw1.aiPresetId).toBe('ai-narrator')

    state().releaseMacro(b, 'keyboard')
    expect(state().strips.hw1.fx.gate.threshold).toBe(-52)
    expect(state().strips.hw1.aiPresetId).toBe('ai-aria')

    state().releaseMacro(a, 'keyboard')
    expect(state().strips.hw1.fx).toEqual(baselineFx)
    expect(state().strips.hw1.aiPresetId).toBeNull()
    expect(state().ai.enabled).toBe(false)
  })
})

describe('scene FX validation depth (audit-4 #15)', () => {
  const breakNested = (mutate: (scene: SceneSnapshot) => void): unknown => {
    const snap = captureSnapshot('сцена', state() as never)
    const clone = structuredClone(snap)
    mutate(clone)
    return JSON.parse(JSON.stringify(clone))
  }

  it('rejects a broken nested strip FX block', () => {
    expect(() => validateSceneSnapshot(breakNested((snap) => { snap.strips.hw1.fx = null as never }))).toThrow()
    expect(() => validateSceneSnapshot(breakNested((snap) => { (snap.strips.hw1.fx as { eq: unknown }).eq = null }))).toThrow()
    expect(() => validateSceneSnapshot(breakNested((snap) => { (snap.strips.hw1.fx as { gate: unknown }).gate = { enabled: true } }))).toThrow()
    expect(() =>
      validateSceneSnapshot(
        breakNested((snap) => {
          ;(snap.strips.hw1.fx as { compressor: unknown }).compressor = {
            enabled: true,
            threshold: -20,
            ratio: 3,
          }
        }),
      ),
    ).toThrow()
  })

  it('rejects a broken bus FX block instead of half-applying', () => {
    expect(() =>
      validateSceneSnapshot(breakNested((snap) => { (snap.buses.A1.fx as { limiter: unknown }).limiter = null as never })),
    ).toThrow()
    expect(() =>
      validateSceneSnapshot(breakNested((snap) => { (snap.buses.A1.fx as { delayMs: unknown }).delayMs = 'много' })),
    ).toThrow()
  })

  it('a captured scene still validates and applies cleanly', async () => {
    const snap = captureSnapshot('круг', state() as never)
    const round = validateSceneSnapshot(JSON.parse(JSON.stringify(snap)))
    const { applySnapshot } = await import('../lib/sceneSnapshot')
    const s = state()
    const sceneCtx = {
      setStrip: s.setStrip as never,
      setStripFx: s.setStripFx as never,
      setBus: s.setBus as never,
      setBusFx: s.setBusFx as never,
      setBusEqBand: s.setBusEqBand as never,
      setStripEqBand: s.setStripEqBand as never,
      toggleRoute: s.toggleRoute as never,
      setRoute: s.setRoute as never,
      setMasterEqBand: s.setMasterEqBand as never,
      setMasterEqEnabled: s.setMasterEqEnabled as never,
      setMasterGainDb: s.setMasterGainDb as never,
      setVcaGroups: s.setVcaGroups as never,
      setEngine: s.setEngine as never,
      setAi: s.setAi as never,
      panic: { latched: () => s.isPanicLatched(), discard: s.discardPanicLatch },
    }
    expect(() => applySnapshot(round, sceneCtx as never)).not.toThrow()
  })
})
