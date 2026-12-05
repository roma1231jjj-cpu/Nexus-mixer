#!/usr/bin/env python3
"""Real RVC voice conversion for the Nexus AI sidecar.

Backed by the MIT-licensed pure-ONNX stack:

- `voiceclonnx` (https://github.com/TigreGotico/voiceclonnx) supplies the
  inference pipeline: ContentVec 768-layer-12 content encoder + RMVPE pitch
  estimator + the per-voice `net_g` synthesizer, all via onnxruntime — no
  torch at inference, so the machine's GPU stays free.
- Shared base models come from the pinned HF repo `voiceclonnx/rvc` (MIT),
  voice models from `ozada/onnx_rvc` (MIT) or the user's own folder.

The realtime contract is the sidecar protocol v1: `process()` is
length-preserving — one chunk in, one chunk out, same sample count. Latency
is honest: every chunk pays `chunk_ms + inference_ms`, and `stats()` reports
the measured numbers for the UI latency indicator.
"""

from __future__ import annotations

import json
import math
import os
import struct
import time
from pathlib import Path
from typing import Callable, Sequence

import numpy as np

# Re-exported by sidecar; kept in one place so tests can import it directly.
SUPPORTED_HF_LICENSE_NOTE = "MIT/CC-BY sources only"


# ---------------------------------------------------------------------------
# Small DSP helpers (numpy only)
# ---------------------------------------------------------------------------


def resample_poly_np(x: np.ndarray, from_rate: int, to_rate: int) -> np.ndarray:
    """Polyphase resampler via scipy; falls back to linear interpolation."""
    if from_rate == to_rate or x.size == 0:
        return x.astype(np.float32, copy=False)
    try:
        from scipy.signal import resample_poly

        return resample_poly(x.astype(np.float64), to_rate, from_rate).astype(np.float32)
    except Exception:
        duration = x.size / float(from_rate)
        target = max(1, int(round(duration * to_rate)))
        src_t = np.arange(x.size, dtype=np.float64) / from_rate
        dst_t = np.arange(target, dtype=np.float64) / to_rate
        return np.interp(dst_t, src_t, x).astype(np.float32)


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x))) if x.size else 0.0)


# ---------------------------------------------------------------------------
# Voice model library (local folder + HF downloads)
# ---------------------------------------------------------------------------

# Base models are shared by every voice; they download once, on demand.
BASE_REPO = "voiceclonnx/rvc"
BASE_REVISION = "cbfbabdabe6a1414292bade8f857fb6074abf130"
# FP32 runs 3-4x faster than the INT8 exports on CPU (dequant overhead
# dominates on AVX-era Xeons), so the full-precision exports are the default.
BASE_FILES = {
    "contentvec": "contentvec_768l12.onnx",
    "rmvpe": "rmvpe.onnx",
}

# Curated free-licence voices (repo pinned, MIT). `hf` is `owner/repo::file`.
VOICE_PRESETS = [
    {
        "id": "anime-girl",
        "name": "Аниме-тянка",
        "hf": "ozada/onnx_rvc::woman_1.onnx",
        "pitch": 2,
        "formant": 2,
        "note": "MIT · ozada/onnx_rvc",
    },
    {
        "id": "anime-boy",
        "name": "Аниме-парень",
        "hf": "ozada/onnx_rvc::woman_3.onnx",
        "pitch": -6,
        "formant": -6,
        "note": "MIT · ozada/onnx_rvc · маскулинная подача питчем",
    },
    {
        "id": "radio-host",
        "name": "Ведущая радио",
        "hf": "ozada/onnx_rvc::woman_2.onnx",
        "pitch": 0,
        "formant": 0,
        "note": "MIT · ozada/onnx_rvc",
    },
]


class ModelLibrary:
    """Scans the user's voice-model folder and downloads HF presets into it."""

    def __init__(self, directory: Path) -> None:
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)

    def list(self) -> list[dict]:
        entries: list[dict] = []
        for path in sorted(self.directory.glob("*.onnx")):
            entry = {
                "name": path.stem,
                "file": path.name,
                "backend": "onnx",
                "sizeMb": round(path.stat().st_size / (1024 * 1024)),
                "sampleRate": _onnx_sample_rate(path),
                "hasIndex": any(self.directory.glob(f"{path.stem}*.index")),
                "installed": True,
            }
            entries.append(entry)
        # .pth files are recognised but not runnable without torch — the UI
        # shows them as "needs conversion" instead of failing silently later.
        for path in sorted(self.directory.glob("*.pth")):
            entries.append(
                {
                    "name": path.stem,
                    "file": path.name,
                    "backend": "pth",
                    "sizeMb": round(path.stat().st_size / (1024 * 1024)),
                    "sampleRate": None,
                    "hasIndex": any(self.directory.glob(f"{path.stem}*.index")),
                    "installed": False,
                    "note": "конвертируйте в .onnx (RVC WebUI → экспорт ONNX); "
                    "инференс .pth требует torch",
                }
            )
        return entries

    def resolve(self, ref: str, progress: Callable[[str, int, int], None] | None = None) -> Path:
        """Resolve a model reference to a local .onnx path, downloading if needed."""
        direct = Path(ref)
        if direct.suffix == ".onnx" and direct.exists():
            return direct
        if direct.suffix == ".onnx":
            # Relative to the library folder.
            candidate = self.directory / direct.name
            if candidate.exists():
                return candidate
        owner_repo, _, filename = str(ref).partition("::")
        repo_id, _, revision = owner_repo.partition("@")
        if "/" not in repo_id:
            raise FileNotFoundError(f"модель не найдена: {ref}")
        return self._hf_download(repo_id, revision or None, filename or None, progress)

    def _hf_download(
        self,
        repo_id: str,
        revision: str | None,
        filename: str | None,
        progress: Callable[[str, int, int], None] | None,
    ) -> Path:
        try:
            from huggingface_hub import hf_hub_download, list_repo_files
        except Exception as error:  # pragma: no cover - optional dependency
            raise RuntimeError(f"huggingface_hub не установлен: {error}") from error

        if filename is None:
            names = [
                name
                for name in list_repo_files(repo_id, revision=revision)
                if name.lower().endswith(".onnx")
                and Path(name).name not in BASE_FILES.values()
                and not name.lower().startswith(("vec-", "contentvec", "rmvpe"))
            ]
            if not names:
                raise FileNotFoundError(f"в {repo_id} нет голосовых .onnx моделей")
            filename = names[0]

        report = progress or (lambda *_: None)
        report(f"{repo_id}/{filename}", 0, 1)
        path = hf_hub_download(repo_id=repo_id, filename=filename, revision=revision)
        report(f"{repo_id}/{filename}", 1, 1)
        # Keep a library-visible copy so `list()` and offline runs find it.
        target = self.directory / Path(filename).name
        if Path(path).resolve() != target.resolve():
            if target.exists():
                target.unlink()
            try:
                target.hardlink_to(Path(path).resolve())
            except OSError:
                target.write_bytes(Path(path).read_bytes())
        return target

    def download_base(self, progress: Callable[[str, int, int], None] | None = None) -> None:
        """Prefetch the shared ContentVec + RMVPE models (one-time, ~185 MB)."""
        report = progress or (lambda *_: None)
        try:
            from huggingface_hub import hf_hub_download
        except Exception as error:  # pragma: no cover
            raise RuntimeError(f"huggingface_hub не установлен: {error}") from error
        for label, filename in BASE_FILES.items():
            report(f"base/{label}", 0, 1)
            hf_hub_download(repo_id=BASE_REPO, filename=filename, revision=BASE_REVISION)
            report(f"base/{label}", 1, 1)


def _onnx_sample_rate(path: Path) -> int | None:
    try:
        import onnxruntime as ort

        meta = ort.InferenceSession(
            str(path), sess_options=_cpu_options(), providers=["CPUExecutionProvider"]
        ).get_modelmeta()
        raw = (meta.custom_metadata_map or {}).get("sample_rate", "")
        return int(raw) if raw.isdigit() else None
    except Exception:
        return None


def _cpu_options():
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.inter_op_num_threads = max(1, (os.cpu_count() or 2) // 2)
    options.intra_op_num_threads = max(1, os.cpu_count() or 2)
    return options


# ---------------------------------------------------------------------------
# Streaming converter
# ---------------------------------------------------------------------------


class RvcStreamConverter:
    """Length-preserving realtime RVC converter for the sidecar protocol.

    Every request appends its chunk to a rolling window with left context,
    converts the whole window and returns the tail that corresponds to the
    fresh audio. Latency = chunk + context + inference, reported honestly via
    `stats()`.
    """

    backend = "rvc-onnx"
    model: str | None = None

    def __init__(
        self,
        library: ModelLibrary,
        sample_rate: int = 48_000,
        context_s: float = 0.16,
        quantized: bool = False,
        allow_gpu: bool | None = None,
    ) -> None:
        self.library = library
        self.engine_rate = int(sample_rate)
        self.context_s = float(context_s)
        self.quantized = bool(quantized)
        self.allow_gpu = (
            os.environ.get("NEXUS_AI_GPU", "").lower() in {"1", "true", "yes"}
            if allow_gpu is None
            else allow_gpu
        )
        self.model_ref: str | None = None
        self.model_rate = 40_000
        self.speaker_id = 0
        self.f0_up_key = 0
        self.index_rate = 0.0
        self.index_centroids: np.ndarray | None = None

        self._adapter = None
        self._tail: np.ndarray | None = None
        self._lock_note = "converter idle"
        self._inference_ms = 0.0
        self._chunks_done = 0
        self._last_error: str | None = None

    # -- availability -----------------------------------------------------

    @staticmethod
    def available() -> tuple[bool, str]:
        try:
            import onnxruntime  # noqa: F401
            import soundfile  # noqa: F401
            from voiceclonnx.engines.rvc import RVCAdapter  # noqa: F401
        except Exception as error:
            return False, str(error)
        return True, ""

    # -- lifecycle --------------------------------------------------------

    def ensure_runtime(self) -> None:
        ok, reason = self.available()
        if not ok:
            raise RuntimeError(
                "RVC-бэкенд недоступен: установите зависимости "
                f"tools/ai-sidecar/.venv (pip install voiceclonnx onnxruntime soundfile) — {reason}"
            )
        if self._adapter is None:
            from voiceclonnx.engines.rvc import RVCAdapter

            self._adapter = RVCAdapter(quantized=self.quantized)

    def load_model(self, model_ref: str, progress: Callable[[str, int, int], None] | None = None) -> dict:
        self.ensure_runtime()
        path = self.library.resolve(model_ref, progress)
        assert self._adapter is not None
        self.library.download_base(progress)
        self._adapter._ensure_base_models()
        self._adapter._ensure_net_g(str(path))
        self._adapter._quantized = self.quantized
        self.model_ref = str(path)
        self.model = Path(path).stem
        self.model_rate = int(getattr(self._adapter, "_sample_rate", 40_000) or 40_000)
        self._tail = None
        self.index_centroids = self._load_index(Path(path))
        return {
            "model": self.model,
            "modelRate": self.model_rate,
            "index": self.index_centroids is not None,
        }

    def _load_index(self, model_path: Path) -> np.ndarray | None:
        candidates = sorted(model_path.parent.glob(f"{model_path.stem}*.index"))
        if not candidates:
            return None
        try:
            import faiss  # type: ignore

            index = faiss.read_index(str(candidates[0]))
            centroids = index.reconstruct_n(0, index.ntotal) if index.ntotal else None
            if centroids is not None:
                return centroids.astype(np.float32)
        except Exception:
            pass
        # .npy fallback (plain centroid matrix exported by third-party tools).
        npy = model_path.parent / f"{model_path.stem}.npy"
        if npy.exists():
            try:
                data = np.load(npy)
                return data.astype(np.float32) if data.ndim == 2 else None
            except Exception:
                return None
        return None

    def configure(self, params: dict) -> dict:
        changed_model = False
        if isinstance(params.get("model"), str) and params["model"] and params["model"] != self.model_ref:
            info = self.load_model(params["model"])
            changed_model = True
            info["changedModel"] = changed_model
        pitch = params.get("pitch")
        if isinstance(pitch, (int, float)):
            self.f0_up_key = int(round(float(pitch)))
        index_rate = params.get("index_rate")
        if isinstance(index_rate, (int, float)):
            self.index_rate = float(np.clip(index_rate, 0.0, 1.0))
        speaker = params.get("speaker_id")
        if isinstance(speaker, (int, float)):
            self.speaker_id = int(speaker)
        rate = params.get("sample_rate")
        if isinstance(rate, (int, float)) and int(rate) > 0 and int(rate) != self.engine_rate:
            self.engine_rate = int(rate)
            self._tail = None
        return self.status()

    def status(self) -> dict:
        return {
            "backend": self.backend,
            "model": self.model,
            "modelRate": self.model_rate,
            "engineRate": self.engine_rate,
            "pitch": self.f0_up_key,
            "indexRate": self.index_rate,
            "inferenceMs": round(self._inference_ms, 1),
            "rtf": self.rtf(),
            "chunks": self._chunks_done,
            "lastError": self._last_error,
        }

    def stats(self) -> dict:
        return {"inferenceMs": round(self._inference_ms, 1), "rtf": round(self.rtf(), 3)}

    def rtf(self) -> float:
        # Nominal realtime chunk: 160 ms. <1 means faster than realtime.
        if self._inference_ms <= 0:
            return 1.0
        return 160.0 / self._inference_ms

    # -- realtime core ----------------------------------------------------

    def process(self, samples: Sequence[float]) -> np.ndarray:
        chunk = np.asarray(samples, dtype=np.float32)
        out_len = chunk.size
        if self._adapter is None or self.model_ref is None:
            # Not configured yet: dry passthrough keeps the stream alive.
            return chunk

        started = time.perf_counter()
        try:
            out = self._convert(chunk)
            self._last_error = None
        except Exception as error:  # noqa: BLE001 - a bad chunk must not kill the stream
            self._last_error = repr(error)
            self._tail = None
            return np.zeros_like(chunk)
        finally:
            elapsed = (time.perf_counter() - started) * 1000.0
            self._inference_ms = (
                elapsed if self._inference_ms == 0 else self._inference_ms * 0.7 + elapsed * 0.3
            )
            self._chunks_done += 1
        if out.size != out_len:
            out = _fit_length(out, out_len)
        return np.clip(out, -1.0, 1.0).astype(np.float32)

    def _convert(self, chunk: np.ndarray) -> np.ndarray:
        assert self._adapter is not None
        context_frames = int(round(self.context_s * 16_000))
        fresh16 = resample_poly_np(chunk, self.engine_rate, 16_000)

        if self._tail is None or self._tail.size == 0:
            window = np.zeros(context_frames, dtype=np.float32)
        else:
            window = self._tail[-context_frames:].copy() if self._tail.size >= context_frames else np.pad(
                self._tail, (context_frames - self._tail.size, 0)
            )
        window = np.concatenate([window, fresh16])

        features = self._features(window)
        f0 = self._f0(window, features.shape[0])
        f0_coarse = type(self._adapter)._f0_to_coarse(f0)
        if self.index_centroids is not None and self.index_rate > 0:
            features = self._retrieve(features, self.index_centroids, self.index_rate)

        wav_model = self._synthesize(features, f0, f0_coarse)
        out_engine = resample_poly_np(np.asarray(wav_model, dtype=np.float32), self.model_rate, self.engine_rate)

        # The head of the window was context (already delivered in previous
        # chunks); the fresh audio maps to the tail of the output.
        fresh_engine_frames = max(1, int(round(chunk.size)))
        expected = int(round(fresh16.size * self.engine_rate / 16_000))
        fresh_engine_frames = max(1, min(expected, out_engine.size)) or fresh_engine_frames
        piece = out_engine[-fresh_engine_frames:]

        # Level match: keep the wet loudness comparable to the dry input.
        in_rms = rms(chunk)
        out_rms = rms(piece)
        if in_rms > 1e-5 and out_rms > 1e-5:
            gain = float(np.clip(in_rms / out_rms, 0.4, 2.5))
            piece = piece * gain

        self._tail = window[-(context_frames + fresh16.size):] if (context_frames + fresh16.size) > 0 else window
        return _fit_length(piece, chunk.size)

    # -- adapter wrappers -------------------------------------------------

    def _features(self, window16: np.ndarray) -> np.ndarray:
        assert self._adapter is not None
        return self._adapter._extract_features(window16)

    def _f0(self, window16: np.ndarray, n_frames: int) -> np.ndarray:
        assert self._adapter is not None
        f0 = self._adapter._extract_f0(window16, n_feature_frames=n_frames)
        return np.asarray(f0, dtype=np.float32)

    def _synthesize(self, features: np.ndarray, f0: np.ndarray, f0_coarse: np.ndarray) -> np.ndarray:
        assert self._adapter is not None
        return np.asarray(self._adapter._synthesize(features, f0, f0_coarse), dtype=np.float32)

    @staticmethod
    def _retrieve(features: np.ndarray, centroids: np.ndarray, rate: float) -> np.ndarray:
        top_k = 4
        norms_f = np.linalg.norm(features, axis=1, keepdims=True) + 1e-9
        norms_c = np.linalg.norm(centroids, axis=1, keepdims=True) + 1e-9
        sims = (features / norms_f) @ (centroids / norms_c).T  # (T, N)
        k = min(top_k, centroids.shape[0])
        picks = np.argpartition(-sims, k - 1, axis=1)[:, :k]
        weight = 1.0 - rate
        gathered = centroids[picks]  # (T, k, dim)
        blended = gathered.mean(axis=1)
        return (features * weight + blended * rate).astype(np.float32)


def _fit_length(x: np.ndarray, length: int) -> np.ndarray:
    if x.size == length:
        return x
    if x.size > length:
        return x[-length:]
    return np.pad(x, (length - x.size, 0))


# ---------------------------------------------------------------------------
# Offline file conversion
# ---------------------------------------------------------------------------


def convert_file(
    converter: RvcStreamConverter,
    input_path: str,
    output_path: str,
    progress: Callable[[str, int, int], None] | None = None,
) -> dict:
    """Convert a complete audio file. Returns a summary dict for the JSON reply."""
    import soundfile as sf

    converter.ensure_runtime()
    data, source_rate = sf.read(input_path, dtype="float32", always_2d=True)
    mono = data.mean(axis=1).astype(np.float32)

    window_s = 1.0
    overlap_s = 0.25
    window = int(window_s * source_rate)
    hop = window - int(overlap_s * source_rate)
    if mono.size <= window:
        windows = [mono]
        hops = [0]
    else:
        windows = []
        hops = []
        start = 0
        while start < mono.size:
            windows.append(mono[start : start + window])
            hops.append(start)
            if start + window >= mono.size:
                break
            start += hop

    output = np.zeros(mono.size + int(window_s * converter.model_rate * 2), dtype=np.float32)
    written = 0
    report = progress or (lambda *_: None)
    for index, (piece, start) in enumerate(zip(windows, hops)):
        report("convert", index, len(windows))
        if piece.size < int(0.2 * source_rate):
            continue
        piece16 = resample_poly_np(piece, source_rate, 16_000)
        features = converter._features(piece16)
        f0 = converter._f0(piece16, features.shape[0])
        f0_coarse = type(converter._adapter)._f0_to_coarse(f0)
        if converter.index_centroids is not None and converter.index_rate > 0:
            features = RvcStreamConverter._retrieve(features, converter.index_centroids, converter.index_rate)
        wav_model = converter._synthesize(features, f0, f0_coarse)
        out_start = int(start / source_rate * converter.model_rate)
        out_len = int(round(piece16.size * converter.model_rate / 16_000))
        segment = np.asarray(wav_model, dtype=np.float32)
        segment = _fit_length(segment, out_len)
        end = min(out_start + out_len, output.size)
        if end > out_start:
            output[out_start:end] = segment[: end - out_start]
            written = max(written, end)

    result = output[:written]
    in_rms = rms(mono)
    out_rms = rms(result)
    if in_rms > 1e-5 and out_rms > 1e-5:
        result = result * float(np.clip(in_rms / out_rms, 0.4, 2.5))
    result = np.clip(result, -1.0, 1.0)

    sf.write(output_path, result, converter.model_rate, subtype="PCM_16")
    return {
        "output": str(Path(output_path).resolve()),
        "sampleRate": converter.model_rate,
        "frames": int(result.size),
        "seconds": round(result.size / converter.model_rate, 2),
    }


# ---------------------------------------------------------------------------
# Doctor
# ---------------------------------------------------------------------------


def doctor(library: ModelLibrary | None) -> dict:
    info: dict = {"python": os.sys.version.split()[0]}
    for module in ("numpy", "onnxruntime", "soundfile", "huggingface_hub", "voiceclonnx", "scipy"):
        try:
            mod = __import__(module)
            info[module] = getattr(mod, "__version__", "ok")
        except Exception as error:
            info[module] = f"нет ({error.__class__.__name__})"
    ok, reason = RvcStreamConverter.available()
    info["rvcReady"] = ok
    if not ok:
        info["rvcReason"] = reason
    try:
        import onnxruntime as ort

        info["providers"] = list(ort.get_available_providers())
    except Exception:
        info["providers"] = []
    if library is not None:
        info["modelsDir"] = str(library.directory)
        try:
            info["models"] = len(library.list())
        except Exception:
            info["models"] = 0
    return info


def dump(value: dict) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def pack_audio(seq: int, samples: np.ndarray) -> bytes:
    body = struct.pack("<I", seq)
    if samples.size:
        body += samples.astype("<f4").tobytes()
    return body


def audio_seq(payload: bytes) -> tuple[int, np.ndarray]:
    (seq,) = struct.unpack_from("<I", payload, 0)
    count = (len(payload) - 4) // 4
    samples = np.frombuffer(payload, dtype="<f4", count=count, offset=4)
    return seq, samples


def sane(value: float) -> float:
    return value if math.isfinite(value) else 0.0
