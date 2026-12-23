import { create } from 'zustand'
import { t } from '../i18n'
import { createJSONStorage, persist } from 'zustand/middleware'
import { createDebouncedStorage } from '../lib/debouncedStorage'
import type {
  AiSettings,
  Bus,
  BusId,
  BusFx,
  EngineSettings,
  EqBand,
  Macro,
  MacroAction,
  MixerState,
  Preset,
  RecorderSettings,
  Route,
  Strip,
  StripFx,
  StripId,
  Theme,
  VcaGroup,
} from '../types'
import { THEME_STORAGE_KEY, BUS_ORDER, STRIP_ORDER, defaultAi, makeBuses, makeEmptyStrip, makeInitialState, makeStrips, makeVelvetVoiceFx } from '../data/defaults'
import { changeTheme } from '../lib/themeChange'
import { uid } from '../lib/format'

interface MixerActions {
  setTheme: (theme: Theme) => void
  toggleTheme: () => void

  setStrip: (id: StripId, patch: Partial<Strip>) => void
  setStripFx: (id: StripId, patch: Partial<StripFx>) => void
  setStripEqBand: (id: StripId, bandId: string, patch: Partial<EqBand>) => void
  setRoute: (id: StripId, bus: BusId, patch: Partial<Route>) => void
  toggleRoute: (id: StripId, bus: BusId) => void

  setBus: (id: BusId, patch: Partial<Bus>) => void
  setBusFx: (id: BusId, patch: Partial<BusFx>) => void
  setBusEqBand: (id: BusId, bandId: string, patch: Partial<EqBand>) => void

  selectStrip: (id: StripId) => void
  selectBus: (id: BusId) => void
  setMultiSelectedStripIds: (ids: StripId[]) => void
  clearMultiSelection: () => void
  setRackTab: (tab: MixerState['rackTab']) => void
  setMatrixOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void

  setStatus: (patch: Partial<MixerState['status']>) => void
  setRuntimeInfo: (info: MixerState['runtimeInfo']) => void
  setRecorderStatus: (status: MixerState['recorderStatus']) => void
  setEngine: (patch: Partial<EngineSettings>) => void
  setRecorder: (patch: Partial<RecorderSettings>) => void
  setAi: (patch: Partial<AiSettings>) => void
  /** Bulk setters used by the full-preset import (undo captures the pre-state). */
  setMacros: (macros: MixerState['macros']) => void
  setPresets: (presets: MixerState['presets']) => void
  setMasterEq: (masterEq: MixerState['masterEq']) => void
  setMasterEqBand: (bandId: string, patch: Partial<EqBand>) => void
  setMasterEqEnabled: (enabled: boolean) => void
  setMasterGainDb: (gainDb: number) => void

  applyPreset: (presetId: string, stripId?: StripId) => void
  savePreset: (name: string) => void
  deletePreset: (presetId: string) => void

  addMacro: () => void
  updateMacro: (id: string, patch: Partial<Macro>) => void
  removeMacro: (id: string) => void
  runMacro: (id: string) => void
  /** Momentary macros: capture the state, apply, then restore on release. */
  pressMacro: (id: string, source: MacroHoldSource) => void
  releaseMacro: (id: string, source: MacroHoldSource) => void
  /** Release every currently held momentary macro (panel unmount, etc.). */
  releaseAllMacros: () => void

  /** Reveal the next empty source slot and assign an input device. Fills a
   * slot vacated by removeSource first, then appends a fresh one. */
  addSource: (deviceId: string, name?: string) => StripId | null
  /**
   * Remove a source WITHOUT shifting identities: the removed slot becomes a
   * blank strip and stays visible as a hole, every other source keeps its slot
   * id, so its routing, VCA membership and macro targets stay valid. Engine-
   * facing state (device, routing, VCA membership) is released on the removed
   * slot. `hw1` is the anchored primary input and the only source that cannot
   * be removed.
   */
  removeSource: (id: StripId) => void
  /** Undo support: restore the visible-source count after an undo of a removal. */
  setSourceCount: (count: number) => void
  setVacantSlots: (slots: StripId[]) => void
  /** Atomic bulk apply for full-preset import: one set(), one history entry. */
  applyMixerPatch: (patch: Record<string, unknown>) => void
  /** Re-apply the effects of every held momentary macro after a bulk state
   * replacement (full preset, scene import, undo): a held physical button
   * keeps owning its fields, a preset must not open the mic under a held
   * mute (audit-4 #5). */
  reassertMomentary: () => void
  /** True while PANIC owns every mute (a scene must break this latch). */
  isPanicLatched: () => boolean
  /** Drop the PANIC latch WITHOUT restoring the pre-panic mutes (a scene brings its own). */
  discardPanicLatch: () => void

  resetAll: () => void

  setVcaGain: (groupId: string, gainDb: number) => void
  setVcaMute: (groupId: string, mute: boolean) => void
  vcaAddStrip: (groupId: string, stripId: StripId) => void
  vcaRemoveStrip: (groupId: string, stripId: StripId) => void
  vcaRename: (groupId: string, name: string) => void
  setVcaGroups: (groups: VcaGroup[]) => void
}

export type MacroHoldSource = 'panel' | 'keyboard'

export type MixerStore = MixerState & MixerActions

const LEGACY_COLORS: Record<string, string> = {
  '#a78bfa': '#c8a15a',
  '#f472b6': '#b98a72',
  '#38bdf8': '#7f97a8',
  '#c084fc': '#8f9a7a',
  '#22d3ee': '#a98fa0',
  '#818cf8': '#8f9a7a',
  '#60a5fa': '#7f97a8',
  '#34d399': '#7f97a8',
  '#f43f5e': '#a98fa0',
  '#fbbf24': '#c8a15a',
}

/** Move the old neon presets onto the muted studio palette once. */
const migrateColor = (color: string): string => LEGACY_COLORS[color.toLowerCase()] ?? color

/** Mute states captured before a PANIC press, restored by the next press. */
const PANIC_SNAPSHOT_KEY = 'nexus-mixer.panic-snapshot'

/** Survives restarts: closing the app mid-PANIC must not orphan the mutes. */
function storePanicSnapshot(mutes: Record<StripId, boolean> | null): void {
  try {
    if (mutes) localStorage.setItem(PANIC_SNAPSHOT_KEY, JSON.stringify(mutes))
    else localStorage.removeItem(PANIC_SNAPSHOT_KEY)
  } catch {
    /* storage may be unavailable (private mode) */
  }
}

function readPanicSnapshot(): Record<StripId, boolean> | null {
  try {
    const raw = localStorage.getItem(PANIC_SNAPSHOT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<StripId, boolean>) : null
  } catch {
    return null
  }
}

let panicSnapshot = readPanicSnapshot()

/** Per-macro state captured while a momentary macro is held. */
interface MomentarySnapshot {
  /** Sources currently holding this macro; release only clears its own. */
  sources: Set<MacroHoldSource>
  strips: Record<StripId, Strip>
  ai: MixerState['ai']
  action: MacroAction
  /** Preset macros resolve their target when pressed; store it for release. */
  presetTargetId?: StripId
  /** AI keys a preset actually changed, so release does not clobber other fields. */
  aiKeys?: string[]
  /** The AI patch the preset applied; replayed while the hold is still active. */
  aiPatch?: Partial<AiSettings>
}

const momentarySnapshots = new Map<string, MomentarySnapshot>()

/** Same target/action: the second press must share the first baseline. */
function sameMomentaryTarget(a: MacroAction, b: MacroAction): boolean {
  if (a.type !== b.type) return false
  if (a.type === 'panic' || a.type === 'ai') return true
  if (a.type === 'route') return a.target === b.target && a.bus === b.bus
  if (a.type === 'preset') return a.target === b.target && a.value === b.value
  return a.target === b.target
}

/** A held macro that owns the same mute state as this strip. */
function muteOwnedByHeld(stripId: StripId, held: MomentarySnapshot[]): boolean {
  return held.some(
    (snap) => snap.action.type === 'panic' || (snap.action.type === 'mute' && snap.action.target === stripId),
  )
}

/**
 * Mute value underneath every currently held mute owner. A macro pressed while
 * another one is held must remember the value from before the first overlay,
 * not the temporary value the older macro just applied.
 */
function muteBaseline(
  stripId: StripId,
  held: MomentarySnapshot[],
  fallback: boolean,
): boolean {
  for (const snap of held) {
    const owns =
      snap.action.type === 'panic' ||
      (snap.action.type === 'mute' && snap.action.target === stripId)
    if (!owns) continue
    const before = snap.strips[stripId]?.mute
    if (typeof before === 'boolean') return before
  }
  const latched = panicSnapshot?.[stripId]
  return typeof latched === 'boolean' ? latched : fallback
}

/** Mutes every non-owned strip would get back when a latched PANIC ends. */
function applyPanicRestore(
  strips: Record<StripId, Strip>,
  mutes: Record<StripId, boolean>,
  held: MomentarySnapshot[],
): Record<StripId, Strip> {
  return Object.fromEntries(
    Object.entries(strips).map(([key, strip]) => {
      const stripId = key as StripId
      if (muteOwnedByHeld(stripId, held)) return [key, strip]
      return [key, { ...strip, mute: mutes[stripId] ?? strip.mute }]
    }),
  ) as Record<StripId, Strip>
}

/**
 * True while PANIC silences the mixer: either the latched snapshot or a held
 * momentary panic macro. New or re-filled source slots must inherit mute=true,
 * otherwise a source added mid-panic opens a hot microphone.
 */
function panicMuteActive(): boolean {
  if (panicSnapshot) return true
  for (const snap of momentarySnapshots.values()) {
    if (snap.action.type === 'panic') return true
  }
  return false
}

/** A held macro that owns any global AI field. */
function aiOwnedByHeld(held: MomentarySnapshot[]): boolean {
  return held.some((snap) => snap.action.type === 'ai' || (snap.aiKeys?.length ?? 0) > 0)
}

/**
 * AI value underneath every currently held AI owner. Presets with AI settings
 * and the AI toggle share one global object, so a second hold must remember
 * the value from before the first overlay, not what the first one just applied.
 */
function aiBaseline(held: MomentarySnapshot[], fallback: MixerState['ai']): MixerState['ai'] {
  for (const snap of held) {
    if (snap.action.type === 'ai' || (snap.aiKeys?.length ?? 0) > 0) return snap.ai
  }
  return fallback
}

/** Re-apply every still-held AI overlay, oldest first, so the last one wins. */
function replayAiOverlays(held: MomentarySnapshot[], ai: Record<string, unknown>): Record<string, unknown> {
  let result = ai
  for (const snap of held) {
    if (snap.action.type === 'ai') result = { ...result, enabled: true }
    else if (snap.aiPatch) result = { ...result, ...snap.aiPatch }
  }
  return result
}

const applyTheme = (theme: Theme) => {
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    /* storage may be unavailable (private mode) */
  }
}

/**
 * Paint + store in one atomic block, wrapped into the View-Transition
 * crossfade (see themeChange.ts) so a theme change dissolves instead of
 * snapping.
 */
const applyThemeAnimated = (theme: Theme, write: () => void) => changeTheme(theme, write, applyTheme)

const withSoloFlag = (strips: Record<StripId, Strip>) => ({
  strips,
  soloActive: Object.values(strips).some((s) => s.solo),
  cueActive: Object.values(strips).some((s) => (s as any).cue),
})

export const useMixer = create<MixerStore>()(
  persist(
    (set, get) => ({
      ...makeInitialState(),

      setTheme: (theme) => {
        applyThemeAnimated(theme, () => set({ theme }))
      },
      toggleTheme: () => {
        const order: Theme[] = ['studio', 'dark', 'light']
        const theme = order[(order.indexOf(get().theme) + 1) % order.length]
        applyThemeAnimated(theme, () => set({ theme }))
      },

      setStrip: (id, patchRaw) =>
        set((state) => {
          let base = state.strips
          let patch = patchRaw
          // While PANIC is latched the snapshot owns every mute. A manual mute
          // edit releases it instead of punching a hole through the silence:
          // the pre-panic state comes back (visible on every mute button),
          // then the edit applies on top.
          if (panicSnapshot && patch.mute !== undefined && patch.mute !== base[id].mute) {
            const held = [...momentarySnapshots.values()]
            if (muteOwnedByHeld(id, held)) {
              // A held momentary owns this mute while PANIC is latched: the
              // mute change is dropped, but the rest of the patch (a scene or
              // undo restoring gain, name, …) must still apply.
              const { mute: _owned, ...rest } = patch
              if (Object.keys(rest).length === 0) return withSoloFlag(base)
              patch = rest
            } else {
              // The pre-panic state comes back (visible on every mute button),
              // then the edit applies on top.
              base = applyPanicRestore(base, panicSnapshot, held)
              panicSnapshot = null
              storePanicSnapshot(null)
            }
          }
          const strips = { ...base, [id]: { ...base[id], ...patch } }
          // An endpoint can only feed one capture stream; assigning it here
          // releases it from any other source instead of letting WASAPI reject
          // the duplicate at engine start.
          if (patch.deviceId) {
            for (const other of Object.keys(strips) as StripId[]) {
              if (other !== id && strips[other].deviceId === patch.deviceId) {
                strips[other] = { ...strips[other], deviceId: '' }
              }
            }
          }
          return withSoloFlag(strips)
        }),

      setStripFx: (id, patch) =>
        set((state) => {
          const strip = state.strips[id]
          return {
            strips: { ...state.strips, [id]: { ...strip, fx: { ...strip.fx, ...patch } } },
          }
        }),

      setStripEqBand: (id, bandId, patch) =>
        set((state) => {
          const strip = state.strips[id]
          return {
            strips: {
              ...state.strips,
              [id]: {
                ...strip,
                fx: {
                  ...strip.fx,
                  eq: strip.fx.eq.map((band) => (band.id === bandId ? { ...band, ...patch } : band)),
                },
              },
            },
          }
        }),

      setRoute: (id, bus, patch) =>
        set((state) => {
          const strip = state.strips[id]
          return {
            strips: {
              ...state.strips,
              [id]: { ...strip, routing: { ...strip.routing, [bus]: { ...strip.routing[bus], ...patch } } },
            },
          }
        }),

      toggleRoute: (id, bus) =>
        set((state) => {
          const strip = state.strips[id]
          const current = strip.routing[bus]
          return {
            strips: {
              ...state.strips,
              [id]: {
                ...strip,
                routing: { ...strip.routing, [bus]: { ...current, on: !current.on } },
              },
            },
          }
        }),

      setBus: (id, patch) =>
        set((state) => {
          const buses = { ...state.buses, [id]: { ...state.buses[id], ...patch } }
          if (patch.deviceId) {
            for (const other of Object.keys(buses) as BusId[]) {
              if (other !== id && buses[other].deviceId === patch.deviceId) {
                buses[other] = { ...buses[other], deviceId: '' }
              }
            }
          }
          return { buses }
        }),

      setBusFx: (id, patch) =>
        set((state) => {
          const bus = state.buses[id]
          return { buses: { ...state.buses, [id]: { ...bus, fx: { ...bus.fx, ...patch } } } }
        }),

      setBusEqBand: (id, bandId, patch) =>
        set((state) => {
          const bus = state.buses[id]
          return {
            buses: {
              ...state.buses,
              [id]: {
                ...bus,
                fx: {
                  ...bus.fx,
                  eq: bus.fx.eq.map((band) => (band.id === bandId ? { ...band, ...patch } : band)),
                },
              },
            },
          }
        }),

      selectStrip: (id) => set({ selectedStripId: id, selectionKind: 'strip' }),
      selectBus: (id) => set({ selectedBusId: id, selectionKind: 'bus' }),
      setMultiSelectedStripIds: (ids) => set({ multiSelectedStripIds: ids }),
      clearMultiSelection: () => set({ multiSelectedStripIds: [] }),
      setRackTab: (tab) => set({ rackTab: tab }),
      setMatrixOpen: (matrixOpen) => set({ matrixOpen }),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),

      setStatus: (patch) => set((state) => ({ status: { ...state.status, ...patch } })),
      setRuntimeInfo: (runtimeInfo) => set({ runtimeInfo }),
      setRecorderStatus: (recorderStatus) => set({ recorderStatus }),
      setEngine: (patch) => set((state) => ({ engine: { ...state.engine, ...patch } })),
      setRecorder: (patch) => set((state) => ({ recorder: { ...state.recorder, ...patch } })),
      setAi: (patch) => set((state) => ({ ai: { ...state.ai, ...patch } })),
      setMacros: (macros) => set({ macros }),
      setPresets: (presets) => set({ presets }),
      setMasterEq: (masterEq) => set({ masterEq }),
      setMasterEqBand: (bandId, patch) =>
        set((state) => ({
          masterEq: state.masterEq.map((band) => (band.id === bandId ? { ...band, ...patch } : band)),
        })),
      setMasterEqEnabled: (masterEqEnabled) => set({ masterEqEnabled }),
      setMasterGainDb: (masterGainDb) => set({ masterGainDb }),

      applyPreset: (presetId, stripId) => {
        const state = get()
        const preset = state.presets.find((p) => p.id === presetId)
        if (!preset) return
        const targetId = stripId ?? state.selectedStripId
        const strip = state.strips[targetId]
        if (!strip) return
        const nextFx: StripFx = {
          gate: { ...strip.fx.gate, ...preset.fx.gate },
          compressor: { ...strip.fx.compressor, ...preset.fx.compressor },
          deesser: { ...strip.fx.deesser, ...preset.fx.deesser },
          saturator: { ...strip.fx.saturator, ...preset.fx.saturator },
          eq: preset.fx.eq ? preset.fx.eq.map((band) => ({ ...band })) : strip.fx.eq,
        }
        set({
          strips: {
            ...state.strips,
            [targetId]: { ...strip, fx: nextFx, aiPresetId: preset.ai ? preset.id : null },
          },
          ai: preset.ai ? { ...state.ai, ...preset.ai } : state.ai,
          ...(stripId ? {} : { selectedStripId: targetId }),
        })
      },

      savePreset: (name) => {
        const state = get()
        const strip = state.strips[state.selectedStripId]
        const preset: Preset = {
          id: uid('user'),
          name: name.trim() || t('preset.defaultName'),
          category: 'custom',
          description: t('preset.savedFrom', { name: strip.name }),
          fx: {
            gate: { ...strip.fx.gate },
            compressor: { ...strip.fx.compressor },
            deesser: { ...strip.fx.deesser },
            saturator: { ...strip.fx.saturator },
            eq: strip.fx.eq.map((band) => ({ ...band })),
          },
          ai: { ...state.ai },
          builtin: false,
        }
        set({ presets: [...state.presets, preset] })
      },

      deletePreset: (presetId) =>
        set((state) => ({ presets: state.presets.filter((p) => p.id !== presetId || p.builtin) })),

      addMacro: () =>
        set((state) => ({
          macros: [
            ...state.macros,
            {
              id: uid('macro'),
              label: 'NEW MACRO',
              color: '#a78bfa',
              shortcut: '',
              action: { type: 'mute', target: state.selectedStripId },
              momentary: false,
            },
          ],
        })),

      addSource: (deviceId, name) => {
        const state = get()
        if (state.sourceCount >= STRIP_ORDER.length) return null
        // Prefer a hole left by removeSource: refilling keeps the console
        // compact instead of appending past a visible blank slot. Only holes
        // inside the visible window qualify — the window never widens through
        // a refill (audit-4 #1).
        const vacant = [...state.vacantSlots]
          .sort((a, b) => STRIP_ORDER.indexOf(a) - STRIP_ORDER.indexOf(b))
          .find((id) => visibleStripIds(state.sourceCount, state.vacantSlots).includes(id))
        const id = vacant ?? STRIP_ORDER[visibleStripIds(state.sourceCount, state.vacantSlots).length]
        if (!id) return null
        const strip = state.strips[id]
        // A source added while PANIC owns the mutes stays muted: a fresh
        // channel must never open a hot microphone through the panic latch.
        const panicMuted = panicMuteActive()
        const next: Strip = {
          ...strip,
          deviceId,
          name: name?.trim() || strip.name,
          ...(panicMuted ? { mute: true } : {}),
        }
        // The latch/momentary snapshots cover every slot, so releasing PANIC
        // would otherwise restore the new slot to its recorded pre-panic mute
        // (false) and open a hot microphone. The slot had no voice before the
        // panic: pin it as muted in every owner's baseline.
        if (panicMuted) {
          if (panicSnapshot) {
            panicSnapshot = { ...panicSnapshot, [id]: true }
            storePanicSnapshot(panicSnapshot)
          }
          for (const snap of momentarySnapshots.values()) {
            if (snap.action.type === 'panic' && snap.strips[id]) {
              snap.strips = { ...snap.strips, [id]: { ...snap.strips[id], mute: true } }
            }
          }
        }
        set({
          strips: { ...state.strips, [id]: next },
          sourceCount: state.sourceCount + 1,
          vacantSlots: state.vacantSlots.filter((slot) => slot !== id),
          selectedStripId: id,
          selectionKind: 'strip',
        })
        return id
      },

      removeSource: (id) => {
        const state = get()
        const count = state.sourceCount
        const idx = STRIP_ORDER.indexOf(id)
        // Only a visible ACTIVE source can go: blank holes have nothing to remove.
        if (
          count <= 1 ||
          idx < 0 ||
          id === 'hw1' ||
          state.vacantSlots.includes(id) ||
          !visibleStripIds(count, state.vacantSlots).includes(id)
        )
          return

        const strips = { ...state.strips }
        // No identity shift: the removed slot becomes a blank strip and every
        // other source keeps its slot id. Shifting used to replace a moved
        // strip's routing with fresh defaults and leave VCA groups/macros
        // pointing at content that had moved away — silent data loss.
        strips[id] = { ...makeEmptyStrip(id), ...(panicMuteActive() ? { mute: true } : {}) }

        const stillVisible = visibleStripIds(count, state.vacantSlots)
        const nextSelected =
          state.selectedStripId === id
            ? (stillVisible
                .reverse()
                .find((sid) => sid !== id && strips[sid].deviceId) ?? STRIP_ORDER[Math.max(0, idx - 1)])
            : state.selectedStripId

        set({
          strips,
          sourceCount: count - 1,
          vacantSlots: [...state.vacantSlots.filter((slot) => slot !== id), id],
          multiSelectedStripIds: state.multiSelectedStripIds.filter((sid) => sid !== id),
          selectedStripId: nextSelected,
          selectionKind: state.selectedStripId === id ? 'strip' : state.selectionKind,
          vcaGroups: state.vcaGroups
            .map((group) => ({
              ...group,
              strips: group.strips.filter((sid) => sid !== id),
            }))
            .filter((group) => group.strips.length > 0),
        })
      },

      updateMacro: (id, patch) =>
        set((state) => ({ macros: state.macros.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),

      removeMacro: (id) => set((state) => ({ macros: state.macros.filter((m) => m.id !== id) })),

      runMacro: (id) => {
        const state = get()
        const macro = state.macros.find((m) => m.id === id)
        if (!macro) return
        const action = macro.action
        switch (action.type) {
          case 'panic': {
            // Toggling "any unmuted -> mute everyone" lost the previous mute
            // state: the second press unmuted microphones the user had muted
            // on purpose. Remember the exact state and restore it instead.
            if (panicSnapshot) {
              // Restore only mute, so channel edits made after PANIC survive.
              // A momentary mute/panic still held owns its channels until it is
              // released; un-muting them here was an unexpected hot mic.
              const mutes = panicSnapshot
              const held = [...momentarySnapshots.values()]
              set((current) => ({ strips: applyPanicRestore(current.strips, mutes, held) }))
              panicSnapshot = null
              storePanicSnapshot(null)
              return
            }
            // Capture the value from under any held momentary mute, otherwise
            // releasing that mute later would restore the PANIC-muted value.
            const held = [...momentarySnapshots.values()]
            panicSnapshot = Object.fromEntries(
              Object.entries(state.strips).map(([key, strip]) => [
                key,
                muteBaseline(key as StripId, held, strip.mute),
              ]),
            ) as Record<StripId, boolean>
            storePanicSnapshot(panicSnapshot)
            const strips = Object.fromEntries(
              Object.entries(state.strips).map(([key, strip]) => [key, { ...strip, mute: true }]),
            ) as Record<StripId, Strip>
            set({ strips })
            break
          }
          case 'mute': {
            if (!action.target) return
            const strip = state.strips[action.target]
            // Manual-equivalent mute edits must go through setStrip: while
            // PANIC is latched it restores the pre-panic state and unlatches.
            get().setStrip(action.target, { mute: !strip.mute })
            break
          }
          case 'route': {
            if (!action.target || !action.bus) return
            get().toggleRoute(action.target, action.bus)
            break
          }
          case 'preset': {
            if (typeof action.value === 'string') get().applyPreset(action.value, action.target)
            break
          }
          case 'ai': {
            set({ ai: { ...state.ai, enabled: !state.ai.enabled } })
            break
          }
          case 'gain': {
            if (!action.target || typeof action.value !== 'number') return
            get().setStrip(action.target, { gainDb: action.value })
            break
          }
        }
      },

      pressMacro: (id, source) => {
        const existing = momentarySnapshots.get(id)
        if (existing) {
          // A second source (keyboard + mouse) joins the same hold instead of
          // starting a competing overlay: the baseline stays shared, and the
          // macro must stay held until every source released it.
          existing.sources.add(source)
          return
        }
        const state = get()
        const macro = state.macros.find((m) => m.id === id)
        if (!macro) return
        const held = [...momentarySnapshots.values()]
        const presetTargetId =
          macro.action.type === 'preset' ? macro.action.target ?? state.selectedStripId : undefined
        // Two different presets on one channel are one momentary layer: they
        // must share the original baseline, then release reapplies the preset
        // that is still held instead of leaving the newest one behind.
        const same = held.find((snap) =>
          macro.action.type === 'preset'
            ? snap.action.type === 'preset' && snap.presetTargetId === presetTargetId
            : sameMomentaryTarget(snap.action, macro.action),
        )
        let baseStrips = same?.strips ?? state.strips
        const baseAi = aiBaseline(held, state.ai)
        // A second macro starts from the first macro's baseline, not from the
        // value the first macro just applied. Otherwise releasing the pair in
        // the wrong order makes the original value disappear.
        if (macro.action.type === 'panic' && !same) {
          baseStrips = Object.fromEntries(
            Object.entries(baseStrips).map(([key, strip]) => [
              key,
              { ...strip, mute: muteBaseline(key as StripId, held, strip.mute) },
            ]),
          ) as Record<StripId, Strip>
        }
        if (macro.action.type === 'mute' && macro.action.target && !same) {
          const target = macro.action.target
          baseStrips = {
            ...baseStrips,
            [target]: {
              ...baseStrips[target],
              mute: muteBaseline(target, held, baseStrips[target].mute),
            },
          }
        }
        const preset =
          macro.action.type === 'preset' && typeof macro.action.value === 'string'
            ? state.presets.find((item) => item.id === macro.action.value)
            : undefined
        // A held macro behaves like a hardware button: it *activates* its
        // action, and releasing restores exactly what was there before.
        momentarySnapshots.set(id, {
          sources: new Set<MacroHoldSource>([source]),
          strips: baseStrips,
          ai: baseAi,
          action: macro.action,
          presetTargetId,
          aiKeys: preset?.ai ? Object.keys(preset.ai) : undefined,
          aiPatch: preset?.ai ? { ...preset.ai } : undefined,
        })
        const action = macro.action
        switch (action.type) {
          case 'panic': {
            const strips = Object.fromEntries(
              Object.entries(state.strips).map(([key, strip]) => [key, { ...strip, mute: true }]),
            ) as Record<StripId, Strip>
            set({ strips })
            break
          }
          case 'mute': {
            if (!action.target) return
            set({ strips: { ...state.strips, [action.target]: { ...state.strips[action.target], mute: true } } })
            break
          }
          case 'route': {
            if (!action.target || !action.bus) return
            const strip = state.strips[action.target]
            if (!strip.routing[action.bus]?.on) get().toggleRoute(action.target, action.bus)
            break
          }
          case 'preset': {
            if (typeof action.value === 'string') get().applyPreset(action.value, presetTargetId)
            break
          }
          case 'ai': {
            set({ ai: { ...state.ai, enabled: true } })
            break
          }
          case 'gain': {
            if (!action.target || typeof action.value !== 'number') return
            get().setStrip(action.target, { gainDb: action.value })
            break
          }
        }
      },

      releaseAllMacros: () => {
        for (const [id, snap] of [...momentarySnapshots]) {
          if (!snap.sources.has('panel')) continue
          get().releaseMacro(id, 'panel')
        }
      },

      releaseMacro: (id, source) => {
        const snapshot = momentarySnapshots.get(id)
        if (!snapshot) return
        if (!snapshot.sources.has(source)) return
        // Another source still holds this macro: drop only this source's
        // hold. The overlay and its baseline stay alive until the last one.
        if (snapshot.sources.size > 1) {
          snapshot.sources.delete(source)
          return
        }
        momentarySnapshots.delete(id)
        const held = [...momentarySnapshots.values()]
        const action = snapshot.action
        // Restore only the fields this macro owns. A field another held macro
        // still owns must keep that macro's value, not this snapshot's.
        if (action.type === 'panic') {
          // A latched PANIC still owns every mute: releasing this momentary
          // press must not reveal the microphone underneath it.
          if (panicSnapshot) return
          if (held.some((snap) => snap.action.type === 'panic')) return
          set((current) => ({
            strips: Object.fromEntries(
              Object.entries(current.strips).map(([key, strip]) => {
                const stripId = key as StripId
                if (muteOwnedByHeld(stripId, held)) return [key, strip]
                return [key, { ...strip, mute: snapshot.strips[stripId]?.mute ?? strip.mute }]
              }),
            ) as Record<StripId, Strip>,
          }))
          return
        }
        if (action.type === 'mute') {
          // Latched PANIC or another held mute keeps the channel muted.
          if (panicSnapshot) return
          if (!action.target || muteOwnedByHeld(action.target, held)) return
          const before = snapshot.strips[action.target]
          if (!before) return
          set((current) => ({
            strips: {
              ...current.strips,
              [action.target as StripId]: { ...current.strips[action.target as StripId], mute: before.mute },
            },
          }))
          return
        }
        if (action.type === 'gain') {
          if (!action.target) return
          // Releasing the newest gain macro reveals the value of the previous
          // one that is still held; only the last release restores the original.
          const remaining = held.filter(
            (snap) => snap.action.type === 'gain' && snap.action.target === action.target,
          )
          if (remaining.length > 0) {
            const last = remaining[remaining.length - 1].action
            if (last.type === 'gain' && typeof last.value === 'number') {
              set((current) => ({
                strips: {
                  ...current.strips,
                  [action.target as StripId]: {
                    ...current.strips[action.target as StripId],
                    gainDb: last.value as number,
                  },
                },
              }))
            }
            return
          }
          const before = snapshot.strips[action.target]
          if (!before) return
          set((current) => ({
            strips: {
              ...current.strips,
              [action.target as StripId]: { ...current.strips[action.target as StripId], gainDb: before.gainDb },
            },
          }))
          return
        }
        if (action.type === 'route') {
          if (!action.target || !action.bus) return
          if (held.some((snap) => snap.action.type === 'route' && snap.action.target === action.target && snap.action.bus === action.bus)) return
          const before = snapshot.strips[action.target]?.routing[action.bus]
          if (!before) return
          set((current) => {
            const strip = current.strips[action.target as StripId]
            return {
              strips: {
                ...current.strips,
                [action.target as StripId]: {
                  ...strip,
                  routing: { ...strip.routing, [action.bus as string]: before },
                },
              },
            }
          })
          return
        }
        if (action.type === 'ai') {
          if (aiOwnedByHeld(held)) return
          set((current) => ({ ai: { ...current.ai, enabled: snapshot.ai.enabled } }))
          return
        }
        if (action.type === 'preset') {
          const target = snapshot.presetTargetId
          if (!target) return
          const before = snapshot.strips[target]
          if (!before) return
          const active = held.filter(
            (snap) =>
              snap.action.type === 'preset' &&
              snap.presetTargetId === target &&
              typeof snap.action.value === 'string',
          )
          if (active.length > 0) {
            // Rebuild the channel from the original baseline and replay the
            // presets that are still held, oldest first. The last one wins, so
            // releasing B leaves A active, and releasing A then B returns to
            // the untouched baseline.
            const restoreKeys = (snapshot.aiKeys ?? []).filter(
              (key) => !active.some((snap) => snap.aiKeys?.includes(key)),
            )
            const beforeAi = snapshot.ai as unknown as Record<string, unknown>
            set((current) => {
              const strips = {
                ...current.strips,
                [target]: {
                  ...current.strips[target],
                  fx: structuredClone(before.fx),
                  aiPresetId: before.aiPresetId,
                },
              }
              if (restoreKeys.length === 0) return { strips }
              const ai = { ...current.ai } as unknown as Record<string, unknown>
              for (const key of restoreKeys) ai[key] = beforeAi[key]
              return { strips, ai: ai as unknown as MixerState['ai'] }
            })
            for (const snap of active) {
              if (snap.action.type === 'preset' && typeof snap.action.value === 'string') {
                get().applyPreset(snap.action.value, target)
              }
            }
            // applyPreset clobbers the global AI with the last reapplied
            // preset; the still-held overlays (oldest first) decide what the
            // global AI actually is, so replay them on top.
            set((current) => ({ ai: replayAiOverlays(held, { ...current.ai }) as unknown as MixerState['ai'] }))
            return
          }
          // Restore the keys no still-held AI owner claims, then replay the
          // held overlays (oldest first): releasing one of two AI presets on
          // different channels must leave the other one active, and the last
          // release must return the global AI settings to the pre-press state.
          const heldAiKeys = new Set(held.flatMap((snap) => snap.aiKeys ?? []))
          const restoreKeys = (snapshot.aiKeys ?? []).filter((key) => !heldAiKeys.has(key))
          set((current) => {
            const strips = {
              ...current.strips,
              [target]: { ...current.strips[target], fx: structuredClone(before.fx), aiPresetId: before.aiPresetId },
            }
            const beforeAi = snapshot.ai as unknown as Record<string, unknown>
            const ai = { ...current.ai } as unknown as Record<string, unknown>
            for (const key of restoreKeys) ai[key] = beforeAi[key]
            return { strips, ai: replayAiOverlays(held, ai) as unknown as MixerState['ai'] }
          })
        }
      },

      setVcaGain: (groupId, gainDb) =>
        set((state) => ({
          vcaGroups: state.vcaGroups.map((g) =>
            g.id === groupId ? { ...g, gainDb } : g
          ),
        })),

      setVcaMute: (groupId, mute) =>
        set((state) => ({
          vcaGroups: state.vcaGroups.map((g) =>
            g.id === groupId ? { ...g, mute } : g
          ),
        })),

      vcaAddStrip: (groupId, stripId) =>
        set((state) => ({
          vcaGroups: state.vcaGroups.map((g) => {
            // Remove strip from all groups first (strip can be in at most one group)
            const withoutStrip = { ...g, strips: g.strips.filter((s) => s !== stripId) }
            return g.id === groupId
              ? { ...withoutStrip, strips: [...withoutStrip.strips, stripId] }
              : withoutStrip
          }),
        })),

      vcaRemoveStrip: (groupId, stripId) =>
        set((state) => ({
          vcaGroups: state.vcaGroups.map((g) =>
            g.id === groupId ? { ...g, strips: g.strips.filter((s) => s !== stripId) } : g
          ),
        })),

      vcaRename: (groupId, name) =>
        set((state) => ({
          vcaGroups: state.vcaGroups.map((g) =>
            g.id === groupId ? { ...g, name } : g
          ),
        })),

      setVcaGroups: (vcaGroups) => set({ vcaGroups }),

      resetAll: () => {
        panicSnapshot = null
        storePanicSnapshot(null)
        momentarySnapshots.clear()
        const fresh = makeInitialState()
        set({ ...fresh, theme: get().theme })
        // Undo history from before a full reset must not revive the old
        // mixer state on the next Ctrl+Z.
        window.dispatchEvent(new Event('nexus-mixer:reset'))
      },

      setSourceCount: (count) =>
        set({ sourceCount: Math.max(1, Math.min(count, STRIP_ORDER.length)) }),

      setVacantSlots: (slots) =>
        set({
          vacantSlots: [...new Set(slots)].filter(
            (slot) => STRIP_ORDER.includes(slot) && !get().strips[slot].deviceId,
          ),
        }),

      applyMixerPatch: (patch) =>
        set((state) => {
          const strips = (patch.strips as Record<StripId, Strip> | undefined) ?? state.strips
          return {
            ...patch,
            ...withSoloFlag(strips),
            vacantSlots: Array.isArray(patch.vacantSlots) ? patch.vacantSlots : state.vacantSlots,
          } as never
        }),

      isPanicLatched: () => panicSnapshot !== null,

      discardPanicLatch: () => {
        panicSnapshot = null
        storePanicSnapshot(null)
      },

      reassertMomentary: () => {
        const held = [...momentarySnapshots.values()]
        if (held.length === 0) return
        const state = get()
        let strips = state.strips
        let ai = state.ai
        const presets: Array<{ value: string; target: StripId }> = []
        for (const snap of held) {
          const action = snap.action
          if (action.type === 'mute' && action.target) {
            strips = {
              ...strips,
              [action.target]: { ...strips[action.target], mute: true },
            }
          } else if (action.type === 'panic') {
            strips = Object.fromEntries(
              Object.entries(strips).map(([key, strip]) => [key, { ...strip, mute: true }]),
            ) as Record<StripId, Strip>
          } else if (action.type === 'ai') {
            ai = { ...ai, enabled: true }
          } else if (action.type === 'gain' && action.target && typeof action.value === 'number') {
            strips = {
              ...strips,
              [action.target]: { ...strips[action.target], gainDb: action.value },
            }
          } else if (action.type === 'route' && action.target && action.bus) {
            strips = {
              ...strips,
              [action.target]: {
                ...strips[action.target],
                routing: {
                  ...strips[action.target].routing,
                  [action.bus]: { ...strips[action.target].routing[action.bus], on: true },
                },
              },
            }
          } else if (
            action.type === 'preset' &&
            typeof action.value === 'string' &&
            snap.presetTargetId
          ) {
            presets.push({ value: action.value, target: snap.presetTargetId })
          }
        }
        set({ strips, ai })
        // A held preset macro owns its channel's fx chain the way
        // mute/panic/gain/route own their fields: a bulk state change (scene
        // or preset apply) must not overwrite what the held macro applied,
        // otherwise release would restore a baseline that was already clobbered.
        // Press order decides the winner, oldest-first, last one wins.
        for (const { value, target } of presets) {
          if (get().strips[target]) get().applyPreset(value, target)
        }
        if (presets.length > 0) {
          // applyPreset clobbers the global AI with the last reapplied preset;
          // the still-held overlays (oldest first) decide what the global AI
          // actually is, exactly like releaseMacro does.
          set((current) => ({ ai: replayAiOverlays(held, { ...current.ai }) as unknown as MixerState['ai'] }))
        }
      },
    }),
    {
      name: 'nexus-mixer.state',
      version: 3,
      storage: createJSONStorage(() => createDebouncedStorage(localStorage)),
      migrate: (persisted) => {
        const state = persisted as { theme?: Theme }
        // Saved 0.3.x builds used `dark` for the matte studio surface. Promote
        // that save to the new explicit `studio` skin instead of surprising the
        // user with the new glass skin after an update.
        if (!state.theme || state.theme === 'dark') state.theme = 'studio'
        if (state.theme !== 'studio' && state.theme !== 'light') state.theme = 'studio'
        return state
      },
      partialize: (state) => ({
        strips: state.strips,
        sourceCount: state.sourceCount,
        vacantSlots: state.vacantSlots,
        buses: state.buses,
        engine: state.engine,
        recorder: state.recorder,
        ai: state.ai,
        aiModels: state.aiModels,
        presets: state.presets,
        macros: state.macros,
        vcaGroups: state.vcaGroups,
        masterEq: state.masterEq,
        masterEqEnabled: state.masterEqEnabled,
        masterGainDb: state.masterGainDb,
        theme: state.theme,
        selectedStripId: state.selectedStripId,
        selectedBusId: state.selectedBusId,
        selectionKind: state.selectionKind,
        rackTab: state.rackTab,
        matrixOpen: state.matrixOpen,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          applyTheme(state.theme)
          // Older saves predate the local voice engine. Fill the new fields
          // instead of letting `undefined` disable the source selector.
          state.ai = { ...defaultAi, ...state.ai }
          if (!state.ai.source) state.ai.source = 'hw1'
          // Migration: older saves keep 5 buses (A1-B2), the new ones keep 15 (A1-B12)
          // Add the missing B3-B12 buses and their routes.
          const freshBuses = makeBuses()
          if (state.buses) {
            for (const id of BUS_ORDER) {
              if (!state.buses[id]) {
                state.buses[id] = freshBuses[id]
              }
            }
          }
          if (state.strips) {
            const freshStrips = makeStrips()
            for (const id of STRIP_ORDER) {
              if (!state.strips[id]) state.strips[id] = freshStrips[id]
            }
            for (const strip of Object.values(state.strips)) {
              strip.color = migrateColor(strip.color)
              if (strip.routing) {
                for (const bus of BUS_ORDER) {
                  if (!strip.routing[bus]) {
                    strip.routing[bus] = { on: false, levelDb: 0 }
                  }
                }
              }
            }
          }
          if (typeof state.sourceCount !== 'number') state.sourceCount = 5
          state.sourceCount = Math.max(1, Math.min(state.sourceCount, STRIP_ORDER.length))
          if (state.buses) {
            for (const bus of Object.values(state.buses)) {
              bus.color = migrateColor(bus.color)
            }
          }
          // Keep the built-in velvet preset in sync with the current hum
          // notches, so recalling it cannot reintroduce the 120 Hz drone.
          if (state.presets) {
            for (const preset of state.presets) {
              if (preset.id === 'velvet') preset.fx = makeVelvetVoiceFx()
            }
          }
        }
      },
    },
  ),
)

/**
 * Visible source slots (audit-4 #1): the active sources plus every blank hole
 * a removal left in front of the last active source. Slicing by
 * `sourceCount` alone used to hide the LAST active channel behind a hole and
 * keep its device running while no strip was rendered for it.
 */
export function visibleStripIds(sourceCount: number, vacantSlots: readonly StripId[]): StripId[] {
  const sources = Math.max(1, Math.min(sourceCount, STRIP_ORDER.length))
  let count = sources
  for (let pass = 0; pass < STRIP_ORDER.length; pass++) {
    const holes = vacantSlots.filter((id) => {
      const index = STRIP_ORDER.indexOf(id)
      return index >= 0 && index < count
    }).length
    const next = Math.min(STRIP_ORDER.length, sources + holes)
    if (next === count) break
    count = next
  }
  return STRIP_ORDER.slice(0, count)
}

/** Effective mute considering the global solo state and its VCA group. */
export const isStripAudible = (strip: Strip, soloActive: boolean, vcaMute = false): boolean =>
  !strip.mute && !vcaMute && (!soloActive || strip.solo)

/** Gain offset and mute contributed by the strip's VCA group. */
export const stripVcaState = (
  stripId: StripId,
  vcaGroups: VcaGroup[],
): { gainDb: number; mute: boolean; group: VcaGroup | null } => {
  const group = vcaGroups.find((candidate) => candidate.strips.includes(stripId)) ?? null
  return { gainDb: group?.gainDb ?? 0, mute: group?.mute ?? false, group }
}

export const selectedStrip = (state: MixerStore): Strip => state.strips[state.selectedStripId]
