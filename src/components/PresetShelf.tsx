import { useEffect, useState } from 'react'
import { FolderOpen, Layers, Save } from '../ui/icons'
import { engineBridge } from '../lib/engineBridge'
import { useShelf } from '../store/useShelf'
import { useUi } from '../store/useUi'
import { applyFullPreset, exportFullPreset, validateFullPreset } from '../lib/fullPreset'
import { parseShelfError, shelfErrorText } from '../lib/shelfErrors'
import { useT } from '../i18n'

/**
 * Preset shelf: named full-mixer snapshots in Documents/Nexus-Mixer/Presets.
 * Same `full-preset` JSON as the manual file export/import, so shelf entries
 * and files are interchangeable.
 */
export function PresetShelf() {
  const t = useT()
  const notify = useUi((s) => s.notify)
  const entries = useShelf((s) => s.entries)
  const dir = useShelf((s) => s.dir)
  const refresh = useShelf((s) => s.refresh)
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (engineBridge.available) void refresh()
  }, [refresh])

  if (!engineBridge.available) return <p className="s-hint">{t('settings.shelfDesktopOnly')}</p>

  /** One save attempt; the caller decides what an "already taken" error means. */
  const saveOnce = async (entryName: string, payload: string, overwrite: boolean) => {
    const result = await useShelf.getState().save(entryName, payload, overwrite)
    if (result.ok) return true
    // A same name or a different name with the same slug must not silently
    // destroy the previous preset (audit-4 #12): ask before replacing.
    if (parseShelfError(result.error)?.code === 'exists') {
      if (!window.confirm(t('settings.shelfOverwrite', { name: entryName }))) return false
      return await saveOnce(entryName, payload, true)
    }
    notify(shelfErrorText(result.error, t))
    return false
  }

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    const payload = JSON.stringify(exportFullPreset(trimmed, note.trim() || undefined))
    const saved = await saveOnce(trimmed, payload, false)
    setBusy(false)
    if (!saved) return
    setName('')
    setNote('')
    notify(t('settings.shelfSaved', { name: trimmed }))
  }

  const load = async (stem: string, entryName: string) => {
    if (busy) return
    if (!window.confirm(t('settings.shelfConfirm', { name: entryName }))) return
    setBusy(true)
    const result = await useShelf.getState().load(stem)
    if (!result.ok || !result.payload) {
      setBusy(false)
      notify(shelfErrorText(result.error, t))
      return
    }
    try {
      applyFullPreset(validateFullPreset(JSON.parse(result.payload)))
      notify(t('settings.shelfLoaded', { name: entryName }))
    } catch {
      notify(t('settings.badPreset'))
    }
    setBusy(false)
  }

  const rename = async (stem: string, current: string) => {
    const next = window.prompt(t('settings.shelfPromptRename'), current)
    if (!next || next.trim() === current) return
    const result = await useShelf.getState().rename(stem, next.trim())
    if (!result.ok) {
      notify(shelfErrorText(result.error, t))
      return
    }
    notify(t('settings.shelfRenamed'))
  }

  const remove = async (stem: string, entryName: string) => {
    if (!window.confirm(t('settings.shelfDeleteConfirm', { name: entryName }))) return
    const result = await useShelf.getState().remove(stem)
    if (!result.ok) {
      notify(shelfErrorText(result.error, t))
      return
    }
    notify(t('settings.shelfDeleted'))
  }

  const toFile = async (stem: string, entryName: string) => {
    const result = await useShelf.getState().load(stem)
    if (!result.ok || !result.payload) {
      notify(shelfErrorText(result.error, t))
      return
    }
    const blob = new Blob([result.payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `nexus-mixer-${entryName}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const fromFile = async () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const parsed = validateFullPreset(JSON.parse(await file.text()))
        const payload = JSON.stringify(parsed)
        const stored = await saveOnce(parsed.name, payload, false)
        if (!stored) return
        notify(t('settings.shelfStored', { name: parsed.name }))
      } catch {
        notify(t('settings.badPreset'))
      }
    }
    input.click()
  }

  return (
    <section className="settings-group" aria-label={t('settings.shelf')}>
      <span className="section-label">
        <Layers size={12} /> {t('settings.shelf')}
      </span>

      <div className="setting-row">
        <input
          type="text"
          className="text-input"
          value={name}
          placeholder={t('settings.shelfNamePh')}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void save()
          }}
        />
        <input
          type="text"
          className="text-input"
          value={note}
          placeholder={t('settings.shelfNotePh')}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void save()
          }}
        />
        <button type="button" className="btn small" onClick={() => void save()} disabled={busy || !name.trim()}>
          <Save size={12} /> {t('settings.shelfSave')}
        </button>
      </div>

      {entries.length === 0 ? (
        <p className="s-hint">{t('settings.shelfEmpty')}</p>
      ) : (
        <div className="shelf-list">
          {entries.map((entry) => (
            <div key={entry.stem} className="shelf-row">
              <div className="shelf-info">
                <span className="shelf-name">{entry.name}</span>
                {entry.note ? <span className="shelf-note">{entry.note}</span> : null}
              </div>
              <div className="preset-file-row">
                <button type="button" className="btn small" onClick={() => void load(entry.stem, entry.name)} disabled={busy}>
                  {t('settings.shelfLoad')}
                </button>
                <button type="button" className="btn small" onClick={() => void rename(entry.stem, entry.name)}>
                  {t('settings.shelfRename')}
                </button>
                <button type="button" className="btn small" onClick={() => void toFile(entry.stem, entry.name)}>
                  {t('settings.shelfToFile')}
                </button>
                <button type="button" className="btn danger small" onClick={() => void remove(entry.stem, entry.name)}>
                  {t('settings.shelfDelete')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="preset-file-row">
        <button type="button" className="btn small" onClick={() => void fromFile()}>
          {t('settings.shelfFromFile')}
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => notify(t('settings.shelfDir', { dir: dir || 'Documents/Nexus-Mixer/Presets' }))}
          title={dir || 'Documents/Nexus-Mixer/Presets'}
        >
          <FolderOpen size={12} />
        </button>
      </div>
    </section>
  )
}

export default PresetShelf
