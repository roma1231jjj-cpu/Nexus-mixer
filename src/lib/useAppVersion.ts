import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'

// Injected by vite.config.ts from package.json, so the browser fallback always
// matches the version of the build that ships it.
declare const __APP_VERSION__: string

const FALLBACK = __APP_VERSION__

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
        // Browser build (vite dev) has no Tauri API; keep the build version.
      })
  }, [])
  return version
}
