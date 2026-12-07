//! Nexus Voice AI sidecar client — protocol v1.
//!
//! The local Python process described in `docs/AI_SIDECAR.md` speaks a simple
//! framed protocol over TCP: JSON control messages and binary PCM frames. This
//! module implements the *control plane* only:
//!
//! - TCP connect with timeouts and the `hello` → `ready` handshake;
//! - a cached [`AiStatus`] the UI can poll without blocking the audio thread;
//! - `ping` and `configure` commands used by the AI panel.
//!
//! Realtime audio (dry/wet rings, chunk scheduling, crossfade) is deliberately
//! not wired yet. The reported backend therefore reflects what the sidecar
//! actually says, so the UI never claims conversion that is not happening.

use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::process::Child;
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Protocol version implemented by this client.
pub const PROTOCOL_VERSION: u32 = 1;

pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 47_600;

const CONNECT_TIMEOUT: Duration = Duration::from_millis(1_500);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_millis(3_000);
const OPERATION_TIMEOUT: Duration = Duration::from_millis(2_000);
const MAX_FRAME_BYTES: usize = 1024 * 1024;

/// Frame kinds on the wire.
pub const KIND_JSON: u8 = 0x4A;
pub const KIND_AUDIO: u8 = 0x41;
pub const KIND_PING: u8 = 0x50;
pub const KIND_PONG: u8 = 0x51;

/// Connection state surfaced to the UI. Mirrors the TypeScript union.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiState {
    #[default]
    Offline,
    Loading,
    Ready,
    Error,
}

impl AiState {
    pub fn as_str(self) -> &'static str {
        match self {
            AiState::Offline => "offline",
            AiState::Loading => "loading",
            AiState::Ready => "ready",
            AiState::Error => "error",
        }
    }
}

/// Everything the AI panel needs to describe the sidecar without blocking.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiStatus {
    pub state: AiState,
    pub backend: String,
    pub model: Option<String>,
    pub sample_rate: u32,
    pub chunk_frames: u32,
    pub rtf: f32,
    pub endpoint: String,
    pub message: String,
    /// Measured `ping` round-trip, once the UI has probed the link.
    pub roundtrip_ms: Option<f32>,
}

impl Default for AiStatus {
    fn default() -> Self {
        Self {
            state: AiState::Offline,
            backend: "Nexus AI sidecar".into(),
            model: None,
            sample_rate: 48_000,
            chunk_frames: 7_680,
            rtf: 1.0,
            endpoint: format!("{DEFAULT_HOST}:{DEFAULT_PORT}"),
            message: "Sidecar не подключён — запустите python tools/ai-sidecar/sidecar.py".into(),
            roundtrip_ms: None,
        }
    }
}

struct Connection {
    stream: TcpStream,
}

/// Thread-safe control-plane client. The stream is only touched by explicit
/// UI commands, never from the audio callback.
pub struct AiClient {
    connection: Mutex<Option<Connection>>,
    status: RwLock<AiStatus>,
}

impl Default for AiClient {
    fn default() -> Self {
        Self::new()
    }
}

/// Handshake response from the sidecar.
struct Ready {
    backend: String,
    model: Option<String>,
    sample_rate: u32,
    chunk_frames: u32,
    rtf: f32,
}

impl AiClient {
    pub fn new() -> Self {
        Self {
            connection: Mutex::new(None),
            status: RwLock::new(AiStatus::default()),
        }
    }

    /// Cached snapshot for `EngineStatus`. Never performs I/O.
    pub fn status(&self) -> AiStatus {
        self.status.read().clone()
    }

    /// Send one binary audio frame. The realtime thread owns the read side, so
    /// a failure here simply marks the chunk as dropped.
    pub fn send_audio(&self, seq: u32, samples: &[f32]) -> Result<(), String> {
        let mut guard = self.connection.lock();
        let connection = guard
            .as_mut()
            .ok_or_else(|| "Sidecar не подключён".to_string())?;
        let mut payload = Vec::with_capacity(4 + samples.len() * 4);
        payload.extend_from_slice(&seq.to_le_bytes());
        for sample in samples {
            payload.extend_from_slice(&sample.to_le_bytes());
        }
        write_frame(&mut connection.stream, KIND_AUDIO, &payload)
    }

    /// Read the next event from the sidecar. Bounded by a short read timeout so
    /// the realtime loop can re-check its stop condition.
    pub fn recv_event(&self) -> Result<(u8, Vec<u8>), String> {
        let mut guard = self.connection.lock();
        let connection = guard
            .as_mut()
            .ok_or_else(|| "Sidecar не подключён".to_string())?;
        let _ = connection
            .stream
            .set_read_timeout(Some(Duration::from_millis(400)));
        read_frame(&mut connection.stream)
    }

    /// Ping/pong probe used by the realtime loop and the UI button.
    pub fn send_ping(&self) -> Result<(), String> {
        let mut guard = self.connection.lock();
        let connection = guard
            .as_mut()
            .ok_or_else(|| "Sidecar не подключён".to_string())?;
        write_frame(&mut connection.stream, KIND_PING, &[])
    }

    /// Open a connection, perform the handshake and return the fresh status.
    pub fn connect(
        &self,
        host: &str,
        port: u16,
        sample_rate: u32,
        chunk_frames: u32,
    ) -> Result<AiStatus, String> {
        self.clear_connection();

        let endpoint = format!("{host}:{port}");
        {
            let mut status = self.status.write();
            status.state = AiState::Loading;
            status.backend = "Nexus AI sidecar".into();
            status.model = None;
            status.rtf = 1.0;
            status.endpoint = endpoint.clone();
            status.message = format!("Подключение к {endpoint}…");
            status.roundtrip_ms = None;
            status.sample_rate = sample_rate.max(1);
            status.chunk_frames = chunk_frames;
        }

        match self.open(host, port, sample_rate, chunk_frames) {
            Ok((stream, ready)) => {
                *self.connection.lock() = Some(Connection { stream });
                let mut status = self.status.write();
                status.state = AiState::Ready;
                status.backend = ready.backend;
                status.model = ready.model;
                status.sample_rate = ready.sample_rate;
                status.chunk_frames = ready.chunk_frames;
                status.rtf = ready.rtf;
                status.roundtrip_ms = None;
                status.message = format!(
                    "Готов: {} · {} Гц · чанк {} кадров",
                    status.backend, status.sample_rate, status.chunk_frames
                );
                Ok(status.clone())
            }
            Err(error) => {
                let mut status = self.status.write();
                status.state = AiState::Error;
                status.backend = "Nexus AI sidecar".into();
                status.model = None;
                status.rtf = 1.0;
                status.message = error.clone();
                status.roundtrip_ms = None;
                Err(error)
            }
        }
    }

    /// Ask the sidecar to exit and drop the socket. Idempotent.
    pub fn disconnect(&self) -> AiStatus {
        if let Some(mut connection) = self.connection.lock().take() {
            let _ = write_json(&mut connection.stream, &json!({ "type": "shutdown" }));
            let _ = connection
                .stream
                .set_read_timeout(Some(Duration::from_millis(250)));
            let _ = read_frame(&mut connection.stream);
            let _ = connection.stream.shutdown(Shutdown::Both);
        }

        let mut status = self.status.write();
        status.state = AiState::Offline;
        status.backend = "Nexus AI sidecar".into();
        status.model = None;
        status.rtf = 1.0;
        status.roundtrip_ms = None;
        status.message = "Sidecar отключён".into();
        status.clone()
    }

    /// Round-trip probe. A failure tears the connection down and reports an
    /// error state, so the UI can offer "Подключить" again.
    pub fn ping(&self) -> Result<AiStatus, String> {
        if self.connection.lock().is_none() {
            return Err("Sidecar не подключён — сначала нажмите «Подключить»".into());
        }
        let started = Instant::now();
        let result = self.with_stream(|stream| {
            write_frame(stream, KIND_PING, &[])?;
            loop {
                let (kind, payload) = read_frame(stream)?;
                match kind {
                    KIND_PONG => return Ok(()),
                    KIND_JSON => {
                        let message: Value = serde_json::from_slice(&payload)
                            .map_err(|error| format!("Некорректный JSON от sidecar: {error}"))?;
                        match message.get("type").and_then(Value::as_str) {
                            Some("pong") => return Ok(()),
                            Some("error") => {
                                return Err(format!(
                                    "Sidecar: {}",
                                    message
                                        .get("message")
                                        .and_then(Value::as_str)
                                        .unwrap_or("неизвестная ошибка")
                                ))
                            }
                            _ => continue,
                        }
                    }
                    _ => continue,
                }
            }
        });

        match result {
            Ok(()) => {
                let roundtrip = started.elapsed().as_secs_f32() * 1000.0;
                let mut status = self.status.write();
                status.state = AiState::Ready;
                status.roundtrip_ms = Some(roundtrip);
                status.message = format!("Связь в порядке · {roundtrip:.1} мс");
                Ok(status.clone())
            }
            Err(error) => Err(self.fail(&error)),
        }
    }

    /// Forward model/parameter changes. The passthrough backend accepts them
    /// and reports `configured`; the real backend will store them for the next
    /// chunk.
    pub fn configure(&self, config: Value) -> Result<AiStatus, String> {
        if self.connection.lock().is_none() {
            return Err("Sidecar не подключён — сначала нажмите «Подключить»".into());
        }
        let message = match config {
            Value::Object(mut map) => {
                map.insert("type".into(), json!("configure"));
                Value::Object(map)
            }
            other => json!({ "type": "configure", "params": other }),
        };

        let result = self.with_stream(|stream| {
            write_json(stream, &message)?;
            loop {
                let (kind, payload) = read_frame(stream)?;
                if kind != KIND_JSON {
                    continue;
                }
                let response: Value = serde_json::from_slice(&payload)
                    .map_err(|error| format!("Некорректный JSON от sidecar: {error}"))?;
                match response.get("type").and_then(Value::as_str) {
                    Some("configured") => return Ok(()),
                    Some("error") => {
                        return Err(format!(
                            "Sidecar: {}",
                            response
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("неизвестная ошибка")
                        ))
                    }
                    _ => continue,
                }
            }
        });

        match result {
            Ok(()) => {
                let mut status = self.status.write();
                status.state = AiState::Ready;
                status.message = "Параметры конвертера применены".into();
                Ok(status.clone())
            }
            Err(error) => Err(self.fail(&error)),
        }
    }

    fn open(
        &self,
        host: &str,
        port: u16,
        sample_rate: u32,
        chunk_frames: u32,
    ) -> Result<(TcpStream, Ready), String> {
        let address = (host, port)
            .to_socket_addrs()
            .map_err(|error| format!("Не удалось разрешить {host}:{port}: {error}"))?
            .next()
            .ok_or_else(|| format!("Адрес {host}:{port} не найден"))?;

        let mut stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT)
            .map_err(|error| format!("Не удалось подключиться к {host}:{port}: {error}"))?;
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
        let _ = stream.set_write_timeout(Some(OPERATION_TIMEOUT));

        write_json(
            &mut stream,
            &json!({
                "type": "hello",
                "protocol": PROTOCOL_VERSION,
                "client": "nexus-mixer/0.1",
                "sample_rate": sample_rate.max(1),
                "chunk_frames": chunk_frames,
                "channels": 1,
            }),
        )?;

        let (kind, payload) = read_frame(&mut stream)?;
        if kind != KIND_JSON {
            return Err(format!("Sidecar ответил кадром 0x{kind:02X} вместо JSON"));
        }
        let message: Value = serde_json::from_slice(&payload)
            .map_err(|error| format!("Некорректный JSON handshake: {error}"))?;

        match message.get("type").and_then(Value::as_str) {
            Some("ready") => {
                let protocol = message.get("protocol").and_then(Value::as_u64).unwrap_or(0);
                if protocol != PROTOCOL_VERSION as u64 {
                    return Err(format!(
                        "Sidecar использует протокол {protocol}, ожидался {PROTOCOL_VERSION}"
                    ));
                }
                let _ = stream.set_read_timeout(Some(OPERATION_TIMEOUT));
                Ok((
                    stream,
                    Ready {
                        backend: message
                            .get("backend")
                            .and_then(Value::as_str)
                            .unwrap_or("unknown")
                            .to_string(),
                        model: message
                            .get("model")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        sample_rate: message
                            .get("sample_rate")
                            .and_then(Value::as_u64)
                            .unwrap_or(sample_rate as u64)
                            as u32,
                        chunk_frames: message
                            .get("chunk_frames")
                            .and_then(Value::as_u64)
                            .unwrap_or(chunk_frames as u64)
                            as u32,
                        rtf: message.get("rtf").and_then(Value::as_f64).unwrap_or(1.0) as f32,
                    },
                ))
            }
            Some("error") => Err(format!(
                "Sidecar: {}",
                message
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("неизвестная ошибка")
            )),
            other => Err(format!("Неожиданный ответ sidecar: {other:?}")),
        }
    }

    fn with_stream<T>(
        &self,
        action: impl FnOnce(&mut TcpStream) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.connection.lock();
        let connection = guard
            .as_mut()
            .ok_or_else(|| "Sidecar не подключён".to_string())?;
        action(&mut connection.stream)
    }

    fn clear_connection(&self) {
        if let Some(connection) = self.connection.lock().take() {
            let _ = connection.stream.shutdown(Shutdown::Both);
        }
    }

    fn fail(&self, error: &str) -> String {
        self.clear_connection();
        let mut status = self.status.write();
        status.state = AiState::Error;
        status.roundtrip_ms = None;
        status.message = error.to_string();
        error.to_string()
    }
}

// ---------------------------------------------------------------------------
// Control plane — long operations on their own connection
// ---------------------------------------------------------------------------

/// One entry of the voice-model library scan (mirrors the sidecar JSON).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiModelEntry {
    pub name: String,
    pub file: String,
    pub backend: String,
    pub size_mb: u64,
    pub sample_rate: Option<u64>,
    pub has_index: bool,
    pub installed: bool,
    pub note: Option<String>,
}

impl Default for AiModelEntry {
    fn default() -> Self {
        Self {
            name: String::new(),
            file: String::new(),
            backend: "onnx".into(),
            size_mb: 0,
            sample_rate: None,
            has_index: false,
            installed: true,
            note: None,
        }
    }
}

/// A JSON request/response exchange on a dedicated connection.
///
/// Long operations (model download, file conversion) must not interleave with
/// the realtime audio frames, so every control call opens its own socket and
/// closes it afterwards. The sidecar is an asyncio server — concurrent
/// sessions are cheap and fully independent.
struct AiControlClient {
    stream: TcpStream,
}

impl AiControlClient {
    fn connect(host: &str, port: u16, sample_rate: u32, chunk_frames: u32) -> Result<Self, String> {
        let address = (host, port)
            .to_socket_addrs()
            .map_err(|error| format!("Не удалось разрешить {host}:{port}: {error}"))?
            .next()
            .ok_or_else(|| format!("Адрес {host}:{port} не найден"))?;
        let mut stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT)
            .map_err(|error| format!("Не удалось подключиться к {host}:{port}: {error}"))?;
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
        let _ = stream.set_write_timeout(Some(OPERATION_TIMEOUT));
        write_json(
            &mut stream,
            &json!({
                "type": "hello",
                "protocol": PROTOCOL_VERSION,
                "client": "nexus-mixer-control/0.1",
                // Control requests never stream audio: the sidecar keeps the
                // live converter's negotiated rate (audit-4 #6).
                "role": "control",
                "sample_rate": sample_rate.max(1),
                "chunk_frames": chunk_frames,
                "channels": 1,
            }),
        )?;
        let (kind, payload) = read_frame(&mut stream)?;
        if kind != KIND_JSON {
            return Err(format!("Sidecar ответил кадром 0x{kind:02X} вместо JSON"));
        }
        let message: Value = serde_json::from_slice(&payload)
            .map_err(|error| format!("Некорректный JSON handshake: {error}"))?;
        match message.get("type").and_then(Value::as_str) {
            Some("ready") => Ok(Self { stream }),
            Some("error") => Err(format!(
                "Sidecar: {}",
                message
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("неизвестная ошибка")
            )),
            other => Err(format!("Неожиданный ответ sidecar: {other:?}")),
        }
    }

    /// Send a JSON request and collect JSON replies until a terminal one
    /// (`done` / `error` / any message with `type != progress`). Audio/ping
    /// frames on the control socket are skipped.
    fn request(&mut self, message: &Value, timeout: Duration) -> Result<Value, String> {
        let _ = self.stream.set_read_timeout(Some(timeout));
        write_json(&mut self.stream, message)?;
        loop {
            let (kind, payload) = read_frame(&mut self.stream)
                .map_err(|error| format!("Обмен с sidecar: {error}"))?;
            if kind != KIND_JSON {
                continue;
            }
            let reply: Value = serde_json::from_slice(&payload)
                .map_err(|error| format!("Некорректный JSON от sidecar: {error}"))?;
            if reply.get("type").and_then(Value::as_str) == Some("progress") {
                record_progress(&reply);
                continue;
            }
            return Ok(reply);
        }
    }

    fn shutdown(mut self) {
        let _ = write_json(&mut self.stream, &json!({ "type": "shutdown" }));
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

// ---------------------------------------------------------------------------
// Sidecar process + download progress (app-global, no engine-state changes)
// ---------------------------------------------------------------------------

/// Shared progress snapshot of the running model download.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiDownloadProgress {
    pub active: bool,
    pub stage: String,
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
}

static DOWNLOAD_PROGRESS: OnceLock<Mutex<AiDownloadProgress>> = OnceLock::new();
static SIDECAR_CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();
/// Last stderr bytes of the spawned sidecar, shown when it dies early.
static SIDECAR_STDERR: OnceLock<Mutex<Arc<Mutex<String>>>> = OnceLock::new();

fn sidecar_stderr_slot() -> &'static Mutex<Arc<Mutex<String>>> {
    SIDECAR_STDERR.get_or_init(|| Mutex::new(Arc::new(Mutex::new(String::new()))))
}

/// Tail of the captured sidecar stderr for diagnostics.
pub fn sidecar_stderr_tail() -> String {
    let buffer = sidecar_stderr_slot().lock().clone();
    let text = buffer.lock().clone();
    let tail: String = text
        .chars()
        .rev()
        .take(2000)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    tail.trim().to_string()
}

fn spawn_stderr_reader(mut stderr: std::process::ChildStderr) {
    std::thread::spawn(move || {
        use std::io::Read;
        let buffer = sidecar_stderr_slot().lock().clone();
        let mut chunk = [0u8; 1024];
        loop {
            match stderr.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut text = buffer.lock();
                    text.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    if text.len() > 16 * 1024 {
                        let cut = text.len() - 8 * 1024;
                        text.drain(..cut);
                    }
                }
            }
        }
    });
}

fn download_progress_slot() -> &'static Mutex<AiDownloadProgress> {
    DOWNLOAD_PROGRESS.get_or_init(|| Mutex::new(AiDownloadProgress::default()))
}

fn sidecar_child_slot() -> &'static Mutex<Option<Child>> {
    SIDECAR_CHILD.get_or_init(|| Mutex::new(None))
}

fn record_progress(reply: &Value) {
    let stage = reply
        .get("stage")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let done = reply.get("done").and_then(Value::as_u64).unwrap_or(0);
    let total = reply.get("total").and_then(Value::as_u64).unwrap_or(0);
    let mut slot = download_progress_slot().lock();
    slot.active = true;
    slot.stage = stage;
    slot.done = done;
    slot.total = total;
    slot.error = None;
}

/// Snapshot for the UI progress poll.
pub fn download_progress_snapshot() -> AiDownloadProgress {
    download_progress_slot().lock().clone()
}

/// True while a model download holds the shared slot: a second preset button
/// must fail fast instead of competing for the same file (audit-4 #9).
pub fn is_download_busy() -> bool {
    let progress = download_progress_slot().lock().clone();
    progress.active && progress.error.is_none()
}

/// Mark a new download as running immediately (audit-4 #9): a UI poll that
/// lands between the reset and the first sidecar progress message must see
/// "running", not "finished", and parallel preset buttons are blocked by the
/// same flag.
pub fn reset_download_progress() {
    *download_progress_slot().lock() = AiDownloadProgress {
        active: true,
        stage: "starting".to_string(),
        done: 0,
        total: 0,
        error: None,
    };
}

/// Zero the slot without marking a download (test cleanup).
#[cfg(test)]
fn clear_download_progress() {
    *download_progress_slot().lock() = AiDownloadProgress::default();
}

/// Finalize the snapshot after the download thread completes.
pub fn finish_download_progress(result: Result<Value, String>) {
    let mut slot = download_progress_slot().lock();
    slot.active = false;
    match result {
        Ok(value) => {
            if let Some(file) = value.get("file").and_then(Value::as_str) {
                slot.stage = file.to_string();
                slot.done = 1;
                slot.total = 1;
            }
            slot.error = None;
        }
        Err(error) => slot.error = Some(error),
    }
}

/// Default voice-model library folder shown in the UI and used by the sidecar.
pub fn voice_models_dir() -> std::path::PathBuf {
    if let Some(dir) = std::env::var_os("NEXUS_AI_MODELS_DIR") {
        return std::path::PathBuf::from(dir);
    }
    let home = std::env::var_os("USERPROFILE")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    home.join("Documents")
        .join("Nexus-Mixer")
        .join("VoiceModels")
}

/// Candidate layouts of the bundled sidecar below one root. Tauri maps
/// `bundle.resources` paths that leave the `src-tauri` directory into an
/// `_up_` subfolder next to the installed executable, so the NSIS install
/// needs `_up_\tools\ai-sidecar\sidecar.py` while the repo checkout and the
/// portable zip use the plain `tools\ai-sidecar\` layout.
fn sidecar_layouts(root: &std::path::Path) -> Vec<SidecarLayout> {
    [root.join("tools"), root.join("_up_").join("tools")]
        .into_iter()
        .map(|tools| {
            let base = tools.join("ai-sidecar");
            SidecarLayout {
                script: base.join("sidecar.py"),
                venv_python: Some(
                    base.join(".venv")
                        .join("Scripts")
                        .join("python.exe"),
                ),
            }
        })
        .collect()
}

struct SidecarLayout {
    script: std::path::PathBuf,
    venv_python: Option<std::path::PathBuf>,
}

/// Locate the bundled sidecar: prefer the repo venv, fall back to system python.
fn sidecar_invocation() -> Result<(std::path::PathBuf, Vec<String>), String> {
    let root_candidates = [
        std::env::current_dir().map_err(|error| format!("Текущий каталог не читается: {error}"))?,
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(std::path::PathBuf::from))
            .unwrap_or_default(),
    ];
    for root in &root_candidates {
        for layout in sidecar_layouts(root) {
            if !layout.script.exists() {
                continue;
            }
            let (program, prefix): (std::path::PathBuf, Vec<String>) = if layout
                .venv_python
                .as_ref()
                .is_some_and(|python| python.exists())
            {
                (layout.venv_python.unwrap(), vec![])
            } else {
                ("python".into(), vec![])
            };
            let mut args = prefix;
            args.push(layout.script.display().to_string());
            args.push("--backend".into());
            args.push("onnx".into());
            return Ok((program, args));
        }
    }
    Err(
        "Не найден tools/ai-sidecar/sidecar.py рядом с программой. В установленной версии он входит в поставку; в портативной сборке распакуйте архив целиком. Файл можно также положить вручную: <папка программы>/tools/ai-sidecar/sidecar.py".into(),
    )
}

/// Spawn the sidecar process with the onnx backend. Idempotent per port.
pub fn start_sidecar_process(port: u16, models_dir: Option<String>) -> Result<String, String> {
    {
        let slot = sidecar_child_slot().lock();
        if slot.is_some() {
            return Err("Sidecar уже запущен — сначала остановите его".into());
        }
    }
    let (program, mut args) = sidecar_invocation()?;
    args.push("--port".into());
    args.push(port.to_string());
    args.push("--models-dir".into());
    args.push(
        models_dir
            .clone()
            .unwrap_or_else(|| voice_models_dir().display().to_string()),
    );
    let mut child = std::process::Command::new(&program)
        .args(&args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|error| {
            let hint = if program.as_os_str() == "python" {
                "Python не найден в PATH. Установите Python 3.10+ с python.org или создайте venv:\n  tools\\ai-sidecar\\.venv\\Scripts\\python.exe -m pip install -r tools\\ai-sidecar\\requirements.txt".to_string()
            } else {
                String::new()
            };
            if hint.is_empty() {
                format!("Не удалось запустить {program:?}: {error}")
            } else {
                format!("Не удалось запустить {program:?}: {error}\n{hint}")
            }
        })?;
    if let Some(stderr) = child.stderr.take() {
        spawn_stderr_reader(stderr);
    }
    *sidecar_child_slot().lock() = Some(child);

    // The sidecar is "started" only when it actually answers the protocol
    // handshake: a missing dependency makes Python exit within a second, and
    // the old spawn-and-hope flow reported success and then a confusing
    // connection error. Poll until the port accepts a hello, or fail with the
    // captured stderr.
    let started = std::time::Instant::now();
    let mut last_error = String::from("sidecar не отвечает");
    while started.elapsed() < std::time::Duration::from_secs(10) {
        {
            let mut slot = sidecar_child_slot().lock();
            if let Some(child) = slot.as_mut() {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        slot.take();
                        let tail = sidecar_stderr_tail();
                        let reason = if tail.is_empty() {
                            String::new()
                        } else {
                            format!(" Причина:\n{tail}")
                        };
                        return Err(format!(
                            "Sidecar завершился сразу после запуска ({status}){reason}"
                        ));
                    }
                    Ok(None) => {}
                    Err(error) => last_error = format!("Не удалось опросить процесс sidecar: {error}"),
                }
            }
        }
        match AiControlClient::connect(DEFAULT_HOST, port, 48_000, 1_920) {
            Ok(client) => {
                client.shutdown();
                return Ok(format!(
                    "Sidecar запущен: {} — порт {port}",
                    program.display()
                ));
            }
            Err(error) => {
                last_error = error;
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
        }
    }
    if let Some(mut child) = sidecar_child_slot().lock().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let tail = sidecar_stderr_tail();
    let tail_note = if tail.is_empty() {
        String::new()
    } else {
        format!(" Вывод процесса:\n{tail}")
    };
    Err(format!(
        "Sidecar не открыл порт за 10 с ({last_error}){tail_note}"
    ))
}

/// Stop a sidecar previously started by [`start_sidecar_process`].
pub fn stop_sidecar_process() -> String {
    if let Some(mut child) = sidecar_child_slot().lock().take() {
        let _ = child.kill();
        let _ = child.wait();
        "Sidecar остановлен".into()
    } else {
        "Sidecar не был запущен из приложения".into()
    }
}
/// Run one control-plane request against the sidecar (opens its own socket).
pub fn control_request(
    host: &str,
    port: u16,
    message: Value,
    timeout: Duration,
) -> Result<Value, String> {
    let mut client = AiControlClient::connect(host, port, 48_000, 1_920)?;
    let result = client.request(&message, timeout);
    client.shutdown();
    result
}

// ---------------------------------------------------------------------------
// Framing
// ---------------------------------------------------------------------------

pub fn write_frame<W: Write>(writer: &mut W, kind: u8, payload: &[u8]) -> Result<(), String> {
    let length = payload.len() + 1;
    if length > MAX_FRAME_BYTES {
        return Err(format!("Кадр слишком большой: {length} байт"));
    }
    let mut header = [0u8; 5];
    header[..4].copy_from_slice(&(length as u32).to_le_bytes());
    header[4] = kind;
    writer
        .write_all(&header)
        .and_then(|()| writer.write_all(payload))
        .and_then(|()| writer.flush())
        .map_err(io_error)
}

fn write_json<W: Write>(writer: &mut W, message: &Value) -> Result<(), String> {
    let payload = serde_json::to_vec(message)
        .map_err(|error| format!("Не удалось сериализовать сообщение sidecar: {error}"))?;
    write_frame(writer, KIND_JSON, &payload)
}

pub fn read_frame<R: Read>(reader: &mut R) -> Result<(u8, Vec<u8>), String> {
    read_frame_result(reader).map_err(io_error)
}

fn read_frame_result<R: Read>(reader: &mut R) -> io::Result<(u8, Vec<u8>)> {
    let mut header = [0u8; 4];
    reader.read_exact(&mut header)?;
    let length = u32::from_le_bytes(header) as usize;
    if !(1..=MAX_FRAME_BYTES).contains(&length) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid frame length: {length}"),
        ));
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body)?;
    Ok((body[0], body[1..].to_vec()))
}

fn io_error(error: io::Error) -> String {
    format!("Ошибка обмена с sidecar: {error}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidecar_layouts_cover_repo_and_installed_bundle_paths() {
        let root = std::path::Path::new("C:\\app");
        let layouts = sidecar_layouts(root);
        assert_eq!(layouts.len(), 2);
        assert_eq!(layouts[0].script.as_path(), root.join("tools").join("ai-sidecar").join("sidecar.py").as_path());
        // The NSIS install maps `../tools/...` resources into `_up_` (audit-3 #5).
        assert_eq!(
            layouts[1].script.as_path(),
            root.join("_up_").join("tools").join("ai-sidecar").join("sidecar.py").as_path()
        );
        assert_eq!(
            layouts[1].venv_python.as_deref().unwrap(),
            root.join("_up_").join("tools").join("ai-sidecar").join(".venv").join("Scripts").join("python.exe")
        );
    }

    #[test]
    fn frames_roundtrip_between_writer_and_reader() {
        let mut buffer = Vec::new();
        write_frame(&mut buffer, KIND_PING, &[]).unwrap();
        let message = json!({ "type": "hello", "protocol": PROTOCOL_VERSION, "role": "control" });
        write_json(&mut buffer, &message).unwrap();

        let mut cursor = io::Cursor::new(buffer);
        let (kind, payload) = read_frame(&mut cursor).unwrap();
        assert_eq!(kind, KIND_PING);
        assert!(payload.is_empty());

        let (kind, payload) = read_frame(&mut cursor).unwrap();
        assert_eq!(kind, KIND_JSON);
        let decoded: Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(decoded, message);
    }

    #[test]
    fn oversized_frame_is_rejected() {
        let mut cursor = io::Cursor::new(((MAX_FRAME_BYTES + 1) as u32).to_le_bytes().to_vec());
        let error = read_frame_result(&mut cursor).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn zero_length_frame_is_rejected() {
        let mut cursor = io::Cursor::new(0u32.to_le_bytes().to_vec());
        let error = read_frame_result(&mut cursor).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn default_status_is_honest_and_offline() {
        let client = AiClient::new();
        let status = client.status();
        assert_eq!(status.state, AiState::Offline);
        assert_eq!(status.endpoint, "127.0.0.1:47600");
        assert_eq!(status.sample_rate, 48_000);
        assert!(status.model.is_none());
    }

    #[test]
    fn disconnect_is_idempotent_without_a_connection() {
        let client = AiClient::new();
        let first = client.disconnect();
        let second = client.disconnect();
        assert_eq!(first.state, AiState::Offline);
        assert_eq!(second.state, AiState::Offline);
    }

    #[test]
    fn control_client_requests_skip_progress_and_audio_frames() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let (kind, payload) = read_frame(&mut stream).unwrap();
            assert_eq!(kind, KIND_JSON);
            let hello: Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(hello["type"], "hello");
            write_json(
                &mut stream,
                &json!({
                    "type": "ready",
                    "protocol": PROTOCOL_VERSION,
                    "backend": "rvc-onnx",
                    "model": null,
                    "sample_rate": 48_000,
                    "chunk_frames": 1_920,
                    "rtf": 1.0,
                }),
            )
            .unwrap();

            let (kind, payload) = read_frame(&mut stream).unwrap();
            assert_eq!(kind, KIND_JSON);
            let request: Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(request["type"], "list_models");
            // Noise first: progress + a stray audio frame must be skipped.
            write_json(
                &mut stream,
                &json!({ "type": "progress", "stage": "base", "done": 0, "total": 1 }),
            )
            .unwrap();
            write_frame(&mut stream, KIND_AUDIO, &0u32.to_le_bytes()).unwrap();
            write_json(
                &mut stream,
                &json!({ "type": "models", "models": [], "presets": [], "dir": "x" }),
            )
            .unwrap();
        });

        let mut client = AiControlClient::connect("127.0.0.1", port, 48_000, 1_920).unwrap();
        let reply = client
            .request(&json!({ "type": "list_models" }), Duration::from_secs(2))
            .unwrap();
        assert_eq!(reply["type"], "models");
        client.shutdown();
        server.join().unwrap();

        let progress = download_progress_snapshot();
        assert_eq!(progress.stage, "base");
        assert_eq!(progress.total, 1);
        clear_download_progress();
    }

    #[test]
    fn download_is_running_from_reset_until_finish() {
        reset_download_progress();
        let progress = download_progress_snapshot();
        // The very first poll sees an active download, not a finished one.
        assert!(progress.active);
        assert_eq!(progress.done, 0);
        assert!(progress.error.is_none());
        // A later start is blocked while a download is still running.
        assert!(is_download_busy());
        finish_download_progress(Err("нет сети".into()));
        assert!(!download_progress_snapshot().active);
        assert!(!is_download_busy());
        assert_eq!(download_progress_snapshot().error.as_deref(), Some("нет сети"));
        clear_download_progress();
    }

    #[test]
    fn ping_without_connection_keeps_offline_state() {
        let client = AiClient::new();
        let error = client.ping().unwrap_err();
        assert!(error.contains("не подключён"), "{error}");
        assert_eq!(client.status().state, AiState::Offline);
    }

    #[test]
    fn links_to_a_mock_sidecar_end_to_end() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();

            let (kind, payload) = read_frame(&mut stream).unwrap();
            assert_eq!(kind, KIND_JSON);
            let hello: Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(hello["type"], "hello");
            assert_eq!(hello["protocol"], PROTOCOL_VERSION);
            assert_eq!(hello["sample_rate"], 48_000);
            assert_eq!(hello["chunk_frames"], 1_920);

            write_json(
                &mut stream,
                &json!({
                    "type": "ready",
                    "protocol": PROTOCOL_VERSION,
                    "backend": "passthrough",
                    "model": null,
                    "sample_rate": 48_000,
                    "chunk_frames": 1_920,
                    "rtf": 1.0,
                }),
            )
            .unwrap();

            let (kind, payload) = read_frame(&mut stream).unwrap();
            assert_eq!(kind, KIND_JSON);
            let configure: Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(configure["type"], "configure");
            assert_eq!(configure["pitch"], 2);
            write_json(&mut stream, &json!({ "type": "configured", "ok": true })).unwrap();

            let (kind, payload) = read_frame(&mut stream).unwrap();
            assert_eq!(kind, KIND_PING);
            assert!(payload.is_empty());
            write_frame(&mut stream, KIND_PONG, &[]).unwrap();

            let (kind, payload) = read_frame(&mut stream).unwrap();
            assert_eq!(kind, KIND_JSON);
            let shutdown: Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(shutdown["type"], "shutdown");
            write_json(&mut stream, &json!({ "type": "bye" })).unwrap();
        });

        let client = AiClient::new();
        let status = client.connect("127.0.0.1", port, 48_000, 1_920).unwrap();
        assert_eq!(status.state, AiState::Ready);
        assert_eq!(status.backend, "passthrough");
        assert_eq!(status.chunk_frames, 1_920);
        assert_eq!(status.rtf, 1.0);

        let status = client.configure(json!({ "pitch": 2 })).unwrap();
        assert_eq!(status.state, AiState::Ready);
        assert_eq!(status.message, "Параметры конвертера применены");

        let status = client.ping().unwrap();
        assert_eq!(status.state, AiState::Ready);
        assert!(status.roundtrip_ms.is_some());

        let status = client.disconnect();
        assert_eq!(status.state, AiState::Offline);
        server.join().unwrap();
    }

    /// End-to-end check against the stdlib-only reference server.
    ///
    /// Run explicitly:
    /// `cargo test engine::ai::tests::connects_to_reference_python_sidecar -- --ignored`
    #[test]
    #[ignore = "requires python and tools/ai-sidecar/sidecar.py"]
    fn connects_to_reference_python_sidecar() {
        use std::process::{Child, Command, Stdio};

        struct ChildGuard(Child);
        impl Drop for ChildGuard {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("workspace root");
        let script = root.join("tools/ai-sidecar/sidecar.py");
        let port = 47_613u16;

        let child = Command::new("python")
            .arg(&script)
            .arg("--port")
            .arg(port.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("python must be on PATH");
        let _guard = ChildGuard(child);

        let client = AiClient::new();
        let mut last_error = String::new();
        for _ in 0..60 {
            match client.connect("127.0.0.1", port, 48_000, 1_920) {
                Ok(status) => {
                    assert_eq!(status.state, AiState::Ready);
                    assert_eq!(status.backend, "passthrough");
                    assert_eq!(status.chunk_frames, 1_920);

                    let status = client.configure(json!({ "pitch": 3 })).unwrap();
                    assert_eq!(status.state, AiState::Ready);
                    let status = client.ping().expect("ping must reach the sidecar");
                    assert!(status.roundtrip_ms.is_some());
                    assert_eq!(client.disconnect().state, AiState::Offline);
                    return;
                }
                Err(error) => {
                    last_error = error;
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        }
        panic!("reference sidecar did not start: {last_error}");
    }
}
