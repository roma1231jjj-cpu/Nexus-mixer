//! Nexus-Mixer desktop shell.
//!
//! The React UI talks to the engine through a small, explicit command surface.
//! Every command returns data in the exact shape the UI already uses for its
//! browser-only mock, so `src/lib/engineBridge.ts` can transparently switch
//! between "simulated" and "real" without touching components.

pub mod engine;

use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WindowEvent,
};

use crate::engine::{
    ai::{
        control_request, start_sidecar_process, stop_sidecar_process, voice_models_dir,
        AiDownloadProgress, AiStatus, DEFAULT_HOST, DEFAULT_PORT,
    },
    devices,
    graph::{MeterLevels, MixerParams},
    model::{AudioDeviceInfo, DriverStatus, EngineConfig, EngineStatus},
    recorder::RecorderStatus,
    runtime::RuntimeInfo,
    state::EngineState,
};

type SharedEngine<'a> = State<'a, Arc<EngineState>>;

/// Enumerate WASAPI input/output endpoints.
///
/// Individual endpoint failures are ignored inside [`devices::enumerate`].
#[tauri::command]
async fn list_audio_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    // CPAL endpoint enumeration takes several seconds with twelve VAC lines;
    // run it off the IPC/main thread so device refresh never freezes the UI.
    tauri::async_runtime::spawn_blocking(devices::enumerate)
        .await
        .map_err(|error| format!("Не удалось перечислить аудиоустройства: {error}"))?
        .map_err(|error| format!("Не удалось перечислить аудиоустройства: {error:#}"))
}

/// Snapshot of the engine, suitable for polling from the UI status bar.
#[tauri::command]
async fn get_engine_status(state: SharedEngine<'_>) -> Result<EngineStatus, String> {
    Ok(state.status())
}

/// Publish a new engine configuration and return the resulting snapshot.
/// If the engine is running, only audio-affecting changes restart the streams;
/// tray/autostart switches are applied silently.
#[tauri::command]
async fn set_engine_config(
    config: EngineConfig,
    state: tauri::State<'_, Arc<EngineState>>,
) -> Result<EngineStatus, String> {
    // Stopping and restarting the graph closes and reopens every WASAPI
    // endpoint, which takes seconds. It must never run on the IPC/main thread,
    // otherwise the whole window (faders included) freezes while the devices
    // are rebuilt.
    let engine = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let previous = engine.config();
        let was_running = engine.is_engine_running();
        let restart = was_running && previous.audio_changed(&config);
        if restart {
            engine.stop_engine();
        }
        engine.set_config(config);
        if restart {
            engine.start_engine(engine.config(), engine.mixer_snapshot())?;
        }
        Ok(engine.status())
    })
    .await
    .map_err(|error| format!("Не удалось применить настройки аудио: {error}"))?
}

/// Store the last mixer snapshot and, when the engine is live, publish it as
/// allocation-free graph parameters.
#[tauri::command]
fn set_mixer_state(snapshot: serde_json::Value, state: SharedEngine<'_>) -> Result<(), String> {
    let params: MixerParams = serde_json::from_value(snapshot.clone())
        .map_err(|error| format!("Некорректный snapshot микшера: {error}"))?;
    state.publish_ai(&snapshot);
    state.set_mixer_snapshot(snapshot);
    state.publish_params(params.to_graph());
    state.publish_recorder(params.recorder);
    Ok(())
}

/// Read back the last snapshot (used for window reloads and diagnostics).
#[tauri::command]
fn get_mixer_state(state: SharedEngine<'_>) -> serde_json::Value {
    state.mixer_snapshot()
}

/// Start the real WASAPI engine with the last published configuration and
/// mixer snapshot. Returns an actionable error instead of silently flipping the
/// status flag, so the UI can show why the device graph could not be opened.
#[tauri::command]
async fn start_engine(state: SharedEngine<'_>) -> Result<EngineStatus, String> {
    // Building the WASAPI graph is blocking work (dozens of endpoints can take
    // many seconds). Keep it off the IPC/main thread so the window stays
    // responsive and status polling does not queue behind the device open.
    let engine = Arc::clone(state.inner());
    let config = engine.config();
    let snapshot = engine.mixer_snapshot();
    let starter = Arc::clone(&engine);
    tauri::async_runtime::spawn_blocking(move || starter.start_engine(config, snapshot))
        .await
        .map_err(|error| format!("Не удалось запустить аудиодвижок: {error}"))??;
    tracing::info!("engine start requested");
    Ok(engine.status())
}

#[tauri::command]
async fn stop_engine(state: SharedEngine<'_>) -> Result<EngineStatus, String> {
    // Dropping the runtime joins the audio thread and lets WASAPI release every
    // stream, which can take a moment with a dozen endpoints. Do it off the main
    // thread so the UI keeps responding while the graph shuts down.
    let engine = Arc::clone(state.inner());
    let fallback = Arc::clone(&engine);
    Ok(
        match tauri::async_runtime::spawn_blocking(move || {
            engine.stop_engine();
            engine.status()
        })
        .await
        {
            Ok(status) => status,
            Err(_) => fallback.status(),
        },
    )
}

/// Latest peak levels (dBFS) for the five strips and five buses.
/// `null` means the engine is not running.
#[tauri::command]
async fn get_meter_levels(state: SharedEngine<'_>) -> Result<Option<MeterLevels>, String> {
    Ok(state.meters())
}

/// Runtime details of the live device graph: actual sample rate, endpoint
/// count and non-fatal warnings collected while opening WASAPI streams.
#[tauri::command]
async fn get_engine_info(state: SharedEngine<'_>) -> Result<Option<RuntimeInfo>, String> {
    Ok(state.runtime_info())
}

/// Live recorder state (file path, elapsed time, dropped frames, last error).
#[tauri::command]
async fn get_recorder_status(state: SharedEngine<'_>) -> Result<Option<RecorderStatus>, String> {
    Ok(state.recorder_status())
}

#[tauri::command]
async fn get_driver_status(state: SharedEngine<'_>) -> Result<DriverStatus, String> {
    Ok(state.driver())
}

/// Minimal base64 decoder (RFC 4648, no padding errors tolerated silently).
fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut output = Vec::with_capacity(input.len() * 3 / 4 + 4);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for byte in input.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => continue,
            _ if byte.is_ascii_whitespace() => continue,
            _ => return Err("некорректная base64-строка сэмпла".into()),
        } as u32;
        buffer = (buffer << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    Ok(output)
}

/// Upload decoded PCM for a sound pad. Works while the engine is stopped:
/// the bank stores the sample and starts playing it once the graph is live.
#[tauri::command]
fn pad_load(
    id: String,
    sample_rate: u32,
    channels: u16,
    data: String,
    state: SharedEngine<'_>,
) -> Result<(), String> {
    let bytes = decode_base64(&data)?;
    if bytes.len() % 4 != 0 {
        return Err("размер PCM не кратен четырём байтам".into());
    }
    let pcm: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
        .collect();
    state.pads().load(id, sample_rate, channels, pcm)
}

#[tauri::command]
fn pad_unload(id: String, state: SharedEngine<'_>) -> Result<(), String> {
    state.pads().unload(&id)
}

/// Pad parameters shared by `pad_play` and `pad_update`.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PadPlayRequest {
    volume: f32,
    pan: f32,
    #[serde(rename = "loop")]
    loop_play: bool,
    pitch: f32,
    /// `master`, a strip id (`hw1`, `vaio`, …) or a bus id (`A1`, `B7`, …).
    target: String,
    /// Start delay in milliseconds, used by the sequencer.
    delay_ms: f32,
}

impl Default for PadPlayRequest {
    fn default() -> Self {
        Self {
            volume: 1.0,
            pan: 0.0,
            loop_play: false,
            pitch: 0.0,
            target: "master".into(),
            delay_ms: 0.0,
        }
    }
}

impl PadPlayRequest {
    fn into_params(self, sample_rate: u32) -> Result<engine::pads::PadParams, String> {
        let target = engine::pads::parse_target(&self.target)
            .ok_or_else(|| format!("неизвестная цель маршрутизации: {}", self.target))?;
        let delay_ms = if self.delay_ms.is_finite() {
            self.delay_ms.clamp(0.0, 5_000.0)
        } else {
            0.0
        };
        Ok(engine::pads::PadParams {
            volume: self.volume,
            pan: self.pan,
            loop_play: self.loop_play,
            pitch: self.pitch,
            target,
            delay_frames: (delay_ms * sample_rate as f32 / 1_000.0).round() as u32,
        })
    }
}

fn pad_sample_rate(state: &EngineState) -> u32 {
    state
        .runtime_info()
        .map(|info| info.sample_rate)
        .filter(|rate| *rate > 0)
        .unwrap_or_else(|| state.config().sample_rate)
        .max(1)
}

#[tauri::command]
fn pad_play(id: String, params: PadPlayRequest, state: SharedEngine<'_>) -> Result<(), String> {
    let rate = pad_sample_rate(&state);
    state.pads().play(&id, params.into_params(rate)?)
}

#[tauri::command]
fn pad_update(id: String, params: PadPlayRequest, state: SharedEngine<'_>) -> Result<(), String> {
    let rate = pad_sample_rate(&state);
    state.pads().update(&id, params.into_params(rate)?)
}

#[tauri::command]
fn pad_stop(id: String, state: SharedEngine<'_>) -> Result<(), String> {
    state.pads().stop(&id)
}

#[tauri::command]
fn pad_stop_all(state: SharedEngine<'_>) -> Result<(), String> {
    state.pads().stop_all()
}

/// Peak level 0..1 per playing pad, read from atomics.
#[tauri::command]
async fn pad_levels(
    state: SharedEngine<'_>,
) -> Result<std::collections::BTreeMap<String, f32>, String> {
    Ok(state.pads().levels())
}

#[tauri::command]
fn pad_loaded(state: SharedEngine<'_>) -> Vec<String> {
    state.pads().loaded()
}

#[tauri::command]
async fn pad_active(state: SharedEngine<'_>) -> Result<Vec<String>, String> {
    Ok(state.pads().active())
}

/// Rename detected virtual cable endpoints to `Nexus Cable B1..B12`.
///
/// The endpoint properties live under HKLM, so the script is launched through
/// UAC. The app itself stays non-elevated. The script only touches endpoints
/// whose friendly name contains "cable" or "nexus".
#[tauri::command]
fn rename_virtual_cables(app: AppHandle) -> Result<String, String> {
    let bundled_script: PathBuf = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/rename-cables.ps1")
    } else {
        app.path()
            .resource_dir()
            .map_err(|error| format!("Не найден каталог ресурсов: {error}"))?
            .join("resources/rename-cables.ps1")
    };

    // The portable build is a single .exe with no resources directory. Keep the
    // cable-rename action functional there by materialising the embedded script
    // into %TEMP% on first use.
    let script = if bundled_script.exists() {
        bundled_script
    } else {
        let fallback = std::env::temp_dir().join("nexus-rename-cables.ps1");
        std::fs::write(&fallback, include_str!("../resources/rename-cables.ps1"))
            .map_err(|error| format!("Не удалось подготовить скрипт переименования: {error}"))?;
        fallback
    };

    if !script.exists() {
        return Err(format!(
            "Не найден скрипт переименования: {}",
            script.display()
        ));
    }

    let escaped = script.display().to_string().replace('\'', "''");
    let command = format!(
        "$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','{escaped}'); exit $p.ExitCode"
    );
    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &command,
        ])
        .output()
        .map_err(|error| format!("Не удалось запустить PowerShell: {error}"))?;

    if output.status.success() {
        Ok(
            "Кабели переименованы. Перезапустите Nexus-Mixer, чтобы обновить список устройств."
                .into(),
        )
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            "Переименование отменено или не удалось. Нужны права администратора.".into()
        } else {
            stderr
        })
    }
}

/// Sample rate and chunk size the AI sidecar should use. While the engine is
/// live the actual clock-master rate wins; otherwise the requested config is
/// used. The chunk size comes from the published AI settings (default 160 ms).
fn ai_stream_format(state: &EngineState) -> (u32, u32) {
    let sample_rate = state
        .runtime_info()
        .map(|info| info.sample_rate)
        .filter(|rate| *rate > 0)
        .unwrap_or_else(|| state.config().sample_rate)
        .max(1);
    let chunk_ms = state
        .mixer_snapshot()
        .get("ai")
        .and_then(|ai| ai.get("chunkMs"))
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(160);
    let frames = (sample_rate as u64 * chunk_ms / 1000).clamp(160, 15_360) as u32;
    (sample_rate, frames)
}

/// Connect to the local Python sidecar and perform the protocol-v1 handshake.
/// `config` is forwarded as a `configure` message when the handshake succeeds.
#[tauri::command]
fn connect_ai_sidecar(
    host: Option<String>,
    port: Option<u16>,
    sample_rate: Option<u32>,
    chunk_frames: Option<u32>,
    config: Option<serde_json::Value>,
    state: SharedEngine<'_>,
) -> Result<AiStatus, String> {
    let (default_rate, default_chunk) = ai_stream_format(&state);
    let sample_rate = sample_rate.unwrap_or(default_rate).max(1);
    // Prefer an explicit chunk size, then the one in the `configure` payload
    // (the UI sends `chunk_ms`), then the last published snapshot.
    let chunk_frames = chunk_frames
        .or_else(|| {
            config
                .as_ref()
                .and_then(|value| value.get("chunk_ms"))
                .and_then(serde_json::Value::as_u64)
                .map(|ms| ((sample_rate as u64 * ms) / 1000).clamp(160, 15_360) as u32)
        })
        .unwrap_or(default_chunk);

    state.ai().connect(
        host.as_deref().unwrap_or(DEFAULT_HOST),
        port.unwrap_or(DEFAULT_PORT),
        sample_rate,
        chunk_frames,
    )?;

    if let Some(config) = config {
        // Audit-3 #11: a failing configuration after a successful handshake
        // must surface as an error, not as a silently "connected" sidecar.
        state.ai().configure(config)?;
    }
    Ok(state.ai().status())
}

#[tauri::command]
fn disconnect_ai_sidecar(state: SharedEngine<'_>) -> AiStatus {
    state.ai().disconnect()
}

/// Cached sidecar status. Also embedded in [`EngineStatus`], so the UI can read
/// it from the one-second status poll without an extra round-trip.
#[tauri::command]
async fn get_ai_status(state: SharedEngine<'_>) -> Result<AiStatus, String> {
    Ok(state.ai().status())
}

#[tauri::command]
async fn ping_ai_sidecar(state: SharedEngine<'_>) -> Result<AiStatus, String> {
    state.ai().ping()
}

#[tauri::command]
fn configure_ai_sidecar(
    config: serde_json::Value,
    state: SharedEngine<'_>,
) -> Result<AiStatus, String> {
    state.ai().configure(config)
}

/// Realtime AI telemetry (latency, RTF, underruns) for the honest latency indicator.
#[tauri::command]
async fn get_ai_telemetry(
    state: SharedEngine<'_>,
) -> Result<Option<engine::ai_audio::AiTelemetry>, String> {
    Ok(state.ai_telemetry())
}

/// Voice-model library folder (Documents/Nexus-Mixer/VoiceModels).
#[tauri::command]
fn ai_models_dir() -> String {
    voice_models_dir().display().to_string()
}

/// Scan the voice-model library through the sidecar (also returns the preset catalog).
#[tauri::command]
fn ai_list_models(
    host: Option<String>,
    port: Option<u16>,
    dir: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut message = serde_json::json!({ "type": "list_models" });
    if let Some(dir) = dir {
        message["dir"] = serde_json::json!(dir);
    }
    control_request(
        host.as_deref().unwrap_or(DEFAULT_HOST),
        port.unwrap_or(DEFAULT_PORT),
        message,
        std::time::Duration::from_secs(20),
    )
}

/// Download a voice model (`owner/repo::file.onnx`) into the library.
/// Runs in the background; poll with [`ai_download_progress`].
#[tauri::command]
fn ai_download_model(
    host: Option<String>,
    port: Option<u16>,
    dir: Option<String>,
    model_ref: String,
) -> Result<(), String> {
    // One shared progress slot: a second preset button must fail fast instead
    // of racing the running download to the same .part file (audit-4 #9).
    if engine::ai::is_download_busy() {
        return Err("Скачивание модели уже идёт — дождитесь завершения".to_string());
    }
    engine::ai::reset_download_progress();
    let host = host.unwrap_or_else(|| DEFAULT_HOST.to_string());
    let port = port.unwrap_or(DEFAULT_PORT);
    std::thread::spawn(move || {
        let mut message = serde_json::json!({ "type": "download_model", "ref": model_ref });
        if let Some(dir) = dir {
            message["dir"] = serde_json::json!(dir);
        }
        let result = control_request(&host, port, message, std::time::Duration::from_secs(3600));
        engine::ai::finish_download_progress(result);
    });
    Ok(())
}

#[tauri::command]
fn ai_download_progress() -> AiDownloadProgress {
    engine::ai::download_progress_snapshot()
}

/// Copy a user-picked model file (.onnx/.pth/.index) into the library folder.
#[tauri::command]
fn ai_import_model(source: String, dir: Option<String>) -> Result<serde_json::Value, String> {
    let target_dir = dir
        .map(std::path::PathBuf::from)
        .unwrap_or_else(voice_models_dir);
    std::fs::create_dir_all(&target_dir)
        .map_err(|error| format!("Не удалось создать папку моделей: {error}"))?;
    let source_path = std::path::PathBuf::from(&source);
    let extension = source_path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !matches!(extension.as_str(), "onnx" | "pth" | "index" | "npy") {
        return Err("Поддерживаются файлы .onnx, .pth, .index и .npy".into());
    }
    let file_name = source_path
        .file_name()
        .ok_or_else(|| "Некорректное имя файла".to_string())?
        .to_os_string();
    let target = target_dir.join(&file_name);
    std::fs::copy(&source_path, &target)
        .map_err(|error| format!("Не удалось скопировать модель: {error}"))?;
    Ok(serde_json::json!({
        "file": target.file_name().and_then(|n| n.to_str()).unwrap_or_default(),
        "path": target.display().to_string(),
        "backend": if extension == "onnx" { "onnx" } else { "pth" },
    }))
}

/// Convert a complete audio file through the RVC engine (offline, no live feed).
#[tauri::command]
fn ai_convert_file(
    host: Option<String>,
    port: Option<u16>,
    input: String,
    output: String,
    config: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let mut message =
        serde_json::json!({ "type": "convert_file", "input": input, "output": output });
    if let Some(config) = config {
        message["config"] = config;
    }
    control_request(
        host.as_deref().unwrap_or(DEFAULT_HOST),
        port.unwrap_or(DEFAULT_PORT),
        message,
        std::time::Duration::from_secs(1800),
    )
}

/// Start the bundled sidecar process (tools/ai-sidecar/.venv, onnx backend).
#[tauri::command]
fn ai_start_sidecar(port: Option<u16>, models_dir: Option<String>) -> Result<String, String> {
    start_sidecar_process(port.unwrap_or(DEFAULT_PORT), models_dir)
}

/// Stop the sidecar process previously started from the app.
#[tauri::command]
fn ai_stop_sidecar() -> String {
    stop_sidecar_process()
}

/// Preset shelf folder (Documents/Nexus-Mixer/Presets).
#[tauri::command]
fn shelf_dir() -> String {
    engine::shelf::presets_dir().display().to_string()
}

/// List the preset shelf entries.
#[tauri::command]
fn shelf_list() -> Vec<engine::shelf::ShelfEntry> {
    engine::shelf::list(&engine::shelf::presets_dir())
}

/// Save the current mix under a display name; returns the file stem.
#[tauri::command]
fn shelf_save(name: String, payload: String, overwrite: Option<bool>) -> Result<String, String> {
    engine::shelf::save(
        &engine::shelf::presets_dir(),
        &name,
        &payload,
        overwrite.unwrap_or(false),
    )
}

/// Raw full-preset JSON of one shelf entry (the UI validates before applying).
#[tauri::command]
fn shelf_load(stem: String) -> Result<String, String> {
    engine::shelf::load(&engine::shelf::presets_dir(), &stem)
}

/// Rename a shelf entry (display name + file).
#[tauri::command]
fn shelf_rename(from: String, to: String) -> Result<(), String> {
    engine::shelf::rename(&engine::shelf::presets_dir(), &from, &to)
}

/// Delete a shelf entry.
#[tauri::command]
fn shelf_delete(stem: String) -> Result<(), String> {
    engine::shelf::delete(&engine::shelf::presets_dir(), &stem)
}

#[cfg(test)]
mod pad_wire_tests {
    use super::decode_base64;

    #[test]
    fn base64_roundtrip_matches_known_vector() {
        // "Man" -> TWFu
        assert_eq!(decode_base64("TWFu").unwrap(), b"Man".to_vec());
        assert_eq!(decode_base64("TQ==").unwrap(), b"M".to_vec());
        assert_eq!(decode_base64("").unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn base64_rejects_garbage() {
        assert!(decode_base64("TWF*").is_err());
    }

    #[test]
    fn f32_bytes_survive_the_wire_format() {
        let samples = [-1.0_f32, 0.0, 0.5, 1.0];
        let bytes: Vec<u8> = samples
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut encoded = String::new();
        for chunk in bytes.chunks(3) {
            let b = [
                chunk[0],
                *chunk.get(1).unwrap_or(&0),
                *chunk.get(2).unwrap_or(&0),
            ];
            let value = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
            encoded.push(alphabet[(value >> 18) as usize & 63] as char);
            encoded.push(alphabet[(value >> 12) as usize & 63] as char);
            if chunk.len() > 1 {
                encoded.push(alphabet[(value >> 6) as usize & 63] as char);
            } else {
                encoded.push('=');
            }
            if chunk.len() > 2 {
                encoded.push(alphabet[value as usize & 63] as char);
            } else {
                encoded.push('=');
            }
        }
        let decoded = decode_base64(&encoded).unwrap();
        let roundtrip: Vec<f32> = decoded
            .chunks_exact(4)
            .map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect();
        assert_eq!(roundtrip, samples);
    }
}

/// Application entry point shared by `main.rs` and mobile targets.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Logging must never abort startup: if a second logger is already
    // installed (tests, hot reload) we simply keep the existing subscriber.
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
                tracing_subscriber::EnvFilter::new("nexus_mixer_lib=info,tauri=warn")
            }),
        )
        .with_target(false)
        .try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(EngineState::new()))
        .invoke_handler(tauri::generate_handler![
            list_audio_devices,
            get_engine_status,
            set_engine_config,
            set_mixer_state,
            get_mixer_state,
            start_engine,
            stop_engine,
            get_meter_levels,
            get_engine_info,
            get_recorder_status,
            get_driver_status,
            rename_virtual_cables,
            connect_ai_sidecar,
            disconnect_ai_sidecar,
            get_ai_status,
            ping_ai_sidecar,
            configure_ai_sidecar,
            get_ai_telemetry,
            ai_models_dir,
            ai_list_models,
            ai_download_model,
            ai_download_progress,
            ai_import_model,
            ai_convert_file,
            ai_start_sidecar,
            ai_stop_sidecar,
            pad_load,
            pad_unload,
            pad_play,
            pad_update,
            pad_stop,
            pad_stop_all,
            pad_levels,
            pad_loaded,
            pad_active,
            shelf_dir,
            shelf_list,
            shelf_save,
            shelf_load,
            shelf_rename,
            shelf_delete,
        ])
        .setup(|app| {
            let state = app.state::<Arc<EngineState>>();
            let status = state.status();
            tracing::info!(
                sample_rate = status.sample_rate,
                buffer_size = status.buffer_size,
                latency_ms = status.latency_ms,
                "Nexus-Mixer engine ready — Nexus × АутSquad"
            );

            // --- tray icon ---------------------------------------------------
            // The window is frameless, so the tray is the only way back after
            // "close to tray". Menu items mirror the settings drawer switches.
            let show_item =
                MenuItem::with_id(app, "tray-show", "Показать окно", true, None::<&str>)?;
            let hide_item =
                MenuItem::with_id(app, "tray-hide", "Скрыть в трей", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "tray-quit", "Выход", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &hide_item, &quit_item])?;

            let mut tray = TrayIconBuilder::with_id("nexus-tray")
                .tooltip("Nexus-Mixer — Nexus × АутSquad")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "tray-show" => show_main_window(app),
                    "tray-hide" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    "tray-quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            // Respect the "Работать в трее" switch. When it is off, the close
            // button terminates the app as usual.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Arc<EngineState>>();
                if state.config().run_in_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Nexus-Mixer: fatal error while running the Tauri application");
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
