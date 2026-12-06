import { useEffect, useRef } from 'react'

export type AiLiveSyncConfig = Record<string, unknown>

/**
 * Push converter parameters of a live AI sidecar to the running converter
 * whenever they change: picking a model or turning a knob reaches the stream
 * without a reconnect (audit-3 #6). Debounced and deduplicated by the config
 * content itself, so repeated renders with unchanged settings cost nothing.
 */
export function useAiLiveSync(options: {
  connected: boolean
  getConfig: () => AiLiveSyncConfig
  configure: (config: AiLiveSyncConfig) => unknown
  delayMs?: number
}) {
  const { connected, getConfig, configure, delayMs = 300 } = options
  const lastConfigRef = useRef<string>('')
  useEffect(() => {
    if (!connected) {
      lastConfigRef.current = ''
      return undefined
    }
    const config = getConfig()
    const serialized = JSON.stringify(config)
    if (serialized === lastConfigRef.current) return undefined
    const timer = window.setTimeout(() => {
      lastConfigRef.current = serialized
      void configure(config)
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [connected, getConfig, configure, delayMs])
}
