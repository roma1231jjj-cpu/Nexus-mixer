/**
 * "Don't ask again" flag for source removal, kept outside the component so
 * both the UI store and the dialog read the same setting.
 */
const SKIP_KEY = 'nexus.removeSource.skipConfirm'

export function removeSourceConfirmSkipped(): boolean {
  try {
    return localStorage.getItem(SKIP_KEY) === '1'
  } catch {
    return false
  }
}

export function setRemoveSourceConfirmSkipped(skip: boolean): void {
  try {
    if (skip) localStorage.setItem(SKIP_KEY, '1')
    else localStorage.removeItem(SKIP_KEY)
  } catch {
    /* storage may be unavailable (private mode) */
  }
}
