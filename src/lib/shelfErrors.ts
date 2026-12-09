import type { TKey } from '../i18n'

/**
 * The engine returns machine-readable shelf error codes (`shelf:<code>`,
 * optionally `shelf:<code>:<detail>`), never localized prose: the UI keeps a
 * translated message for every language in its own dictionary (audit-5 #6).
 */
export const SHELF_ERROR_PREFIX = 'shelf:'

export interface ShelfError {
  code: string
  detail: string
}

export function parseShelfError(error: string | null | undefined): ShelfError | null {
  if (!error?.startsWith(SHELF_ERROR_PREFIX)) return null
  const [code, ...rest] = error.slice(SHELF_ERROR_PREFIX.length).split(':')
  return { code, detail: rest.join(':') }
}

const CODE_KEYS: Record<string, TKey> = {
  exists: 'settings.shelfErr.exists',
  not_found: 'settings.shelfErr.notFound',
  bad_name: 'settings.shelfErr.badName',
  bad_json: 'settings.badPreset',
  not_object: 'settings.badPreset',
  write: 'settings.shelfErr.generic',
  mkdir: 'settings.shelfErr.generic',
  delete: 'settings.shelfErr.generic',
}

/** A human, localized message for a shelf error; unknown errors pass through. */
export function shelfErrorText(
  error: string | null | undefined,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string {
  const parsed = parseShelfError(error)
  if (!parsed) return error || t('ai.opFailedGeneric')
  return t(CODE_KEYS[parsed.code] ?? 'settings.shelfErr.generic')
}
