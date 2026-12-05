/**
 * One requestAnimationFrame loop for every meter on the console.
 *
 * Each `useMeter` used to run its own RAF loop, so twenty meters scheduled
 * twenty callbacks per frame even when nothing was playing. A single loop with
 * a set of subscribers keeps the work proportional to visible changes and lets
 * every meter share the same frame timestamp.
 */

type MeterTick = (now: number, delta: number) => void

const ticks = new Set<MeterTick>()
let frame = 0
let last = 0

function run(now: number): void {
  frame = requestAnimationFrame(run)
  // A tab restored from the background can report a multi-second delta; clamp
  // it so meters catch up quickly instead of jumping.
  const delta = last === 0 ? 1 / 60 : Math.min(0.1, Math.max(0.001, (now - last) / 1000))
  last = now
  for (const tick of ticks) tick(now, delta)
}

export function subscribeMeter(tick: MeterTick): () => void {
  ticks.add(tick)
  if (frame === 0) {
    last = 0
    frame = requestAnimationFrame(run)
  }
  return () => {
    ticks.delete(tick)
    if (ticks.size === 0) {
      cancelAnimationFrame(frame)
      frame = 0
      last = 0
    }
  }
}
