import { useEffect, useRef } from 'react'
import { posFromDb } from './meterScale'
import { meterLevelDb, type MeterSource } from './meterBus'
import { subscribeMeter } from './meterLoop'

export interface MeterRefs {
  left: React.RefObject<HTMLSpanElement | null>
  right: React.RefObject<HTMLSpanElement | null>
  peakLeft: React.RefObject<HTMLSpanElement | null>
  peakRight: React.RefObject<HTMLSpanElement | null>
  db: React.RefObject<HTMLSpanElement | null>
}

/**
 * Ballistics in seconds, applied in the dB domain so both the fill and the
 * PK hold read true levels. 8 ms attack / 180 ms release reads as "responsive"
 * on speech transients without flicker.
 */
const ATTACK_TAU = 0.008
const RELEASE_TAU = 0.18
/** PK hold falls at 20 dB/s, matching the classic PPM convention. */
const PEAK_FALL_DB_PER_SEC = 20

const alpha = (delta: number, tau: number): number => 1 - Math.exp(-delta / tau)

/**
 * Drives a stereo meter from the real engine when the Tauri bridge is live and
 * falls back to a deterministic voice-like simulation in the browser.
 *
 * `source` selects a strip/bus from the latest `get_meter_levels` snapshot.
 * All meters share one requestAnimationFrame loop; smoothing is frame-rate
 * independent, and vertical bars move through `scaleY` on a top-anchored
 * shade so the compositor does the work instead of the layout engine.
 * Positions go through `posFromDb` so the compressed scale (red from −6 dB)
 * is identical for fill, peak marker and readout.
 */
export const useMeter = (
  active: boolean,
  seed = 0,
  orientation: 'vertical' | 'horizontal' = 'vertical',
  source?: MeterSource,
): MeterRefs => {
  const left = useRef<HTMLSpanElement | null>(null)
  const right = useRef<HTMLSpanElement | null>(null)
  const peakLeft = useRef<HTMLSpanElement | null>(null)
  const peakRight = useRef<HTMLSpanElement | null>(null)
  const db = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    let levelL = -90
    let levelR = -90
    let holdL = -90
    let holdR = -90
    let wrotePosL = -1
    let wrotePosR = -1
    let wrotePeakL = -1
    let wrotePeakR = -1
    let wroteDb = ''
    let lastDbAt = 0
    let started = performance.now()

    return subscribeMeter((now, delta) => {
      const t = (now - started) / 1000
      let targetL = -90
      let targetR = -90

      if (active) {
        const realL = meterLevelDb(source)
        if (realL !== null) {
          targetL = realL
          targetR = realL
        } else {
          // Deterministic voice-like simulation in the dB domain: speech
          // sits around −20 dBFS with syllable peaks brushing −6.
          const voice = 0.52 + 0.22 * Math.sin(t * 2.1 + seed * 1.7) + 0.12 * Math.sin(t * 5.3 + seed * 2.3)
          const syllables = Math.pow(Math.max(0, Math.sin(t * 3.4 + seed)), 2.5) * 0.24
          const texture = 0.035 * Math.sin(t * 37.0 + seed * 5.7)
          targetL = -55 + Math.max(0, Math.min(1, voice + syllables + texture)) * 52
          targetR = -55 + Math.max(0, Math.min(1, voice + syllables * 0.92 - texture)) * 52
        }
      }

      const up = alpha(delta, ATTACK_TAU)
      const down = alpha(delta, RELEASE_TAU)
      levelL += (targetL - levelL) * (targetL > levelL ? up : down)
      levelR += (targetR - levelR) * (targetR > levelR ? up : down)

      const fall = delta * PEAK_FALL_DB_PER_SEC
      holdL = Math.max(levelL, holdL - fall)
      holdR = Math.max(levelR, holdR - fall)

      const posL = posFromDb(levelL)
      const posR = posFromDb(levelR)
      const peakPosL = posFromDb(holdL)
      const peakPosR = posFromDb(holdR)

      const resting = !active && holdL < -59.7 && holdR < -59.7
      if (resting) {
        if (wrotePosL !== 0) {
          if (left.current) left.current.style.transform = 'scaleY(1)'
          if (right.current) right.current.style.transform = 'scaleY(1)'
          wrotePosL = 0
          wrotePosR = 0
        }
        if (wrotePeakL !== 0) {
          if (peakLeft.current) peakLeft.current.style.bottom = '0%'
          if (peakRight.current) peakRight.current.style.bottom = '0%'
          wrotePeakL = 0
          wrotePeakR = 0
        }
        if (wroteDb !== '') {
          if (db.current) db.current.textContent = 'PK −∞'
          wroteDb = ''
        }
        return
      }

      // Every frame writes the compositor transform; the tiny threshold only
      // skips rounds where the serialized value would be identical anyway.
      if (orientation === 'horizontal') {
        if (left.current && Math.abs(posL - wrotePosL) > 0.0005) {
          left.current.style.transform = `scaleX(${posL.toFixed(4)})`
          wrotePosL = posL
        }
        if (right.current && Math.abs(posR - wrotePosR) > 0.0005) {
          right.current.style.transform = `scaleX(${posR.toFixed(4)})`
          wrotePosR = posR
        }
      } else {
        if (left.current && Math.abs(posL - wrotePosL) > 0.0005) {
          left.current.style.transform = `scaleY(${(1 - posL).toFixed(4)})`
          wrotePosL = posL
        }
        if (right.current && Math.abs(posR - wrotePosR) > 0.0005) {
          right.current.style.transform = `scaleY(${(1 - posR).toFixed(4)})`
          wrotePosR = posR
        }
        if (peakLeft.current && Math.abs(peakPosL - wrotePeakL) > 0.0005) {
          peakLeft.current.style.bottom = `${(peakPosL * 100).toFixed(2)}%`
          wrotePeakL = peakPosL
        }
        if (peakRight.current && Math.abs(peakPosR - wrotePeakR) > 0.0005) {
          peakRight.current.style.bottom = `${(peakPosR * 100).toFixed(2)}%`
          wrotePeakR = peakPosR
        }
      }

      // Text is the most expensive write; a 10 Hz cadence is plenty for a peak
      // readout and avoids re-layout on every animation frame.
      if (db.current && now - lastDbAt > 100) {
        lastDbAt = now
        const peak = Math.max(holdL, holdR)
        const text = peak < -59 ? 'PK −∞' : `PK ${peak > 0 ? '+' : ''}${peak.toFixed(1)}`
        if (text !== wroteDb) {
          db.current.textContent = text
          wroteDb = text
        }
      }
    })
  }, [active, seed, orientation, source?.kind, source?.index])

  return { left, right, peakLeft, peakRight, db }
}
