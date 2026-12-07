import { useCallback, useEffect, useRef } from 'react'
import { useMixer } from '../store/useMixer'
import {
  applyMixerSnapshot,
  captureMixer,
  mixerFingerprint,
  useUndoRedo,
  type MixerSnapshotState,
} from './undoRedo'

const isTyping = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

/**
 * Store slices the undo history covers. Every action replaces these immutably,
 * so a reference comparison is enough to spot a real change — no JSON
 * fingerprint or deep clone per state update (audit-3, optimization). Status,
 * meters and telemetry live in other slices and never enter the history.
 */
const TRACKED_KEYS = [
  'strips',
  'buses',
  'masterEq',
  'masterEqEnabled',
  'masterGainDb',
  'vcaGroups',
  'ai',
  'engine',
  'recorder',
  'macros',
  'presets',
  'sourceCount',
  'vacantSlots',
] as const

function trackedRefsChanged(next: unknown, previous: unknown): boolean {
  for (const key of TRACKED_KEYS) {
    if ((next as Record<string, unknown>)[key] !== (previous as Record<string, unknown>)[key]) return true
  }
  return false
}

/**
 * Wires mixer changes into the undo history.
 *
 * Every editable parameter is covered now (faders, pan, mute/solo, routing,
 * names, FX, buses, master EQ/gain, VCA). The pre-change state is captured once
 * per burst of edits and committed after the user pauses, so Ctrl+Z restores
 * the value a control had before the drag.
 */
export function useUndoRedoIntegration() {
  const { capture, undo, redo, canUndo, canRedo, reset } = useUndoRedo()
  const timerRef = useRef<number | null>(null)
  const pendingRef = useRef<MixerSnapshotState | null>(null)
  const applyingRef = useRef(false)
  const fingerprintRef = useRef<string>('')
  useEffect(() => {
    const state = useMixer.getState()
    fingerprintRef.current = mixerFingerprint(state)

    // "Reset all" starts a clean history: the pre-reset stack is dropped.
    const onReset = () => {
      pendingRef.current = null
      if (timerRef.current) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      reset()
    }
    window.addEventListener('nexus-mixer:reset', onReset)

    const unsubscribe = useMixer.subscribe((next, previous) => {
      if (applyingRef.current) return
      // Cheap reference comparison first: telemetry and status updates recreate
      // their own slices only, so they cost one loop here instead of a
      // structuredClone + JSON.stringify of the whole mixer.
      if (!trackedRefsChanged(next, previous)) return
      // Remember only the state before the first change of this burst.
      // Zustand gives us the previous state; reading the store here would
      // already contain the change and make the first Ctrl+Z a no-op.
      if (!pendingRef.current) {
        pendingRef.current = captureMixer(previous)
      }
      if (timerRef.current) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        if (pendingRef.current) capture(pendingRef.current)
        pendingRef.current = null
        timerRef.current = null
      }, 320)
    })

    return () => {
      unsubscribe()
      if (timerRef.current) window.clearTimeout(timerRef.current)
      window.removeEventListener('nexus-mixer:reset', onReset)
    }
  }, [capture, reset])

  const currentSnapshot = useCallback((): MixerSnapshotState => captureMixer(useMixer.getState()), [])

  const applySnapshot = useCallback((snapshot: MixerSnapshotState) => {
    applyingRef.current = true
    try {
      applyMixerSnapshot(snapshot, useMixer.getState())
      // Same rule as scenes and full presets: a held momentary mute owns its
      // field even over an undo (audit-4 #5).
      useMixer.getState().reassertMomentary()
    } finally {
      fingerprintRef.current = mixerFingerprint(useMixer.getState())
      applyingRef.current = false
    }
  }, [])

  const flushPending = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const pending = pendingRef.current
    pendingRef.current = null
    if (pending) capture(pending)
  }, [capture])

  const handleUndo = useCallback(() => {
    flushPending()
    const snapshot = undo(currentSnapshot())
    if (!snapshot) return false
    applySnapshot(snapshot)
    return true
  }, [flushPending, undo, currentSnapshot, applySnapshot])

  const handleRedo = useCallback(() => {
    flushPending()
    const snapshot = redo(currentSnapshot())
    if (!snapshot) return false
    applySnapshot(snapshot)
    return true
  }, [flushPending, redo, currentSnapshot, applySnapshot])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
        event.preventDefault()
        handleUndo()
      } else if (
        (event.metaKey || event.ctrlKey) &&
        (event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey))
      ) {
        event.preventDefault()
        handleRedo()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [handleUndo, handleRedo])

  return { handleUndo, handleRedo, flushPending, canUndo, canRedo }
}
