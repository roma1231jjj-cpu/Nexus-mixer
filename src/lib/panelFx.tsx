import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Panel motion contract: a surface appears with slide+fade from the same side
 * as its invocation button and leaves the way it came. Motion lives on
 * transform/opacity only and is skipped entirely when the in-app Анимации
 * toggle is off (the current default-quiet behaviour for everything else).
 */
export type PanelVariant = 'drawer-right' | 'drawer-left' | 'dialog' | 'center' | 'fade'

const EXIT_MS = 240

interface PanelFxValue {
  variant: PanelVariant
  closing: boolean
}

const PanelFxContext = createContext<PanelFxValue | null>(null)

/** Keeps a conditional surface mounted for `ms` after `open` goes false so the exit animation can finish. */
export function usePanelPresence(open: boolean, ms = EXIT_MS): { present: boolean; closing: boolean } {
  const [present, setPresent] = useState(open)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (open) {
      window.clearTimeout(timer.current)
      setPresent(true)
      return
    }
    timer.current = window.setTimeout(() => setPresent(false), ms)
  }, [open, ms])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return { present, closing: !open && present }
}

function PanelExit({ open, variant, children }: { open: boolean; variant: PanelVariant; children: ReactNode }) {
  const { present, closing } = usePanelPresence(open)
  if (!present) return null
  return <PanelFxContext.Provider value={{ variant, closing }}>{children}</PanelFxContext.Provider>
}

/** PanelExit for surfaces that render their own internal `open` gate. */
function PanelGateExit({
  open,
  variant,
  children,
}: {
  open: boolean
  variant: PanelVariant
  children: (closing: boolean) => ReactNode
}) {
  const { present, closing } = usePanelPresence(open)
  if (!present) return null
  return (
    <PanelFxContext.Provider value={{ variant, closing }}>
      {children(closing)}
    </PanelFxContext.Provider>
  )
}

/** Render-prop form: children get the live `closing` flag (internal `if (!open) return null` must key off it). */
export function PanelFx({
  open,
  variant,
  children,
  gate = false,
}: {
  open: boolean
  variant: PanelVariant
  children: ReactNode | ((closing: boolean) => ReactNode)
  gate?: boolean
}) {
  if (gate) return <PanelGateExit open={open} variant={variant}>{children as (closing: boolean) => ReactNode}</PanelGateExit>
  return <PanelExit open={open} variant={variant}>{children as ReactNode}</PanelExit>
}

/** True while the wrapped surface is playing its exit (kept mounted for it). */
export function usePanelClosing(): boolean {
  const fx = useContext(PanelFxContext)
  return fx?.closing ?? false
}

/** Class list for a surface root: `fx-surface fx-<variant>` (+ `fx-closing` while leaving). */
export function usePanelClass(base = ''): string {
  const fx = useContext(PanelFxContext)
  if (!fx) return base
  const classes = [base, 'fx-surface', `fx-${fx.variant}`]
  if (fx.closing) classes.push('fx-closing')
  return classes.filter(Boolean).join(' ')
}

/** Backdrop veil class: plain crossfade, never a slide. */
export function useVeilClass(base = ''): string {
  const fx = useContext(PanelFxContext)
  if (!fx) return base
  const classes = [base, 'fx-veil']
  if (fx.closing) classes.push('fx-closing')
  return classes.filter(Boolean).join(' ')
}

/** Side a surface enters from and leaves to: the side of its invocation button. */
export type PanelSide = 'right' | 'left' | 'center' | 'none'

export function sideToVariant(side: PanelSide): PanelVariant {
  switch (side) {
    case 'right':
      return 'drawer-right'
    case 'left':
      return 'drawer-left'
    case 'none':
      return 'fade'
    default:
      return 'center'
  }
}
