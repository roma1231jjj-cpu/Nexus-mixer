import { useEffect, useRef } from 'react'
import { Suspense, lazy } from 'react'
import { Music, Square, X } from '../../ui/icons'
import { useMixer } from '../../store/useMixer'
import { useUi } from '../../store/useUi'
import { StripFx } from './StripFx'
import { BusFx } from './BusFx'
import { MacroPanel } from './MacroPanel'
import { GlobalEq } from './GlobalEq'
import { ScenePanel } from './ScenePanel'
import { MidiLearnPanel } from '../MidiLearnPanel'
import { VcaPanel } from './VcaPanel'
import { PanelSkeleton } from '../PanelSkeleton'
import { useT, type TKey } from '../../i18n'
import { usePanelClass, useVeilClass } from '../../lib/panelFx'
import type { Bus, Strip } from '../../types'

const AiPanel = lazy(() => import('./AiPanel'))
const RecordPanel = lazy(() => import('./RecordPanel'))
const SoundPlayer = lazy(() => import('./SoundPlayer'))

const TITLES: Record<string, TKey> = {
  fx: 'rack.title.fx',
  ai: 'rack.title.ai',
  macros: 'rack.title.macros',
  record: 'rack.title.record',
  sound: 'rack.title.sound',
  groups: 'rack.title.groups',
}

const ALL_TABS = ['fx', 'ai', 'macros', 'record', 'sound', 'groups'] as const
type RackTab = (typeof ALL_TABS)[number]

function RackPaneContent({ tab, selectionKind, strip, bus }: {
  tab: RackTab
  selectionKind: 'strip' | 'bus'
  strip: Strip
  bus: Bus
}) {
  switch (tab) {
    case 'fx':
      return selectionKind === 'strip' ? (
        <>
          <div className="rack-target">
            <span
              className="rack-dot"
              style={{ background: strip.color, boxShadow: `0 0 10px ${strip.color}` }}
              aria-hidden="true"
            />
            <span className="rack-target-name">{strip.name}</span>
            <span className="rack-target-kind">STRIP</span>
          </div>
          <StripFx strip={strip} />
          <MidiLearnPanel />
          <GlobalEq />
        </>
      ) : (
        <>
          <div className="rack-target">
            <span
              className="rack-dot"
              style={{ background: bus.color, boxShadow: `0 0 10px ${bus.color}` }}
              aria-hidden="true"
            />
            <span className="rack-target-name">{bus.name}</span>
            <span className="rack-target-kind">BUS {bus.id}</span>
          </div>
          <BusFx bus={bus} />
          <MidiLearnPanel />
          <GlobalEq />
        </>
      )
    case 'ai':
      return <AiPanel />
    case 'macros':
      return (
        <>
          <MacroPanel />
          <ScenePanel />
        </>
      )
    case 'record':
      return <RecordPanel />
    case 'sound':
      return <SoundPlayer />
    case 'groups':
      return <VcaPanel />
    default:
      return null
  }
}

/**
 * Rack dock with KEEP-ALIVE tab panes.
 *
 * Measured (headless, prod build): mounting an FX or Pads pane cost
 * 150–180 ms of style/layout recalc per switch — the whole panel subtree is
 * rebuilt and the board restyles. Panes are now mounted once on first visit
 * and toggled with `display`, so a visited tab switches in single-digit
 * milliseconds; the `panelIn` entrance is replayed manually so the motion
 * stays visible. Hidden panes are inert enough: their subscriptions still
 * run, but hidden canvases skip drawing (see SpectrumAnalyzer).
 */
export function RackDock({ onClose }: { onClose: () => void }) {
  const t = useT()
  const tab = useMixer((s) => s.rackTab)
  const selectionKind = useMixer((s) => s.selectionKind)
  const strip = useMixer((s) => s.strips[s.selectedStripId])
  const bus = useMixer((s) => s.buses[s.selectedBusId])

  const target = selectionKind === 'strip' ? strip : bus
  const title =
    tab === 'fx'
      ? selectionKind === 'strip'
        ? t('rack.title.fx')
        : t('rack.title.out')
      : t(TITLES[tab] ?? 'rack.title.rack')
  const sub =
    tab === 'fx'
      ? selectionKind === 'strip'
        ? t('rack.sub.strip', { name: strip.name })
        : t('bus.hint', { id: bus.id, name: bus.name })
      : tab === 'ai'
        ? t('rack.sub.ai')
        : tab === 'record'
          ? t('rack.sub.record')
          : t('rack.sub.session')

  const activeTab = (ALL_TABS as readonly string[]).includes(tab) ? (tab as RackTab) : 'fx'
  const visitedRef = useRef<Set<RackTab>>(new Set([activeTab]))
  visitedRef.current.add(activeTab)
  const paneRefs = useRef(new Map<RackTab, HTMLDivElement | null>())

  // Prefetch the lazy panes once the dock is open, so the first click on
  // Voice/Rec/Pads does not pay the chunk parse.
  useEffect(() => {
    const idle = (run: () => void) => {
      const w = window as unknown as { requestIdleCallback?: (cb: () => void) => number }
      if (w.requestIdleCallback) w.requestIdleCallback(run)
      else setTimeout(run, 200)
    }
    idle(() => {
      void import('./AiPanel')
      void import('./RecordPanel')
      void import('./SoundPlayer')
    })
  }, [])

  // Replay the entrance animation when the visible pane changes without
  // remounting it (keep-alive).
  useEffect(() => {
    const pane = paneRefs.current.get(activeTab)
    if (!pane) return
    pane.style.animation = 'none'
    void pane.offsetWidth
    pane.style.animation = ''
  }, [activeTab])

  const sequencerRunning = useUi((s) => s.sequencerRunning)
  const sequencerStopAll = useUi((s) => s.sequencerStopAll)
  const sequencerVisible = sequencerRunning && activeTab !== 'sound'
  const dockClass = usePanelClass('rack-dock')
  const veilClass = useVeilClass('rack-scrim')

  return (
    <>
      <button type="button" className={veilClass} aria-label={t('app.closePanel')} onClick={onClose} />
      <aside className={dockClass} aria-label={t('rack.panelAria')}>
      <div className="rack-content">
        <header className="rack-header">
          <div className="rack-header-titles">
            <span className="rack-title">{title}</span>
            <span className="rack-sub">{sub}</span>
          </div>
          {sequencerVisible ? (
            <span className="rack-seq-badge">
              <Music size={11} aria-hidden="true" />
              <span>{t('rack.seqPlaying')}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label={t('rack.seqStopAll')}
                data-tip={t('rack.seqStopAll')}
                onClick={() => {
                  if (sequencerStopAll) sequencerStopAll()
                }}
              >
                <Square size={12} />
              </button>
            </span>
          ) : null}
          <span className="rack-selection-dot" style={{ background: activeTab === 'fx' ? target.color : 'var(--accent)' }} />
          <button
            type="button"
            className="icon-btn rack-close"
            onClick={onClose}
            aria-label={t('app.closePanel')}
            data-tip={t('rack.closeTip')}
          >
            <X size={16} />
          </button>
        </header>
        <div className="rack-body">
          {ALL_TABS.filter((candidate) => visitedRef.current.has(candidate)).map((candidate) => {
            const active = candidate === activeTab
            return (
              <div
                key={candidate}
                className={`rack-pane${active ? ' active' : ''}`}
                hidden={!active}
                ref={(el) => {
                  paneRefs.current.set(candidate, el)
                }}
              >
                <Suspense fallback={<PanelSkeleton />}>
                  <RackPaneContent tab={candidate} selectionKind={selectionKind} strip={strip} bus={bus} />
                </Suspense>
              </div>
            )
          })}
        </div>
      </div>
    </aside>
    </>
  )
}

export default RackDock
