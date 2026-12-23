import { memo, useMemo, useRef } from 'react'
import { useMixer, isStripAudible, stripVcaState, visibleStripIds } from '../store/useMixer'
import { useUi } from '../store/useUi'
import { BUS_ORDER } from '../data/defaults'
import { useMeter } from '../audio/useMeter'
import { dbLabel } from '../lib/format'
import type { BusId, StripId } from '../types'
import { BusMeter } from './controls/StereoMeter'
import { HFader } from './controls/HFader'
import { DeviceSelect } from './controls/DeviceSelect'
import { useT } from '../i18n'

/** Which strips are currently audible on this bus. */
function activeSources(busId: BusId, strips: Record<StripId, any>, soloActive: boolean, vcaGroups: any[], ids: StripId[]) {
  return ids
    .filter((sid) => {
      const vca = stripVcaState(sid, vcaGroups)
      return strips[sid].routing[busId].on && isStripAudible(strips[sid], soloActive, vca.mute)
    })
    .map((sid) => strips[sid].name)
}

/** Physical outputs keep the device name: it is the actual hardware label. */
const isLockedName = (id: BusId) => id.startsWith('A')

export const Bus = memo(function Bus({ id, variant = 'cable' }: { id: BusId; variant?: 'main' | 'cable' }) {
  const t = useT()
  const bus = useMixer((s) => s.buses[id])
  const selected = useMixer((s) => s.selectionKind === 'bus' && s.selectedBusId === id)
  const setBus = useMixer((s) => s.setBus)
  const selectBus = useMixer((s) => s.selectBus)
  const openRack = useUi((s) => s.openRack)
  const soloActive = useMixer((s) => s.soloActive)
  const vcaGroups = useMixer((s) => s.vcaGroups)
  const sourceCount = useMixer((s) => s.sourceCount)
  const vacantSlots = useMixer((s) => s.vacantSlots)
  const devices = useMixer((s) => s.devices)

  const visibleStrips = useMemo(() => visibleStripIds(sourceCount, vacantSlots), [sourceCount, vacantSlots])
  // Audit 3.2: a selector over the whole s.strips re-rendered every bus card on every
  // fader pointermove. Subscribe instead to a compact signature of only what this card
  // shows (which strips are routed to this bus and audible), so dragging one fader
  // never re-renders the other 14 cards. The signature is a plain string, so the card
  // re-renders only when it actually changes.
  const busSignature = useMixer((s) =>
    visibleStripIds(s.sourceCount, s.vacantSlots)
      .map((sid) => {
        const strip = s.strips[sid]
        const on = strip.routing[id].on
        const audible = isStripAudible(strip, s.soloActive, stripVcaState(sid, s.vcaGroups).mute)
        return `${on ? '1' : '0'}${audible ? '1' : '0'}:${strip.name}`
      })
      .join('|'),
  )
  const sources = useMemo(
    () => activeSources(id, useMixer.getState().strips, soloActive, vcaGroups, visibleStrips),
    [busSignature, id, soloActive, vcaGroups, visibleStrips],
  )
  // Dot indicators: one per visible strip, lit only when that strip is routed to this
  // bus. Rendered from the same signature so the dots never re-render independently.
  const stripDots = useMemo(
    () =>
      visibleStrips.map((sid) => {
        const strip = useMixer.getState().strips[sid]
        return { id: sid, on: strip.routing[id].on, color: strip.color }
      }),
    [visibleStrips, id],
  )
  const busIndex = BUS_ORDER.indexOf(id)
  const meter = useMeter(Boolean(bus.deviceId) && !bus.mute && sources.length > 0, busIndex + 20, 'horizontal', {
    kind: 'bus',
    index: busIndex,
  })
  const device = devices.find((item) => item.id === bus.deviceId)
  const locked = isLockedName(id)
  const nameBeforeEdit = useRef(bus.name)
  const cancelNameEdit = useRef(false)

  const select = () => selectBus(id)
  const openFx = () => {
    selectBus(id)
    openRack('fx')
  }

  return (
    <article
      className={`bus bus-${variant}${selected ? ' selected' : ''}${bus.deviceId ? '' : ' unassigned'}`}
      style={{ '--bus-color': bus.color } as React.CSSProperties}
      onClick={(event) => {
        const control = event.target instanceof Element && event.target.closest('button, input, select, .device-select')
        if (!control) select()
      }}
      aria-label={t('bus.aria', { name: bus.name })}
    >
      <header className="bus-head">
        <span className="bus-badge" aria-hidden="true">{bus.id}</span>
        <span className={`bus-led${bus.deviceId ? ' on' : ''}`} aria-hidden="true" />
        {locked ? (
          <span className="bus-name-static" data-tip={t('bus.nameLockedTip', { name: bus.name })}>
            {bus.name}
          </span>
        ) : (
          <input
            className="bus-name-input"
            value={bus.name}
            spellCheck={false}
            maxLength={28}
            aria-label={t('bus.nameAria', { id: id })}
            onClick={(event) => event.stopPropagation()}
            onFocus={() => {
              nameBeforeEdit.current = bus.name
              select()
            }}
            onChange={(event) => setBus(id, { name: event.target.value })}
            onBlur={(event) => {
              if (cancelNameEdit.current) {
                cancelNameEdit.current = false
                return
              }
              const next = event.target.value.trim()
              setBus(id, { name: next || t('bus.defaultName', { n: id.slice(1) }) })
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') {
                event.preventDefault()
                cancelNameEdit.current = true
                setBus(id, { name: nameBeforeEdit.current })
                event.currentTarget.blur()
              }
            }}
          />
        )}
        <span className="bus-db">{dbLabel(bus.gainDb)}</span>
      </header>

      <div className="bus-device-row">
        <DeviceSelect
          value={bus.deviceId}
          devices={devices}
          kinds={variant === 'main' ? ['output'] : ['virtual-playback']}
          onChange={(deviceId) => setBus(id, { deviceId })}
          ariaLabel={t('bus.outputDevice', { name: bus.name })}
          emptyLabel={variant === 'main' ? t('bus.noOutput') : t('bus.noCable')}
          tone={variant === 'main' ? 'output' : 'cable'}
        />
      </div>

      <div className="bus-fader-row">
        <HFader
          value={bus.gainDb}
          onChange={(value) => setBus(id, { gainDb: value })}
          color={bus.color}
          ariaLabel={t('bus.gainAria', { name: bus.name })}
          hint={device ? t('bus.hintDevice', { id: bus.id, name: bus.name, device: device.name }) : t('bus.hint', { id: bus.id, name: bus.name }) + t('bus.hintNoDevice')}
        />
        <BusMeter left={meter.left} right={meter.right} />
      </div>

      <footer className="bus-foot">
        <div className="bus-sources" data-tip={sources.length > 0 ? t('bus.sourcesTip', { list: sources.join(', ') }) : t('bus.noSources')}>
          {stripDots.map((dot) => (
            <span
              key={dot.id}
              className={`bus-src-dot${dot.on ? ' on' : ''}`}
              style={{ '--dot-color': dot.color } as React.CSSProperties}
              aria-hidden="true"
            />
          ))}
          <span className="bus-device">{device ? device.name.replace(/\s*\(.*\)$/, '') : 'no device'}</span>
        </div>

        <div className="bus-actions">
          <button
            type="button"
            className={`mini-toggle mute${bus.mute ? ' on' : ''}`}
            aria-pressed={bus.mute}
            data-tip={t('bus.muteTip')}
            onClick={(event) => {
              event.stopPropagation()
              setBus(id, { mute: !bus.mute })
            }}
          >
            M
          </button>
          {variant === 'main' ? (
            <>
              <button
                type="button"
                className={`mini-toggle${bus.mono ? ' on' : ''}`}
                aria-pressed={bus.mono}
                data-tip={t('strip.monoTip')}
                onClick={(event) => {
                  event.stopPropagation()
                  setBus(id, { mono: !bus.mono })
                }}
              >
                MONO
              </button>
              <button
                type="button"
                className={`mini-toggle${bus.dim ? ' on' : ''}`}
                aria-pressed={bus.dim}
                data-tip={t('bus.dimTip')}
                onClick={(event) => {
                  event.stopPropagation()
                  setBus(id, { dim: !bus.dim })
                }}
              >
                DIM
              </button>
            </>
          ) : null}
          <button type="button" className="mini-toggle" data-tip={t('bus.fxTip')} onClick={(event) => { event.stopPropagation(); openFx() }}>
            FX
          </button>
        </div>
      </footer>
    </article>
  )
})