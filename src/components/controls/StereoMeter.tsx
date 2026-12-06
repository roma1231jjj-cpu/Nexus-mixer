import type { MeterRefs } from '../../audio/useMeter'
import { METER_TICKS_DB, posFromDb } from '../../audio/meterScale'

/** Thin marks every 6 dB, rendered above the shade like a hardware VU scale. */
function MeterTicks() {
  return (
    <>
      {METER_TICKS_DB.map((db) => (
        <i key={db} className="meter-tick" style={{ bottom: `${(posFromDb(db) * 100).toFixed(2)}%` }} />
      ))}
    </>
  )
}

/**
 * Two vertical meters fed by `useMeter` refs.
 *
 * The green→amber→red zones live on the track and an opaque shade anchored to
 * the top slides away as the level rises, so the bar is revealed bottom-up
 * through a compositor transform without stretching the colour stops (a scaled
 * gradient showed red at low levels). `meter-grid` draws the LED-style steps
 * above the shade, so the ladder is visible both lit and unlit and never
 * scales with the level.
 */
export function StereoMeter({ meter }: { meter: MeterRefs }) {
  return (
    <div className="meter-pair" aria-hidden="true">
      <div className="meter">
        <span className="meter-shade" ref={meter.left} style={{ transform: 'scaleY(1)' }} />
        <span className="meter-grid" />
        <span className="meter-peak" ref={meter.peakLeft} style={{ bottom: '0%' }} />
        <MeterTicks />
      </div>
      <div className="meter">
        <span className="meter-shade" ref={meter.right} style={{ transform: 'scaleY(1)' }} />
        <span className="meter-grid" />
        <span className="meter-peak" ref={meter.peakRight} style={{ bottom: '0%' }} />
        <MeterTicks />
      </div>
    </div>
  )
}

/** Horizontal stereo meter for bus cards. */
export function BusMeter({
  left,
  right,
}: {
  left: React.RefObject<HTMLSpanElement | null>
  right: React.RefObject<HTMLSpanElement | null>
}) {
  return (
    <div className="bus-meter" aria-hidden="true">
      <span ref={left} style={{ transform: 'scaleX(0)' }} />
      <span ref={right} style={{ transform: 'scaleX(0)' }} />
    </div>
  )
}

/** Narrow vertical meter used beside a bus fader. */
export function BusMeterV({ meter }: { meter: MeterRefs }) {
  return (
    <div className="bus-meter-v" aria-hidden="true">
      <div className="bus-meter-track">
        <span ref={meter.left} />
        <i ref={meter.peakLeft} />
        <MeterTicks />
      </div>
      <div className="bus-meter-track">
        <span ref={meter.right} />
        <i ref={meter.peakRight} />
        <MeterTicks />
      </div>
    </div>
  )
}
