/**
 * Shared meter scale: dB → track position.
 *
 * The scale is deliberately compressed towards the top so the red zone starts
 * at −6 dB (80 % of the track) instead of hiding in the last pixels — exactly
 * how a hardware VU/PPM reads. Every consumer (ballistics in `useMeter`, tick
 * marks in `StereoMeter`, bus meters) uses this one mapping, so fill, peak
 * marker and readout can never disagree.
 */

export const METER_FLOOR_DB = -60
export const METER_CEIL_DB = 6

/** Piecewise-linear anchors: dB → 0..1 position. */
const ANCHORS: ReadonlyArray<readonly [db: number, pos: number]> = [
  [-60, 0.0],
  [-36, 0.35],
  [-18, 0.58],
  [-12, 0.66],
  [-6, 0.8],
  [0, 0.95],
  [6, 1.0],
]

/** Track position (0..1) for a level in dBFS. Clamped both ways. */
export function posFromDb(db: number): number {
  if (db <= METER_FLOOR_DB) return 0
  if (db >= METER_CEIL_DB) return 1
  for (let i = 1; i < ANCHORS.length; i += 1) {
    const [db1, pos1] = ANCHORS[i]
    if (db <= db1) {
      const [db0, pos0] = ANCHORS[i - 1]
      return pos0 + ((db - db0) / (db1 - db0)) * (pos1 - pos0)
    }
  }
  return 1
}

/** Thin risk marks every 6 dB, drawn over the fill like a hardware VU. */
export const METER_TICKS_DB = [-54, -48, -42, -36, -30, -24, -18, -12, -6] as const
