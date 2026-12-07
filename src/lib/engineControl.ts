/**
 * High-level engine transport used by UI controls.
 *
 * The low-level bridge is intentionally silent about failures (it returns
 * `null`); these helpers turn that into a human-readable result and keep the
 * Zustand snapshot in sync after start/stop.
 */

import { publishMeterLevels } from '../audio/meterBus'
import { t } from '../i18n'
import { useMixer } from '../store/useMixer'
import type {
  AiDownloadProgress,
  AiModelsReply,
  AiStatus,
  AiTelemetryInfo,
  EngineStatus,
  RecorderStatus,
  RuntimeInfo,
} from '../types'
import { engineBridge, getLastEngineError, snapshotOf } from './engineBridge'

export interface EngineActionResult {
  ok: boolean
  error?: string
  status?: EngineStatus
  info?: RuntimeInfo | null
}

export interface AiActionResult {
  ok: boolean
  error?: string
  ai?: AiStatus
}

/** Depth of in-flight start/stop/restart operations; a status poll can report `running:false` mid-flight. */
let busyDepth = 0

export const engineBusy = (): boolean => busyDepth > 0

export function applyEngineStatus(status: EngineStatus): void {
  useMixer.getState().setStatus({
    running: status.running,
    api: status.api,
    sampleRate: status.sampleRate,
    bufferSize: status.bufferSize,
    latencyMs: status.latencyMs,
    cpuPercent: status.cpuPercent,
    xruns: status.xruns,
    frames: status.frames,
    driver: status.driver,
    aiStatus: status.ai?.state ?? status.aiStatus,
    aiBackend: status.ai?.backend ?? status.aiBackend,
    ai: status.ai,
  })
}

export function applyAiStatus(ai: AiStatus): void {
  useMixer.getState().setStatus({
    ai,
    aiStatus: ai.state,
    aiBackend: ai.backend,
  })
}

export async function connectAiSidecar(
  config?: Record<string, unknown>,
): Promise<AiActionResult> {
  if (!engineBridge.available) {
    return { ok: false, error: t('ai.desktopOnly') }
  }
  // The sidecar handshake derives its chunk size from the last mixer snapshot.
  // Publish the current AI settings first so a fresh launch connects with the
  // chunk size the user actually selected instead of the default.
  await engineBridge.setMixerState(snapshotOf(useMixer.getState()))
  const result = await engineBridge.callResult<AiStatus>('connect_ai_sidecar', { config })
  const ai = result.value
  if (!result.ok || !ai) {
    return { ok: false, error: result.error ?? t('ai.connectError') }
  }
  applyAiStatus(ai)
  return { ok: true, ai }
}

export async function disconnectAiSidecar(): Promise<AiActionResult> {
  if (!engineBridge.available) {
    return { ok: false, error: t('ai.desktopOnly') }
  }
  const result = await engineBridge.callResult<AiStatus>('disconnect_ai_sidecar')
  const ai = result.value
  if (!result.ok || !ai) {
    return { ok: false, error: result.error ?? t('ai.disconnectError') }
  }
  applyAiStatus(ai)
  return { ok: true, ai }
}

export async function pingAiSidecar(): Promise<AiActionResult> {
  if (!engineBridge.available) {
    return { ok: false, error: t('ai.desktopOnly') }
  }
  const ai = await engineBridge.pingAi()
  if (!ai) {
    return { ok: false, error: getLastEngineError() ?? t('ai.pingError') }
  }
  applyAiStatus(ai)
  return { ok: true, ai }
}

export async function refreshEngineInfo(): Promise<RuntimeInfo | null> {
  const info = await engineBridge.getEngineInfo()
  if (info) useMixer.getState().setRuntimeInfo(info)
  return info
}

export async function startEngine(): Promise<EngineActionResult> {
  if (!engineBridge.available) {
    return { ok: false, error: t('engine.desktopOnly') }
  }
  busyDepth += 1
  try {
    // Always publish the freshest snapshot first: `start_engine` builds the
    // device graph from the last snapshot received by Rust.
    await engineBridge.setMixerState(snapshotOf(useMixer.getState()))
    // Errors travel with the call: a background status poll can no longer wipe
    // the message before it is read.
    const result = await engineBridge.callResult<EngineStatus>('start_engine')
    if (!result.ok || !result.value) {
      return { ok: false, error: result.error ?? t('engine.startFailed') }
    }
    const status = result.value

    applyEngineStatus(status)
    const info = await refreshEngineInfo()
    const recorder = await engineBridge.callResult<RecorderStatus>('get_recorder_status')
    useMixer.getState().setRecorderStatus(recorder.ok ? recorder.value : null)
    return { ok: true, status, info }
  } finally {
    busyDepth -= 1
  }
}

export async function stopEngine(): Promise<EngineActionResult> {
  if (!engineBridge.available) {
    return { ok: false, error: t('engine.desktopOnly') }
  }
  busyDepth += 1
  try {
    const result = await engineBridge.callResult<EngineStatus>('stop_engine')
    if (!result.ok || !result.value) {
      return { ok: false, error: result.error ?? t('engine.stopFailed') }
    }
    const status = result.value

    applyEngineStatus(status)
    useMixer.getState().setRuntimeInfo(null)
    useMixer.getState().setRecorderStatus(null)
    publishMeterLevels(null)
    return { ok: true, status }
  } finally {
    busyDepth -= 1
  }
}

/**
 * Rebuild the device graph without reloading the UI. Used by the hot-plug
 * watcher and the callback watchdog; the mixer snapshot is preserved, so the
 * user does not lose any settings.
 */
export async function restartEngine(): Promise<EngineActionResult> {
  if (!engineBridge.available) {
    return { ok: false, error: t('engine.desktopOnly') }
  }
  busyDepth += 1
  try {
    const stopped = await engineBridge.callResult<EngineStatus>('stop_engine')
    if (!stopped.ok) {
      // Starting on top of a graph that refused to stop would either fail or
      // leave two runtimes fighting for the same endpoints.
      return { ok: false, error: stopped.error ?? t('engine.stopFailed') }
    }
    useMixer.getState().setRuntimeInfo(null)
    useMixer.getState().setRecorderStatus(null)
    publishMeterLevels(null)
    const first = await startEngine()
    if (first.ok) return first
    // WASAPI releases an endpoint a moment after the old stream is dropped.
    // Starting immediately after a stop can hit AUDCLNT_E_DEVICE_IN_USE on a
    // cable that is perfectly fine; one short retry avoids dropping the engine
    // on a transient hand-off.
    await new Promise((resolve) => setTimeout(resolve, 350))
    return await startEngine()
  } finally {
    busyDepth -= 1
  }
}

/* ─────────────── AI voice library (RVC, D08-13) ─────────────── */

/** Voice-model library folder used by the sidecar and the import helper. */
export async function aiModelsDir(): Promise<string | null> {
  if (!engineBridge.available) return null
  return engineBridge.callResult<string>('ai_models_dir').then((r) => r.value ?? null)
}

/** Scan the voice-model library through the sidecar. */
export async function aiListModels(dir?: string): Promise<AiModelsReply | null> {
  if (!engineBridge.available) return null
  const result = await engineBridge.callResult<AiModelsReply>('ai_list_models', dir ? { dir } : {})
  return result.ok ? (result.value ?? null) : null
}

/** Result of a long AI sidecar operation; the real error text is preserved. */
export interface AiOpResult<V> {
  ok: boolean
  error?: string
  value?: V
}

/** Start a background model download; poll with `aiDownloadProgress`. */
export async function aiDownloadModel(modelRef: string, dir?: string): Promise<AiOpResult<null>> {
  if (!engineBridge.available) return { ok: false, error: t('ai.desktopOnly') }
  const result = await engineBridge.callResult<null>('ai_download_model', {
    modelRef,
    ...(dir ? { dir } : {}),
  })
  return result.ok ? { ok: true } : { ok: false, error: result.error ?? t('ai.opFailedGeneric') }
}

export async function aiDownloadProgress(): Promise<AiDownloadProgress | null> {
  if (!engineBridge.available) return null
  const result = await engineBridge.callResult<AiDownloadProgress>('ai_download_progress')
  return result.value ?? null
}

/** Copy a user-picked model file into the library folder. */
export async function aiImportModel(
  source: string,
  dir?: string,
): Promise<AiOpResult<{ file: string; backend: string }>> {
  if (!engineBridge.available) return { ok: false, error: t('ai.desktopOnly') }
  const result = await engineBridge.callResult<{ file: string; backend: string }>('ai_import_model', {
    source,
    ...(dir ? { dir } : {}),
  })
  return result.ok && result.value
    ? { ok: true, value: result.value }
    : { ok: false, error: result.error ?? t('ai.opFailedGeneric') }
}

/** Convert a complete audio file through the RVC engine. */
export async function aiConvertFile(
  input: string,
  output: string,
  config?: Record<string, unknown>,
): Promise<AiOpResult<{ output: string; sampleRate: number; seconds: number }>> {
  if (!engineBridge.available) return { ok: false, error: t('ai.desktopOnly') }
  const result = await engineBridge.callResult<{ output: string; sampleRate: number; seconds: number }>(
    'ai_convert_file',
    { input, output, ...(config ? { config } : {}) },
  )
  return result.ok && result.value
    ? { ok: true, value: result.value }
    : { ok: false, error: result.error ?? t('ai.opFailedGeneric') }
}

/** Start the bundled sidecar process (onnx backend). */
export async function aiStartSidecar(): Promise<{ ok: boolean; message: string | null }> {
  if (!engineBridge.available) return { ok: false, message: null }
  const result = await engineBridge.callResult<string>('ai_start_sidecar')
  return result.ok
    ? { ok: true, message: result.value ?? null }
    : { ok: false, message: result.error ?? null }
}

export async function aiStopSidecar(): Promise<string | null> {
  if (!engineBridge.available) return null
  const result = await engineBridge.callResult<string>('ai_stop_sidecar')
  return result.value ?? result.error ?? null
}

/** Realtime AI telemetry for the latency indicator (null while stopped). */
export async function getAiTelemetry(): Promise<AiTelemetryInfo | null> {
  if (!engineBridge.available) return null
  const result = await engineBridge.callResult<AiTelemetryInfo>('get_ai_telemetry')
  return result.value ?? null
}

/** Push converter parameters to the connected sidecar without a reconnect. */
export async function configureAiSidecar(config?: Record<string, unknown>): Promise<AiActionResult> {
  if (!engineBridge.available) return { ok: false, error: t('ai.desktopOnly') }
  await engineBridge.setMixerState(snapshotOf(useMixer.getState()))
  const ai = await engineBridge.configureAi(config ?? {})
  if (!ai) return { ok: false, error: getLastEngineError() ?? t('ai.connectError') }
  applyAiStatus(ai)
  return { ok: true, ai }
}
