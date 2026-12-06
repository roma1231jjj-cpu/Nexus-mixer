import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PanelFx, usePanelClass, usePanelClosing } from './panelFx'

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

function Surface({ open }: { open: boolean }) {
  return (
    <PanelFx open={open} variant="drawer-right" gate>
      {(closing) => <Body closing={closing} open={open} />}
    </PanelFx>
  )
}

function Body({ open, closing }: { open: boolean; closing: boolean }) {
  const cls = usePanelClass('drawer')
  const closingFromContext = usePanelClosing()
  if (!open && !closingFromContext) return null
  return <div className={cls} data-closing={String(closing)} />
}

describe('PanelFx', () => {
  it('renders with the entry variant class while open', () => {
    act(() => root.render(<Surface open />))
    const el = container.querySelector('.drawer') as HTMLElement
    expect(el).not.toBeNull()
    expect(el.className).toContain('fx-surface')
    expect(el.className).toContain('fx-drawer-right')
    expect(el.className).not.toContain('fx-closing')
  })

  it('keeps the surface mounted with fx-closing for the exit window, then unmounts', () => {
    act(() => root.render(<Surface open />))
    act(() => root.render(<Surface open={false} />))
    const el = container.querySelector('.drawer') as HTMLElement
    expect(el).not.toBeNull()
    expect(el.className).toContain('fx-closing')
    expect(el.dataset.closing).toBe('true')

    act(() => {
      vi.advanceTimersByTime(241)
    })
    expect(container.querySelector('.drawer')).toBeNull()
  })

  it('renders nothing when closed and never opened', () => {
    act(() => root.render(<Surface open={false} />))
    expect(container.querySelector('.drawer')).toBeNull()
  })
})
