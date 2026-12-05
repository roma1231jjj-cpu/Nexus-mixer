import { describe, expect, it } from 'vitest'
import { makeBuses, makeStrips } from '../data/defaults'
import { applyIntents, parseIntent, type ApplyCtx } from './intentParser'

function makeCtx(onBusFx: (id: string) => void): ApplyCtx {
  return {
    setStrip: () => {},
    setStripFx: () => {},
    setStripEqBand: () => {},
    setBusFx: (id) => onBusFx(id),
    setBusEqBand: () => {},
    setBus: () => {},
    findDisabledStripBand: () => null,
    findDisabledBusBand: () => null,
    notify: () => {},
  }
}

describe('applyIntents', () => {
  it('applies bus changes to every cable the channel feeds', () => {
    const strip = makeStrips().hw1
    const buses = makeBuses()
    const targets = [buses.A1, buses.B1, buses.B2]
    const touched: string[] = []

    const result = applyIntents(
      parseIntent('добавь эха'),
      strip,
      targets,
      makeCtx((id) => touched.push(id)),
      'strip',
    )

    expect(result.details.length).toBeGreaterThan(0)
    expect(new Set(touched)).toEqual(new Set(['A1', 'B1', 'B2']))
  })

  it('does not touch a channel when a bus is the selected target', () => {
    const strip = makeStrips().hw1
    const buses = makeBuses()
    let stripChanges = 0

    const ctx = makeCtx(() => {})
    ctx.setStrip = () => {
      stripChanges += 1
    }

    const result = applyIntents(parseIntent('громче'), strip, [buses.A1], ctx, 'bus')

    expect(stripChanges).toBe(0)
    expect(result.details).toHaveLength(0)
  })
})
