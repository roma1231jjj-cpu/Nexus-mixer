import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAiLiveSync } from './aiLiveSync'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

let state = { connected: false, model: 'a.onnx', pitch: 0 }

function Host() {
  const connected = state.connected
  useAiLiveSync({
    connected,
    getConfig: () => ({ model: state.model, pitch: state.pitch }),
    configure: (config) => {
      calls.push(JSON.parse(JSON.stringify(config)))
    },
  })
  return null
}

const calls: Array<Record<string, unknown>> = []

beforeEach(() => {
  state = { connected: false, model: 'a.onnx', pitch: 0 }
  calls.length = 0
})

function render() {
  act(() => {
    root.render(<Host />)
  })
}

describe('useAiLiveSync', () => {
  it('does not push anything while disconnected', () => {
    render()
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(calls).toEqual([])
  })

  it('pushes config after the debounce once connected', () => {
    render()
    state.connected = true
    render()
    expect(calls).toEqual([])
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(calls).toEqual([{ model: 'a.onnx', pitch: 0 }])
  })

  it('debounces a burst of knob changes into the last value', () => {
    render()
    state.connected = true
    render()
    act(() => {
      vi.advanceTimersByTime(100)
    })
    state.pitch = 2
    render()
    act(() => {
      vi.advanceTimersByTime(100)
    })
    state.pitch = 5
    render()
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(calls).toEqual([{ model: 'a.onnx', pitch: 5 }])
  })

  it('never re-sends identical config on unrelated re-renders', () => {
    render()
    state.connected = true
    render()
    act(() => {
      vi.advanceTimersByTime(300)
    })
    render()
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(calls).toHaveLength(1)
  })

  it('reads the fresh model when a preset was applied right before the push', () => {
    render()
    state.connected = true
    render()
    act(() => {
      vi.advanceTimersByTime(300)
    })
    state.model = 'child.onnx'
    state.pitch = 5
    render()
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(calls).toEqual([
      { model: 'a.onnx', pitch: 0 },
      { model: 'child.onnx', pitch: 5 },
    ])
  })
})
