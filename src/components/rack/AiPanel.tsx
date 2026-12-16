import { useEffect, useRef, useState } from 'react'
import { useAiLiveSync } from './aiLiveSync'
import { Activity, Cpu, Download, FolderOpen, Gauge, Plug, Power, RefreshCw, Sparkles, Waves } from '../../ui/icons'
import { useMixer } from '../../store/useMixer'
import { STRIP_ORDER } from '../../data/defaults'
import { useUi } from '../../store/useUi'
import {
  aiConvertFile,
  aiDownloadModel,
  aiDownloadProgress,
  aiImportModel,
  aiListModels,
  aiModelsDir,
  aiStartSidecar,
  aiStopSidecar,
  configureAiSidecar,
  connectAiSidecar,
  disconnectAiSidecar,
  getAiTelemetry,
  pingAiSidecar,
} from '../../lib/engineControl'
import type { AiModelEntry, AiTelemetryInfo, AiVoicePresetDef } from '../../types'
import { Knob } from '../controls/Knob'
import { Switch } from '../controls/Switch'
import { Select } from '../controls/Select'
import { AiConfig } from './AiConfig'
import { useT, type TKey } from '../../i18n'
import { RichText } from '../RichText'

const MODES = [
  { id: 'off', label: 'OFF', hint: 'ai.mode.off' },
  { id: 'dsp', label: 'DSP', hint: 'ai.mode.dsp' },
  { id: 'ai', label: 'AI', hint: 'ai.mode.ai' },
  { id: 'hybrid', label: 'HYBRID', hint: 'ai.mode.hybrid' },
] as const

const VOICE_PRESETS = [
  { id: 'monster', pitch: -7, formant: -5, mix: 100 },
  { id: 'demon', pitch: -10, formant: -7, mix: 95 },
  { id: 'giant', pitch: -4, formant: -3, mix: 100 },
  { id: 'child', pitch: 5, formant: 4, mix: 100 },
  { id: 'girl', pitch: 3, formant: 3, mix: 100 },
  { id: 'alien', pitch: 8, formant: 6, mix: 100 },
  { id: 'robot', pitch: 0, formant: 4, mix: 100, robot: true },
  { id: 'whisper', pitch: 1, formant: 5, mix: 100 },
] as const

/** Offline fallback when the sidecar is not connected yet (same ids/refs). */
const RVC_PRESET_FALLBACK: AiVoicePresetDef[] = [
  { id: 'anime-girl', name: 'Аниме-тянка', hf: 'ozada/onnx_rvc::woman_1.onnx', pitch: 2, formant: 2, note: 'MIT · ozada/onnx_rvc' },
  { id: 'anime-boy', name: 'Аниме-парень', hf: 'ozada/onnx_rvc::woman_3.onnx', pitch: -6, formant: -6, note: 'MIT · ozada/onnx_rvc' },
  { id: 'radio-host', name: 'Ведущая радио', hf: 'ozada/onnx_rvc::woman_2.onnx', pitch: 0, formant: 0, note: 'MIT · ozada/onnx_rvc' },
]

/** Old catalogue ids map onto the closest downloadable preset. */
const LEGACY_MODEL_MAP: Record<string, string> = {
  'rvc-aria': 'anime-girl',
  'rvc-narrator': 'radio-host',
  'rvc-radio': 'radio-host',
  'rvc-anime': 'anime-girl',
}

const voiceKey = (id: string, part: 'name' | 'hint'): TKey => `voice.${id}.${part}` as TKey

const isTypingTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)

const matchesHotkey = (event: KeyboardEvent, combo: string): boolean => {
  const parts = combo.toLowerCase().split('+').map((part) => part.trim())
  const key = parts[parts.length - 1]
  if (
    event.ctrlKey !== parts.includes('ctrl') ||
    event.shiftKey !== parts.includes('shift') ||
    event.altKey !== parts.includes('alt')
  ) {
    return false
  }
  if (/^[0-9]$/.test(key)) return event.code === `Digit${key}`
  if (/^[a-z]$/.test(key)) return event.code === `Key${key.toUpperCase()}`
  return event.key.toLowerCase() === key
}

export function AiPanel() {
  const t = useT()
  const ai = useMixer((s) => s.ai)
  const models = useMixer((s) => s.aiModels)
  const status = useMixer((s) => s.status)
  const strips = useMixer((s) => s.strips)
  const setAi = useMixer((s) => s.setAi)
  const notify = useUi((s) => s.notify)

  const mode = ai.enabled ? ai.mode : 'off'
  const link = status.ai
  const connected = link.state === 'ready'
  const [busy, setBusy] = useState(false)
  const [library, setLibrary] = useState<AiModelEntry[] | null>(null)
  const [modelsDir, setModelsDir] = useState<string | null>(null)
  const [presets, setPresets] = useState<AiVoicePresetDef[]>(RVC_PRESET_FALLBACK)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [downloadNote, setDownloadNote] = useState<string | null>(null)
  const [telemetry, setTelemetry] = useState<AiTelemetryInfo | null>(null)
  const aliveRef = useRef(true)

  const model = models.find((m) => m.id === ai.modelId) ?? models.find((m) => m.id === LEGACY_MODEL_MAP[ai.modelId])
  const effectiveModelId = model?.id ?? ai.modelId

  // Library state: refreshed from the sidecar whenever it is connected, so the
  // download/import buttons reflect the real folder instead of a stale flag.
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const refreshLibrary = async () => {
    const reply = await aiListModels()
    if (!aliveRef.current) return
    if (reply) {
      setLibrary(reply.models)
      setModelsDir(reply.dir)
      if (reply.presets?.length) setPresets(reply.presets)
    } else {
      const dir = await aiModelsDir()
      if (aliveRef.current && dir) setModelsDir(dir)
    }
  }

  useEffect(() => {
    if (connected) void refreshLibrary()
  }, [connected])

  // Honest latency indicator: measured per chunk by the engine, once per second.
  useEffect(() => {
    if (!connected) {
      setTelemetry(null)
      return
    }
    let cancelled = false
    const tick = async () => {
      // Keep-alive panes stay mounted: do not poll the engine while hidden.
      if (useMixer.getState().rackTab !== 'ai') return
      const info = await getAiTelemetry()
      if (!cancelled && info) setTelemetry(info)
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 1000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [connected])

  const libraryFileFor = (presetId: string): string | null => {
    const preset = presets.find((item) => item.id === presetId)
    if (preset) return preset.hf.split('::')[1] ?? null
    const entry = library?.find((item) => item.file === presetId || item.name === presetId)
    return entry?.file ?? (library?.length ? presetId : null)
  }

  const installed = (presetId: string): boolean => {
    const file = libraryFileFor(presetId)
    if (library && file) return library.some((item) => item.backend === 'onnx' && item.file === file)
    return Boolean(model?.installed)
  }

  // Read the FRESH store state, not the render-closure `ai`: applyRvcPreset
  // sets the new preset and immediately pushes the converter config, so a
  // stale closure would send the previous model/pitch to the sidecar while
  // the UI already reports the new preset (audit-3 #6).
  const converterConfig = () => {
    const ai = useMixer.getState().ai
    return {
      model: libraryFileFor(LEGACY_MODEL_MAP[ai.modelId] ?? ai.modelId),
      pitch: ai.pitch,
      formant: ai.formant,
      index_rate: ai.indexRate,
      mix: ai.mix / 100,
      chunk_ms: ai.chunkMs,
      crossfade_ms: ai.crossfadeMs,
      gpu_index: ai.gpuIndex,
      denoise: ai.denoise,
      gate_db: ai.gateDb,
      // The converter must know the engine rate, otherwise it interprets
      // 44.1/96 kHz PCM as 48 kHz (audit-3 #8).
      sample_rate: useMixer.getState().engine.sampleRate,
    }
  }

  const connect = async () => {
    setBusy(true)
    const config = converterConfig()
    const result = await connectAiSidecar(config)
    setBusy(false)
    if (result.ok) {
      setAi({ local: false, enabled: true, mode: 'ai' })
    }
    notify(
      result.ok
        ? t('ai.connected', { backend: result.ai?.backend ?? t('ai.unknown') })
        : result.error ?? t('ai.connectFailed'),
    )
    if (result.ok) void refreshLibrary()
  }

  const disconnect = async () => {
    setBusy(true)
    const result = await disconnectAiSidecar()
    setBusy(false)
    if (result.ok) setAi({ local: true, mode: 'dsp' })
    notify(result.ok ? t('ai.disconnected') : result.error ?? t('ai.disconnectFailed'))
  }

  const startSidecar = async () => {
    setBusy(true)
    const result = await aiStartSidecar()
    setBusy(false)
    if (result.ok) {
      notify(t('ai.sidecarStarted', { message: result.message ?? '' }))
      // ai_start_sidecar returns only after the sidecar answered the
      // protocol handshake, so the connect can go out immediately.
      await connect()
    } else {
      notify(t('ai.sidecarStartFailed', { error: result.message ?? t('ai.desktopOnly') }))
    }
  }

  const stopSidecar = async () => {
    setBusy(true)
    const message = await aiStopSidecar()
    setBusy(false)
    if (message) notify(message)
  }

  const applyVoice = (preset: (typeof VOICE_PRESETS)[number]) => {
    setAi({
      enabled: true,
      mode: 'dsp',
      local: true,
      source: ai.source ?? 'hw1',
      pitch: preset.pitch,
      formant: preset.formant,
      mix: preset.mix,
      robot: 'robot' in preset ? Boolean(preset.robot) : false,
    })
    notify(t('ai.voice', { name: t(voiceKey(preset.id, 'name')) }))
  }

  /** Download (if needed) then apply an RVC voice preset end-to-end. */
  const applyRvcPreset = async (preset: AiVoicePresetDef) => {
    if (!connected) {
      notify(t('ai.rvcNotConnected'))
      return
    }
    if (!installed(preset.id)) {
      const file = preset.hf.split('::')[1]
      if (!file) return
      setDownloadingId(preset.id)
      setDownloadNote(null)
      const started = await aiDownloadModel(preset.hf)
      if (!started.ok) {
        setDownloadingId(null)
        // Surface the real failure (missing Python, download error), not a
        // generic 'desktop only' placeholder (audit-3 #11).
        notify(started.error ?? t('ai.rvcDownloadFailed', { error: t('ai.opFailedGeneric') }))
        return
      }
      // The download runs in Rust; poll the shared progress snapshot.
      while (aliveRef.current) {
        await new Promise((resolve) => setTimeout(resolve, 600))
        const progress = await aiDownloadProgress()
        if (!progress) break
        if (!progress.active) {
          setDownloadingId(null)
          if (progress.error) {
            notify(t('ai.rvcDownloadFailed', { error: progress.error }))
            return
          }
          notify(t('ai.rvcDownloaded', { name: preset.name }))
          break
        }
        setDownloadNote(`${progress.done}/${progress.total} · ${progress.stage}`)
      }
      await refreshLibrary()
    }
    setAi({
      modelId: preset.id,
      pitch: preset.pitch,
      formant: preset.formant,
      enabled: true,
      mode: 'ai',
      local: false,
      source: ai.source ?? 'hw1',
    })
    notify(t('ai.rvcApplied', { name: preset.name }))
    // The useAiLiveSync hook below pushes the new model/pitch to the running
    // converter; no stale closure and no second path to maintain.
  }

  useAiLiveSync({ connected, getConfig: converterConfig, configure: configureAiSidecar })

  // Voice hotkeys: Ctrl+Alt+1..n — RVC presets, Ctrl+Alt+0 — voice off.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return
      if (matchesHotkey(event, 'ctrl+alt+0')) {
        event.preventDefault()
        setAi({ enabled: false, local: false })
        return
      }
      const index = ['ctrl+alt+1', 'ctrl+alt+2', 'ctrl+alt+3'].findIndex((combo) => matchesHotkey(event, combo))
      if (index >= 0 && presets[index]) {
        event.preventDefault()
        void applyRvcPreset(presets[index])
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [presets, ai, connected, library])

  const importModel = async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({
        multiple: false,
        title: t('ai.importPick'),
        filters: [{ name: 'RVC models', extensions: ['onnx', 'pth', 'index', 'npy'] }],
      })
      if (typeof picked !== 'string' || !picked) return
      const result = await aiImportModel(picked, modelsDir ?? undefined)
      if (result.ok && result.value) {
        notify(t('ai.importDone', { file: result.value.file }))
        await refreshLibrary()
      } else {
        notify(t('ai.importFailed', { error: result.error ?? t('ai.opFailedGeneric') }))
      }
    } catch (error) {
      notify(t('ai.importFailed', { error: String(error) }))
    }
  }

  const convertFile = async () => {
    try {
      const { open, save } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({
        multiple: false,
        title: t('ai.convertPick'),
        filters: [{ name: 'Audio', extensions: ['wav', 'flac', 'ogg', 'mp3'] }],
      })
      if (typeof picked !== 'string' || !picked) return
      const target = await save({ title: t('ai.convertSave'), defaultPath: 'nexus-voice.wav' })
      if (typeof target !== 'string' || !target) return
      setBusy(true)
      const result = await aiConvertFile(picked, target, converterConfig())
      setBusy(false)
      if (result.ok && result.value) {
        notify(
          t('ai.convertDone', { output: result.value.output, seconds: result.value.seconds, rate: result.value.sampleRate }),
        )
      } else {
        notify(t('ai.convertFailed', { error: result.error ?? t('ai.opFailedGeneric') }))
      }
    } catch (error) {
      setBusy(false)
      notify(t('ai.convertFailed', { error: String(error) }))
    }
  }

  const ping = async () => {
    setBusy(true)
    const result = await pingAiSidecar()
    setBusy(false)
    notify(
      result.ok
        ? t('ai.pong', { ms: result.ai?.roundtripMs?.toFixed(1) ?? '—' })
        : result.error ?? t('ai.noPong'),
    )
  }

  // Honest end-to-end voice latency: engine buffering + sidecar round-trip.
  const latencyMs =
    telemetry && telemetry.active
      ? Math.round(telemetry.latencyMs + telemetry.lastRoundtripMs + ai.crossfadeMs)
      : null

  const modelCards = library && library.length > 0 ? library : models.map((item) => ({
    name: LEGACY_MODEL_MAP[item.id] ?? item.id,
    file: libraryFileFor(LEGACY_MODEL_MAP[item.id] ?? item.id) ?? item.id,
    backend: 'onnx' as const,
    sizeMb: item.sizeMb,
    sampleRate: item.sampleRate,
    hasIndex: false,
    installed: item.installed,
    note: undefined,
  }))

  return (
    <>
      <div className="ai-hero">
        <div className="ai-hero-title">
          <Sparkles size={15} className="spark" />
          NEXUS VOICE AI
          <span className="pill" style={{ marginLeft: 'auto' }}>
            {ai.local ? 'LOCAL DSP' : 'RVC v2'}
          </span>
        </div>
        <div className="ai-hero-sub">{t('ai.heroSub')}</div>
        <div className="ai-status">
          <span
            className={`dot ${connected ? 'good' : link.state === 'error' ? 'bad' : ''}`}
            style={{
              width: 6,
              height: 6,
              borderRadius: 99,
              background: connected ? 'var(--good)' : link.state === 'error' ? 'var(--bad)' : 'var(--muted, #8b8b9a)',
            }}
          />
          <span>
            <b>{link.backend}</b> · {link.state === 'offline' ? t('ai.offlineSidecar') : link.state} · RTF{' '}
            {connected ? link.rtf.toFixed(2) : model ? model.rtf.toFixed(2) : '—'}
          </span>
        </div>
      </div>

      <section className="fx-block voice-lab">
        <header className="fx-block-head">
          <span className="fx-icon"><Waves size={13} /></span>
          <span className="fx-title">{t('ai.localVoices')}</span>
          <span className="fx-sub">{ai.local && ai.enabled ? t('ai.liveDsp') : t('ai.off')}</span>
          <Switch
            on={ai.local}
            onChange={(value) => setAi({ local: value, enabled: value || ai.enabled, mode: value ? 'dsp' : ai.mode })}
            ariaLabel={t('ai.localSwitch')}
          />
        </header>
        <div className="fx-block-body">
          <div className="voice-preset-grid">
            {VOICE_PRESETS.map((preset) => {
              const active = ai.enabled && ai.local && ai.pitch === preset.pitch && ai.formant === preset.formant
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`voice-preset${active ? ' on' : ''}`}
                  onClick={() => applyVoice(preset)}
                  title={t(voiceKey(preset.id, 'hint'))}
                >
                  <span className="voice-preset-name">{t(voiceKey(preset.id, 'name'))}</span>
                  <span className="voice-preset-meta">{preset.pitch > 0 ? '+' : ''}{preset.pitch} st · formant {preset.formant > 0 ? '+' : ''}{preset.formant}</span>
                </button>
              )
            })}
            <button
              type="button"
              className={`voice-preset off${!ai.enabled || !ai.local ? ' on' : ''}`}
              onClick={() => setAi({ enabled: false, local: false })}
            >
              <span className="voice-preset-name">{t('voice.none.name')}</span>
              <span className="voice-preset-meta">{t('voice.none.hint')}</span>
            </button>
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="ai-source">{t('ai.source')}</label>
            <Select
              value={ai.source ?? 'hw1'}
              options={STRIP_ORDER.slice(0, 6).map((id) => ({
                value: id,
                label: `${strips[id]?.name ?? id} · ${strips[id]?.deviceId || t('ai.noDevice')}`,
              }))}
              onChange={(val) => setAi({ source: val as typeof ai.source })}
            />
          </div>
          <p className="tiny faint" style={{ margin: '8px 0 0', lineHeight: 1.45 }}>
            {t('ai.voiceNote')}
          </p>
        </div>
      </section>

      <section className="fx-block">
        <header className="fx-block-head">
          <span className="fx-icon"><Sparkles size={13} /></span>
          <span className="fx-title">{t('ai.rvcPresets')}</span>
          <span className="fx-sub">{connected ? 'RVC v2' : t('ai.offlineSidecar')}</span>
        </header>
        <div className="fx-block-body">
          <div className="voice-preset-grid">
            {presets.map((preset, index) => {
              const done = installed(preset.id)
              const active = !ai.local && ai.enabled && effectiveModelId === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`voice-preset${active ? ' on' : ''}`}
                  onClick={() => void applyRvcPreset(preset)}
                  disabled={downloadingId === preset.id}
                  title={`${preset.note} · ${t('ai.hotkeys')}`}
                >
                  <span className="voice-preset-name">
                    {preset.name}
                    <span className="tag" style={{ marginLeft: 6 }}>Ctrl+Alt+{index + 1}</span>
                  </span>
                  <span className="voice-preset-meta">
                    {downloadingId === preset.id
                      ? (downloadNote ?? t('ai.rvcDownloading', { done: 0, total: 1 }))
                      : done
                        ? t('ai.rvcApply')
                        : `${t('ai.download')} · ${preset.hf.split('::')[1]}`}
                  </span>
                </button>
              )
            })}
          </div>
          <p className="tiny faint" style={{ margin: '8px 0 0', lineHeight: 1.45 }}>
            {t('ai.rvcSub')}
          </p>
        </div>
      </section>

      <section className="fx-block">
        <header className="fx-block-head">
          <span className="fx-icon"><Activity size={13} /></span>
          <span className="fx-title">{t('ai.latencyLabel')}</span>
          <span className="fx-sub">{telemetry?.active ? t('ai.latencyLive') : t('ai.latencyIdle')}</span>
        </header>
        <div className="fx-block-body">
          <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 22, fontWeight: 700, color: latencyMs && latencyMs > 1000 ? 'var(--warning, #d9893d)' : 'var(--good)' }}>
              {latencyMs !== null ? t('ai.latencyValue', { ms: latencyMs }) : '—'}
            </span>
            <span className="tag">
              RTF {telemetry ? telemetry.rtf.toFixed(2) : '—'} · drop {telemetry?.chunksDropped ?? 0} · underrun {telemetry?.underruns ?? 0}
            </span>
          </div>
          {telemetry?.overloaded ? (
            <p className="tiny" style={{ margin: '6px 0 0', color: 'var(--warning, #d9893d)', fontWeight: 600 }}>
              {t('ai.overload')}
            </p>
          ) : null}
          <p className="tiny faint" style={{ margin: '8px 0 0', lineHeight: 1.45 }}>
            {t('ai.latencyTip')}
          </p>
        </div>
      </section>

      <AiConfig />

      <section className="fx-block">
        <header className="fx-block-head">
          <span className="fx-icon">
            <Plug size={13} />
          </span>
          <span className="fx-title">{t('ai.sidecar')}</span>
          <span className="fx-sub">{connected ? link.backend : link.state.toUpperCase()}</span>
        </header>
        <div className="fx-block-body">
          <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
            <span className="tiny faint">{link.endpoint}</span>
            <span className="tag">
              {link.sampleRate} Hz · {t('ai.frames', { n: link.chunkFrames })}
            </span>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            {connected ? (
              <button type="button" className="btn small grow" onClick={disconnect} disabled={busy}>
                <Power size={12} /> {t('ai.disconnect')}
              </button>
            ) : (
              <>
                <button type="button" className="btn small grow" onClick={connect} disabled={busy}>
                  <Plug size={12} /> {t('ai.connectSidecar')}
                </button>
                <button type="button" className="btn small" onClick={startSidecar} disabled={busy} title="tools/ai-sidecar">
                  <Cpu size={12} /> {t('ai.startSidecar')}
                </button>
              </>
            )}
            <button
              type="button"
              className="btn small"
              onClick={ping}
              disabled={busy || !connected}
              title={t('ai.pingTip')}
            >
              <RefreshCw size={12} />
            </button>
            {connected ? (
              <button type="button" className="btn small" onClick={stopSidecar} disabled={busy} title="tools/ai-sidecar">
                <Power size={12} />
              </button>
            ) : null}
          </div>
          <p className="tiny faint" style={{ margin: '8px 0 0', lineHeight: 1.45 }}>
            {link.message}
          </p>
          {link.model ? (
            <p className="tiny faint" style={{ margin: '4px 0 0' }}>
              {t('ai.model')} <span className="accent">{link.model}</span>
            </p>
          ) : null}
        </div>
      </section>

      <section className="fx-block">
        <header className="fx-block-head">
          <span className="fx-icon">
            <Waves size={13} />
          </span>
          <span className="fx-title">{t('ai.chainMode')}</span>
          <span className="fx-sub">{ai.enabled ? ai.mode.toUpperCase() : 'BYPASS'}</span>
          <Switch on={ai.enabled} onChange={(value) => setAi({ enabled: value })} ariaLabel={t('ai.aiSwitch')} />
        </header>
        <div className="fx-block-body">
          <div className="seg" style={{ width: '100%' }}>
            {MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                title={t(item.hint)}
                className={mode === item.id ? 'on' : ''}
                style={{ flex: 1 }}
                onClick={() => {
                  if (item.id === 'off') setAi({ enabled: false, local: false })
                  else setAi({ enabled: true, mode: item.id, local: item.id === 'dsp' })
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="fx-block">
        <header className="fx-block-head">
          <span className="fx-icon">
            <Cpu size={13} />
          </span>
          <span className="fx-title">{t('ai.voiceModel')}</span>
          <span className="fx-sub">{t('ai.installed', { n: (library ?? modelCards).filter((item) => item.installed).length })}</span>
        </header>
        <div className="fx-block-body">
          <div className="model-list">
            {modelCards.map((item) => (
              <button
                key={item.file}
                type="button"
                className={`model-card${item.file === libraryFileFor(effectiveModelId) ? ' on' : ''}`}
                onClick={() => {
                  const preset = presets.find((candidate) => candidate.hf.split('::')[1] === item.file)
                  if (preset) void applyRvcPreset(preset)
                  else if (item.installed) setAi({ modelId: item.file })
                  else notify(`${item.name}: ${item.note ?? t('ai.needsConversion')}`)
                }}
              >
                <span className="model-avatar">{item.name.slice(0, 1)}</span>
                <span className="model-info">
                  <span className="model-name">{item.name}</span>
                  <span className="model-meta">
                    <span>{item.backend === 'pth' ? '.pth' : '.onnx'}</span>
                    <span>·</span>
                    <span>{item.sizeMb} MB</span>
                    {item.sampleRate ? (
                      <>
                        <span>·</span>
                        <span>{(item.sampleRate / 1000).toFixed(0)} kHz</span>
                      </>
                    ) : null}
                    {item.hasIndex ? <span className="tag">index</span> : null}
                  </span>
                </span>
                <span className="model-install" style={item.installed ? { color: 'var(--good)' } : undefined}>
                  {item.installed ? '✓' : item.note ?? t('ai.needsConversion')}
                </span>
              </button>
            ))}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" className="btn small grow" onClick={() => void importModel()}>
              <Download size={12} /> {t('ai.importModel')}
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => notify(t('ai.modelsDir', { dir: modelsDir ?? 'Documents/Nexus-Mixer/VoiceModels' }))}
              title={modelsDir ?? 'Documents/Nexus-Mixer/VoiceModels'}
            >
              <FolderOpen size={12} />
            </button>
            <button type="button" className="btn small grow" onClick={() => void convertFile()} disabled={busy}>
              <Waves size={12} /> {t('ai.convertFile')}
            </button>
          </div>
          {busy ? (
            <div className="op-skeleton" role="status">
              <span className="nx-skel" />
              <span>{t('ai.busy')}</span>
            </div>
          ) : null}
        </div>
      </section>

      <section className="fx-block">
        <header className="fx-block-head">
          <span className="fx-icon">
            <Gauge size={13} />
          </span>
          <span className="fx-title">{t('ai.convParams')}</span>
          <span className="fx-sub">{ai.chunkMs} ms chunk</span>
        </header>
        <div className="fx-block-body">
          <div className="knob-row">
            <Knob
              label="PITCH"
              value={ai.pitch}
              min={-24}
              max={24}
              step={1}
              unit=" st"
              defaultValue={0}
              format={(value) => `${value > 0 ? '+' : ''}${value.toFixed(0)} st`}
              onChange={(value) => setAi({ pitch: value })}
            />
            <Knob
              label="FORMANT"
              value={ai.formant}
              min={-12}
              max={12}
              step={0.5}
              unit=" st"
              defaultValue={0}
              onChange={(value) => setAi({ formant: value })}
            />
            <Knob
              label="MIX"
              value={ai.mix}
              min={0}
              max={100}
              step={1}
              unit="%"
              defaultValue={100}
              onChange={(value) => setAi({ mix: value })}
            />
          </div>
          <div className="knob-row" style={{ marginTop: 10 }}>
            <Knob
              label="INDEX"
              value={ai.indexRate}
              min={0}
              max={1}
              step={0.01}
              defaultValue={0.75}
              format={(value) => value.toFixed(2)}
              onChange={(value) => setAi({ indexRate: value })}
            />
            <Knob
              label="GATE"
              value={ai.gateDb}
              min={-90}
              max={0}
              step={1}
              unit=" dB"
              defaultValue={-55}
              onChange={(value) => setAi({ gateDb: value })}
            />
            <Knob
              label="X-FADE"
              value={ai.crossfadeMs}
              min={0}
              max={200}
              step={5}
              unit=" ms"
              defaultValue={40}
              onChange={(value) => setAi({ crossfadeMs: value })}
            />
            <Knob
              label="EXTRA CTX"
              value={ai.extraContext}
              min={0}
              max={20}
              step={1}
              unit=" fr"
              defaultValue={2}
              onChange={(value) => setAi({ extraContext: value })}
            />
          </div>

          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="ai-chunk">{t('ai.chunkSize')}</label>
            <Select
              value={String(ai.chunkMs)}
              options={[
                { value: '40', label: t('ai.chunk40') },
                { value: '80', label: t('ai.chunk80') },
                { value: '120', label: t('ai.chunk120') },
                { value: '160', label: t('ai.chunk160') },
                { value: '240', label: t('ai.chunk240') },
                { value: '320', label: t('ai.chunk320') },
              ]}
              onChange={(val) => setAi({ chunkMs: Number(val) as typeof ai.chunkMs })}
            />
          </div>

          <div className="field" style={{ marginTop: 9 }}>
            <label htmlFor="ai-gpu">{t('ai.inference')}</label>
            <Select
              value={String(ai.gpuIndex)}
              options={[
                { value: '0', label: t('ai.gpu0') },
                { value: '1', label: t('ai.gpu1') },
                { value: '-1', label: t('ai.cpu') },
              ]}
              onChange={(val) => setAi({ gpuIndex: Number(val) })}
            />
          </div>

          <div className="toggle-row">
            <span className="t-label">{t('ai.denoise')}</span>
            <Switch on={ai.denoise} onChange={(value) => setAi({ denoise: value })} ariaLabel={t('ai.denoiseAria')} />
          </div>
        </div>
      </section>

      <div className="ai-warning">
        <RichText text={t('ai.warning')} />
      </div>
    </>
  )
}

export default AiPanel
