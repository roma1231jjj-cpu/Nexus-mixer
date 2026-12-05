import { useEffect, useRef } from 'react'
import { clamp } from '../lib/format'
import { meterTarget, type MeterSource } from './meterBus'
import { subscribeMeter } from './meterLoop'

export interface MeterRefs {
  left: React.RefObject<HTMLSpanElement | null>
  right: React.RefObject<HTMLSpanElement | null>
  peakLeft: React.RefObject<HTMLSpanElement | null>
  peakRight: React.RefObject<HTMLSpanElement | null>
  db: React.RefObject<HTMLSpanElement | null>
}

/** Ballistics in seconds; the engine already releases peaks at 24 dB/s. */
const ATTACK_TAU = 0.015
const RELEASE_TAU = 0.25
const PEAK_FALL_PER_SEC = 0.42

const alpha = (delta: number, tau: number): number => 1 - Math.exp(-delta / tau)

/**
 * Drives a stereo meter from the real engine when the Tauri bridge is live and
 * falls back to a deterministic voice-like simulation in the browser.
 *
 * `source` selects a strip/bus from the latest `get_meter_levels` snapshot.
 * All meters share one requestAnimationFrame loop; smoothing is frame-rate
 * independent, and vertical bars move through `scaleY` on a top-anchored
 * shade so the compositor does the work instead of the layout engine.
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
    let levelL = 0
    let levelR = 0
    let holdL = 0
    let holdR = 0
    let wroteL = -1
    let wroteR = -1
    let wrotePeakL = -1
    let wrotePeakR = -1
    let wroteDb = ''
    let lastDbAt = 0
    let started = performance.now()

    return subscribeMeter((now, delta) => {
      const t = (now - started) / 1000
      let targetL = 0
      let targetR = 0

      if (active) {
        const real = meterTarget(source)
        if (real !== null) {
          targetL = real
          targetR = real
        } else {
          const voice =
            0.52 +
            0.22 * Math.sin(t * 2.1 + seed * 1.7) +
            0.12 * Math.sin(t * 5.3 + seed * 2.3) +
            0.07 * Math.sin(t * 11.9 + seed * 3.1)
          const syllables = Math.pow(Math.max(0, Math.sin(t * 3.4 + seed)), 2.5) * 0.24
          // Deterministic texture: a jittering random() made the demo bars look
          // broken when the real engine was not available.
          const texture = 0.035 * Math.sin(t * 37.0 + seed * 5.7)
          targetL = clamp(voice + syllables + texture, 0.02, 1)
          targetR = clamp(voice + syllables * 0.92 - texture, 0.02, 1)
        }
      }

      const up = alpha(delta, ATTACK_TAU)
      const down = alpha(delta, RELEASE_TAU)
      levelL += (targetL - levelL) * (targetL > levelL ? up : down)
      levelR += (targetR - levelR) * (targetR > levelR ? up : down)

      const fall = delta * PEAK_FALL_PER_SEC
      holdL = Math.max(levelL, holdL - fall)
      holdR = Math.max(levelR, holdR - fall)

      const resting = !active && levelL < 0.0008 && levelR < 0.0008 && holdL < 0.0008 && holdR < 0.0008
      if (resting) {
        if (wroteL !== 0) {
          if (left.current) left.current.style.transform = 'scaleY(1)'
          if (right.current) right.current.style.transform = 'scaleY(1)'
          wroteL = 0
          wroteR = 0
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

      if (orientation === 'horizontal') {
        if (left.current && Math.abs(levelL - wroteL) > 0.0015) {
          left.current.style.transform = `scaleX(${levelL.toFixed(3)})`
          wroteL = levelL
        }
        if (right.current && Math.abs(levelR - wroteR) > 0.0015) {
          right.current.style.transform = `scaleX(${levelR.toFixed(3)})`
          wroteR = levelR
        }
      } else {
        if (left.current && Math.abs(levelL - wroteL) > 0.0015) {
          left.current.style.transform = `scaleY(${(1 - levelL).toFixed(3)})`
          wroteL = levelL
        }
        if (right.current && Math.abs(levelR - wroteR) > 0.0015) {
          right.current.style.transform = `scaleY(${(1 - levelR).toFixed(3)})`
          wroteR = levelR
        }
        if (peakLeft.current && Math.abs(holdL - wrotePeakL) > 0.0015) {
          peakLeft.current.style.bottom = `${(holdL * 100).toFixed(1)}%`
          wrotePeakL = holdL
        }
        if (peakRight.current && Math.abs(holdR - wrotePeakR) > 0.0015) {
          peakRight.current.style.bottom = `${(holdR * 100).toFixed(1)}%`
          wrotePeakR = holdR
        }
      }

      // Text is the most expensive write; a 10 Hz cadence is plenty for a peak
      // readout and avoids re-layout on every animation frame.
      if (db.current && now - lastDbAt > 100) {
        lastDbAt = now
        const peakDb = -60 + holdL * 60
        const text = holdL < 0.01 ? 'PK −∞' : `PK ${peakDb > 0 ? '+' : ''}${peakDb.toFixed(1)}`
        if (text !== wroteDb) {
          db.current.textContent = text
          wroteDb = text
        }
      }
    })
  }, [active, seed, orientation, source?.kind, source?.index])

  return { left, right, peakLeft, peakRight, db }
}
