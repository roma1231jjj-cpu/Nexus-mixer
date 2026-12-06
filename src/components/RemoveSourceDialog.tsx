import { useEffect, useRef, useState } from 'react'
import { Trash2, X } from '../ui/icons'
import { useMixer } from '../store/useMixer'
import { useUi } from '../store/useUi'
import { setRemoveSourceConfirmSkipped } from '../lib/removeConfirm'
import { useT } from '../i18n'
import { PanelFx } from '../lib/panelFx'

/**
 * Confirmation before a source is removed. Remembers "don't ask" — the next
 * removal is then immediate, and the Settings drawer has a toggle to bring
 * the prompt back.
 */
export function RemoveSourceDialog() {
  const t = useT()
  const removeCandidate = useUi((s) => s.removeCandidate)
  const close = useUi((s) => s.closeRemoveSource)
  const removeSource = useMixer((s) => s.removeSource)
  const strips = useMixer((s) => s.strips)
  const notify = useUi((s) => s.notify)
  const [skipNext, setSkipNext] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)

  const open = removeCandidate !== null
  const candidateRef = useRef(removeCandidate)
  if (removeCandidate) candidateRef.current = removeCandidate
  const shown = removeCandidate ?? candidateRef.current
  const name = shown ? strips[shown]?.name : ''

  useEffect(() => {
    if (!open) return
    confirmRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  const confirm = () => {
    setRemoveSourceConfirmSkipped(skipNext)
    if (removeCandidate) removeSource(removeCandidate)
    notify(t('removeSource.removed', { name }))
    close()
  }

  return (
    <PanelFx open={open} variant="fade" gate>
      {(closing) =>
        shown ? (
          <div
            className={`dialog-backdrop fx-veil${closing ? ' fx-closing' : ''}`}
            role="presentation"
            onMouseDown={close}
          >
            <section
              className={`dialog remove-source-dialog fx-surface fx-fade${closing ? ' fx-closing' : ''}`}
              role="dialog"
              aria-modal="true"
              aria-label={t('removeSource.aria')}
              onMouseDown={(event) => event.stopPropagation()}
            >
              <header className="dialog-head">
                <span className="dialog-icon danger">
                  <Trash2 size={17} />
                </span>
                <div>
                  <h2>{t('removeSource.title')}</h2>
                  <p>{t('removeSource.sub', { name })}</p>
                </div>
                <button type="button" className="icon-btn" onClick={close} aria-label={t('common.close')}>
                  <X size={17} />
                </button>
              </header>

              <div className="dialog-body">
                <label className="dialog-check">
                  <input type="checkbox" checked={skipNext} onChange={(event) => setSkipNext(event.target.checked)} />
                  <span>{t('removeSource.dontAsk')}</span>
                </label>
              </div>

              <footer className="dialog-foot">
                <button type="button" className="btn" onClick={close}>
                  {t('common.cancel')}
                </button>
                <button type="button" className="btn danger" ref={confirmRef} onClick={confirm}>
                  {t('removeSource.confirm')}
                </button>
              </footer>
            </section>
          </div>
        ) : null
      }
    </PanelFx>
  )
}
