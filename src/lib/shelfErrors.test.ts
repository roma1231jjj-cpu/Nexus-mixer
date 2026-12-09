import { describe, expect, it } from 'vitest'
import { parseShelfError, shelfErrorText, type ShelfError } from './shelfErrors'

const t = (key: string): string => `T:${key}`

describe('shelf error codes (audit-5 #6)', () => {
  it('parses the engine code format, with and without detail', () => {
    expect(parseShelfError('shelf:exists:Мой-микс.json')).toEqual({
      code: 'exists',
      detail: 'Мой-микс.json',
    } satisfies ShelfError)
    expect(parseShelfError('shelf:not_object')).toEqual({ code: 'not_object', detail: '' })
  })

  it('ignores errors that are not shelf codes', () => {
    expect(parseShelfError('desktop only')).toBeNull()
    expect(parseShelfError(null)).toBeNull()
    expect(parseShelfError(undefined)).toBeNull()
  })

  it('maps codes to localized keys instead of showing raw engine prose', () => {
    expect(shelfErrorText('shelf:exists:x.json', t)).toBe('T:settings.shelfErr.exists')
    expect(shelfErrorText('shelf:not_found:boom', t)).toBe('T:settings.shelfErr.notFound')
    expect(shelfErrorText('shelf:bad_name', t)).toBe('T:settings.shelfErr.badName')
    expect(shelfErrorText('shelf:bad_json:syntax', t)).toBe('T:settings.badPreset')
    expect(shelfErrorText('shelf:write:denied', t)).toBe('T:settings.shelfErr.generic')
    expect(shelfErrorText('shelf:whatever', t)).toBe('T:settings.shelfErr.generic')
  })

  it('passes unrelated engine errors through unchanged', () => {
    expect(shelfErrorText('desktop only', t)).toBe('desktop only')
    expect(shelfErrorText(null, t)).toBe('T:ai.opFailedGeneric')
  })
})
