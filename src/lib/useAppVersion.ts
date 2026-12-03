import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'

const FALLBACK = '0.5.5'

let cached: string | null = null

export function useAppVersion(): string {
  const [version, setVersion] = useState(cached ?? FALLBACK)
  useEffect(() => {
    if (cached) return
    getVersion()
      .then((v) => {
        if (v) {
          cached = v
          setVersion(v)
        }
      })
      .catch(() => {
        // Browser build (vite dev) has no Tauri API; keep the fallback.
      })
  }, [])
  return version
}
