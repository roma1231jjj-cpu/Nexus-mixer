import { describe, expect, it } from 'vitest'
import { METER_CEIL_DB, METER_FLOOR_DB, METER_TICKS_DB, posFromDb } from './meterScale'

describe('meterScale', () => {
  it('maps the zone edges to the track gradient stops', () => {
    // The CSS ladder is hard-stopped at 58% and 80%; the anchors must agree.
    expect(posFromDb(-18)).toBeCloseTo(0.58, 5)
    expect(posFromDb(-6)).toBeCloseTo(0.8, 5)
    expect(posFromDb(0)).toBeCloseTo(0.95, 5)
  })

  it('clamps and keeps the scale monotonic', () => {
    expect(posFromDb(METER_FLOOR_DB - 10)).toBe(0)
    expect(posFromDb(METER_CEIL_DB + 10)).toBe(1)
    let prev = -1
    for (let db = METER_FLOOR_DB; db <= METER_CEIL_DB; db += 0.5) {
      const pos = posFromDb(db)
      expect(pos).toBeGreaterThanOrEqual(prev)
      prev = pos
    }
  })

  it('tick marks land on real scale positions', () => {
    for (const db of METER_TICKS_DB) {
      const pos = posFromDb(db)
      expect(pos).toBeGreaterThan(0)
      expect(pos).toBeLessThanOrEqual(1)
    }
    expect(posFromDb(-54)).toBeLessThan(posFromDb(-6))
  })
})
