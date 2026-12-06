import { create } from 'zustand'
import { useMixer } from './useMixer'
import { removeSourceConfirmSkipped } from '../lib/removeConfirm'
import type { MixerState, StripId } from '../types'

type RackTab = MixerState['rackTab']

interface UiState {
  rackOpen: boolean
  guideOpen: boolean
  toast: { id: number; text: string } | null
  /** Strip awaiting removal confirmation (RemoveSourceDialog). */
  removeCandidate: StripId | null
  setRackOpen: (open: boolean) => void
  toggleRack: () => void
  openRack: (tab?: RackTab) => void
  setGuideOpen: (open: boolean) => void
  notify: (text: string) => void
  requestRemoveSource: (id: StripId) => void
  closeRemoveSource: () => void
  /** Step sequencer keeps playing in hidden keep-alive panes (audit-3 #12). */
  sequencerRunning: boolean
  sequencerStopAll: (() => void) | null
  setSequencerRunning: (running: boolean) => void
  setSequencerStopAll: (stop: (() => void) | null) => void
}

let toastCounter = 0

export const useUi = create<UiState>((set) => ({
  rackOpen: false,
  guideOpen: false,
  toast: null,
  sequencerRunning: false,
  sequencerStopAll: null,
  setRackOpen: (rackOpen) => {
    if (rackOpen) {
      const mixer = useMixer.getState()
      mixer.setMatrixOpen(false)
      mixer.setSettingsOpen(false)
    }
    set({ rackOpen })
  },
  toggleRack: () =>
    set((s) => {
      if (!s.rackOpen) {
        const mixer = useMixer.getState()
        mixer.setMatrixOpen(false)
        mixer.setSettingsOpen(false)
      }
      return { rackOpen: !s.rackOpen }
    }),
  openRack: (tab) => {
    if (tab) useMixer.getState().setRackTab(tab)
    const mixer = useMixer.getState()
    mixer.setMatrixOpen(false)
    mixer.setSettingsOpen(false)
    set({ rackOpen: true })
  },
  setGuideOpen: (guideOpen) => set({ guideOpen }),
  removeCandidate: null,
  requestRemoveSource: (id) => {
    if (removeSourceConfirmSkipped()) {
      useMixer.getState().removeSource(id)
      return
    }
    set({ removeCandidate: id })
  },
  closeRemoveSource: () => set({ removeCandidate: null }),
  setSequencerRunning: (sequencerRunning) => set({ sequencerRunning }),
  setSequencerStopAll: (sequencerStopAll) => set({ sequencerStopAll }),
  notify: (text) => {
    const id = ++toastCounter
    set({ toast: { id, text } })
    setTimeout(() => {
      set((s) => (s.toast?.id === id ? { toast: null } : s))
    }, 2400)
  },
}))
