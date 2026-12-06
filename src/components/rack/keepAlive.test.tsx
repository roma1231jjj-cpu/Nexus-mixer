import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Sequencer } from './Sequencer'
import { MacroPanel } from './MacroPanel'
import { useMixer } from '../../store/useMixer'
import { useUi } from '../../store/useUi'
import type { Macro } from '../../types'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useUi.setState({ sequencerRunning: false, sequencerStopAll: null })
})

function dispatchPointer(element: Element, type: string) {
  const stub = element as HTMLButtonElement & {
    setPointerCapture: () => void
    hasPointerCapture: () => boolean
    releasePointerCapture: () => void
  }
  stub.setPointerCapture = () => {}
  stub.hasPointerCapture = () => true
  stub.releasePointerCapture = () => {}
  element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))
}

describe('sequencer keep-alive indicator (audit-3 #12)', () => {
  it('publishes the running state and a working Stop All handle', () => {
    const stopped: string[] = []
    act(() => {
      root.render(
        <Sequencer
          sampleIds={['kick']}
          sampleNames={{ kick: 'Kick' }}
          sampleColors={{ kick: '#f00' }}
          onTrigger={() => {}}
          onStop={(id) => stopped.push(id)}
        />,
      )
    })
    expect(useUi.getState().sequencerRunning).toBe(false)

    const play = container.querySelector('button')
    act(() => {
      play?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(useUi.getState().sequencerRunning).toBe(true)

    act(() => {
      useUi.getState().sequencerStopAll?.()
    })
    expect(useUi.getState().sequencerRunning).toBe(false)
    expect(stopped).toContain('kick')
  })
})

describe('momentary macro release on rack tab switch (audit-3 #12)', () => {
  const macro: Macro = {
    id: 'm1',
    label: 'PANIC hold',
    color: '#f00',
    shortcut: '',
    action: { type: 'panic' },
    momentary: true,
  }

  it('releases the hold when the user leaves the macros tab', () => {
    const pressed: string[] = []
    const released: string[] = []
    useMixer.setState({
      macros: [macro],
      rackTab: 'macros',
      pressMacro: (id) => pressed.push(id),
      releaseMacro: (id) => released.push(id),
    })

    act(() => {
      root.render(<MacroPanel />)
    })
    const pad = container.querySelector('.macro-card') as HTMLButtonElement
    expect(pad).not.toBeNull()
    act(() => {
      dispatchPointer(pad, 'pointerdown')
    })
    expect(pressed).toEqual(['m1'])

    act(() => {
      useMixer.setState({ rackTab: 'fx' })
    })
    expect(released).toEqual(['m1'])
    useMixer.setState({ macros: [], rackTab: 'fx', pressMacro: undefined, releaseMacro: undefined })
  })
})
