#!/usr/bin/env python3
"""Nexus Voice AI sidecar — protocol v1 reference implementation.

This server speaks the framed JSON + PCM protocol described in
``docs/AI_SIDECAR.md``. It intentionally ships with a *passthrough* backend:
the framing, handshake, chunking, ping/pong and error paths are real, while the
RVC/ONNX inference hook is left for the next milestone.

Run:

    python tools/ai-sidecar/sidecar.py --backend passthrough

Only the Python standard library is required.
"""

from __future__ import annotations

import argparse
import asyncio
import concurrent.futures
import json
import math
import os
import struct
import sys
from pathlib import Path
from typing import Callable, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent))

import rvc_stream

PROTOCOL_VERSION = 1
MAX_FRAME_BYTES = 1024 * 1024

KIND_JSON = 0x4A
KIND_AUDIO = 0x41
KIND_PING = 0x50
KIND_PONG = 0x51

SUPPORTED_RATES = {44_100, 48_000, 88_200, 96_000, 192_000}
CHUNK_MIN = 160
CHUNK_MAX = 15_360


class ProtocolError(Exception):
    """A recoverable protocol violation."""


# ---------------------------------------------------------------------------
# Converters
# ---------------------------------------------------------------------------


class Converter:
    """Audio transformation hook.

    ``process`` receives mono float samples and must return the same number of
    samples. Keeping the contract length-preserving makes the transport simple:
    one request frame in, one response frame out.
    """

    backend = "base"
    model: str | None = None
    rtf = 1.0

    def process(self, samples: Sequence[float]) -> Sequence[float]:
        raise NotImplementedError


class PassthroughConverter(Converter):
    """Returns the dry signal unchanged. Useful for transport tests."""

    backend = "passthrough"

    def process(self, samples: Sequence[float]) -> Sequence[float]:
        return samples


class OnnxConverter(Converter):
    """Real RVC inference over ONNX (voiceclonnx pipeline, CPU by default).

    Chunks arrive mono f32 at the engine rate; the converter resamples to the
    16 kHz feature domain, runs ContentVec + RMVPE + net_g and returns a
    length-preserving wet chunk. Until a model is configured the converter
    passes the dry signal through, so a connected-but-not-loaded sidecar is
    still audible (honest passthrough, no fake conversion).
    """

    backend = "rvc-onnx"

    def __init__(self, model: str | None, sample_rate: int = 48_000, models_dir: str | None = None) -> None:
        directory = Path(models_dir or os.environ.get("NEXUS_AI_MODELS_DIR", ""))
        if not str(directory):
            directory = Path.home() / "Documents" / "Nexus-Mixer" / "VoiceModels"
        self.library = rvc_stream.ModelLibrary(directory)
        self.engine = rvc_stream.RvcStreamConverter(self.library, sample_rate=sample_rate)
        self.rtf = 1.0
        if model:
            self.configure({"model": model})

    def configure(self, params: dict) -> dict:
        status = self.engine.configure(params)
        self.model = status.get("model")
        self.rtf = max(0.01, float(status.get("rtf") or 1.0))
        return status

    def process(self, samples: Sequence[float]) -> Sequence[float]:
        return self.engine.process(samples).tolist()

    def status_payload(self) -> dict:
        return self.engine.status()


def make_converter(backend: str, model: str | None, models_dir: str | None = None, sample_rate: int = 48_000) -> Converter:
    if backend == "passthrough":
        return PassthroughConverter()
    if backend == "onnx":
        return OnnxConverter(model, sample_rate=sample_rate, models_dir=models_dir)
    raise ValueError(f"unknown backend: {backend}")


# ---------------------------------------------------------------------------
# Framing
# ---------------------------------------------------------------------------


async def read_frame(reader: asyncio.StreamReader) -> tuple[int, bytes]:
    """Read one ``[u32 len][u8 kind][payload]`` frame."""
    header = await reader.readexactly(4)
    (length,) = struct.unpack("<I", header)
    if length < 1 or length > MAX_FRAME_BYTES:
        raise ProtocolError(f"invalid frame length: {length}")
    body = await reader.readexactly(length)
    return body[0], body[1:]


async def write_frame(
    writer: asyncio.StreamWriter, kind: int, payload: bytes
) -> None:
    writer.write(struct.pack("<I", len(payload) + 1) + bytes([kind]) + payload)
    await writer.drain()


async def write_json(writer: asyncio.StreamWriter, message: dict) -> None:
    await write_frame(
        writer, KIND_JSON, json.dumps(message, separators=(",", ":")).encode("utf-8")
    )


# ---------------------------------------------------------------------------
# Connection
# ---------------------------------------------------------------------------


class Session:
    def __init__(self, converter: Converter, verbose: bool) -> None:
        self.converter = converter
        self.verbose = verbose
        # One dedicated worker for inference: heavy RVC processing must not
        # block the asyncio event loop (other control connections would stall),
        # while a single thread keeps audio frames strictly in order.
        self._audio_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="nexus-audio")
        # Control operations (configure/load_model/convert_file) serialize on
        # this lock: model exchange interleaved with a concurrent control
        # request used to produce torn state (audit-4 #10). The audio worker
        # keeps streaming — long control jobs never block it.
        self._control_lock = asyncio.Lock()

    def log(self, message: str) -> None:
        if self.verbose:
            print(f"[nexus-ai] {message}", flush=True)

    def library(self) -> rvc_stream.ModelLibrary | None:
        return getattr(self.converter, "library", None)

    async def run(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        peer = writer.get_extra_info("peername")
        self.log(f"client connected: {peer}")
        try:
            await self.handshake(reader, writer)
            await self.stream(reader, writer)
        except (asyncio.IncompleteReadError, ConnectionResetError):
            self.log("client disconnected")
        except ProtocolError as error:
            self.log(f"protocol error: {error}")
            try:
                await write_json(
                    writer, {"type": "error", "code": "bad_frame", "message": str(error)}
                )
            except (ConnectionError, asyncio.IncompleteReadError):
                pass
        except Exception as error:  # noqa: BLE001 - never crash the server loop
            self.log(f"session error: {error!r}")
            try:
                await write_json(
                    writer, {"type": "error", "code": "internal", "message": str(error)}
                )
            except (ConnectionError, asyncio.IncompleteReadError):
                pass
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except (ConnectionError, asyncio.IncompleteReadError):
                pass

    async def handshake(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        kind, payload = await asyncio.wait_for(read_frame(reader), timeout=3.0)
        if kind != KIND_JSON:
            raise ProtocolError("expected JSON hello")
        hello = json.loads(payload)
        if hello.get("type") != "hello":
            raise ProtocolError("expected hello message")

        protocol = hello.get("protocol")
        if protocol != PROTOCOL_VERSION:
            await write_json(
                writer,
                {
                    "type": "error",
                    "code": "unsupported_protocol",
                    "message": f"protocol {protocol} is not supported",
                },
            )
            raise ProtocolError(f"unsupported protocol: {protocol}")

        sample_rate = int(hello.get("sample_rate", 48_000))
        chunk_frames = int(hello.get("chunk_frames", 1_920))
        channels = int(hello.get("channels", 1))

        if sample_rate not in SUPPORTED_RATES:
            await write_json(
                writer,
                {
                    "type": "error",
                    "code": "unsupported_rate",
                    "message": f"sample rate {sample_rate} is not supported",
                },
            )
            raise ProtocolError(f"unsupported sample rate: {sample_rate}")
        if not CHUNK_MIN <= chunk_frames <= CHUNK_MAX:
            await write_json(
                writer,
                {
                    "type": "error",
                    "code": "bad_chunk",
                    "message": f"chunk_frames must be {CHUNK_MIN}..{CHUNK_MAX}",
                },
            )
            raise ProtocolError(f"bad chunk size: {chunk_frames}")
        if channels != 1:
            await write_json(
                writer,
                {
                    "type": "error",
                    "code": "unsupported_channels",
                    "message": "sidecar expects mono f32 audio",
                },
            )
            raise ProtocolError(f"unsupported channels: {channels}")

        # A control-plane client (model list/load, offline conversion) does
        # not stream audio: its hello must NOT retune the shared converter,
        # otherwise the live 44.1 kHz audio path would be resampled as 48 kHz
        # the moment a control request opens its own socket (audit-4 #6).
        role = hello.get("role")
        if role == "control":
            sample_rate = int(getattr(self.converter, "engine_rate", sample_rate))
        # The audio converter must learn the negotiated engine rate, otherwise
        # it keeps resampling as if everything arrived at its startup default
        # (audit-3 #8).
        elif hasattr(self.converter, "configure"):
            try:
                await asyncio.to_thread(self.converter.configure, {"sample_rate": sample_rate})
            except Exception as error:  # noqa: BLE001 - report, keep serving dry
                self.log(f"sample-rate configure failed: {error!r}")

        await write_json(
            writer,
            {
                "type": "ready",
                "protocol": PROTOCOL_VERSION,
                "backend": self.converter.backend,
                "model": self.converter.model,
                "sample_rate": sample_rate,
                "chunk_frames": chunk_frames,
                "rtf": self.converter.rtf,
            },
        )
        self.log(
            f"ready: backend={self.converter.backend} rate={sample_rate} chunk={chunk_frames}"
            + (f" model={self.converter.model}" if getattr(self.converter, "model", None) else "")
        )

    async def stream(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        while True:
            kind, payload = await read_frame(reader)

            if kind == KIND_AUDIO:
                await self.handle_audio(writer, payload)
            elif kind == KIND_PING:
                await write_frame(writer, KIND_PONG, b"")
            elif kind == KIND_JSON:
                await self.handle_json(writer, payload)
            else:
                raise ProtocolError(f"unknown frame kind: 0x{kind:02X}")

    async def handle_audio(
        self, writer: asyncio.StreamWriter, payload: bytes
    ) -> None:
        if len(payload) < 4 or (len(payload) - 4) % 4 != 0:
            raise ProtocolError("audio payload must be u32 seq + f32 samples")
        (seq,) = struct.unpack_from("<I", payload, 0)
        count = (len(payload) - 4) // 4
        samples = struct.unpack_from(f"<{count}f", payload, 4) if count else ()

        # Inference runs on the ordered worker thread: the event loop stays
        # responsive for control messages, frame order is preserved because
        # the pool has exactly one worker.
        processed = await asyncio.wait_for(
            asyncio.get_running_loop().run_in_executor(self._audio_pool, self.converter.process, samples),
            timeout=30.0,
        )
        if len(processed) != count:
            raise ProtocolError(
                f"converter returned {len(processed)} samples, expected {count}"
            )

        clean = [0.0 if not math.isfinite(value) else value for value in processed]
        body = struct.pack("<I", seq)
        if clean:
            body += struct.pack(f"<{count}f", *clean)
        await write_frame(writer, KIND_AUDIO, body)

    async def handle_json(
        self, writer: asyncio.StreamWriter, payload: bytes
    ) -> None:
        try:
            message = json.loads(payload)
        except json.JSONDecodeError as error:
            raise ProtocolError(f"invalid JSON: {error}") from error

        message_type = message.get("type")
        if message_type == "ping":
            await write_json(writer, {"type": "pong"})
        elif message_type == "configure":
            await self.handle_configure(writer, message)
        elif message_type == "list_models":
            await self.handle_list_models(writer, message)
        elif message_type == "download_model":
            await self.handle_download_model(writer, message)
        elif message_type == "load_model":
            await self.handle_load_model(writer, message)
        elif message_type == "convert_file":
            await self.handle_convert_file(writer, message)
        elif message_type == "doctor":
            await write_json(writer, {"type": "doctor", "info": rvc_stream.doctor(self.library())})
        elif message_type == "shutdown":
            await write_json(writer, {"type": "bye"})
            raise asyncio.IncompleteReadError(b"", 0)
        else:
            raise ProtocolError(f"unknown JSON message: {message_type}")

    async def handle_configure(self, writer: asyncio.StreamWriter, message: dict) -> None:
        params = message.get("params", message)
        status: dict = {}
        if hasattr(self.converter, "configure"):
            # OnnxConverter applies model/pitch/index changes to the live stream.
            try:
                async with self._control_lock:
                    status = await asyncio.to_thread(self.converter.configure, params)
            except Exception as error:  # noqa: BLE001 - report, keep serving dry
                self.log(f"configure failed: {error!r}")
                await write_json(writer, {"type": "error", "code": "configure", "message": str(error)})
                return
        else:
            self.log(f"configure: {params}")
        payload = {"type": "configured", "ok": True}
        if status:
            payload["status"] = status
        await write_json(writer, payload)

    async def handle_list_models(self, writer: asyncio.StreamWriter, message: dict) -> None:
        library = self.library()
        if library is None:
            await write_json(writer, {"type": "error", "code": "unsupported", "message": "list_models требует бэкенд onnx"})
            return
        requested_dir = message.get("dir")
        if requested_dir:
            library.directory = Path(requested_dir)
            library.directory.mkdir(parents=True, exist_ok=True)
        try:
            models = await asyncio.to_thread(library.list)
        except Exception as error:  # noqa: BLE001
            await write_json(writer, {"type": "error", "code": "list_models", "message": str(error)})
            return
        presets = rvc_stream.VOICE_PRESETS
        await write_json(writer, {"type": "models", "models": models, "presets": presets, "dir": str(library.directory)})

    async def handle_download_model(self, writer: asyncio.StreamWriter, message: dict) -> None:
        library = self.library()
        if library is None:
            await write_json(writer, {"type": "error", "code": "unsupported", "message": "download_model требует бэкенд onnx"})
            return
        ref = message.get("ref")
        if not isinstance(ref, str) or not ref:
            await write_json(writer, {"type": "error", "code": "bad_request", "message": "нужен ref"})
            return
        try:
            path = await asyncio.to_thread(library.resolve, ref, self._progress_emitter(writer))
            await write_json(writer, {"type": "done", "file": path.name, "sizeMb": round(path.stat().st_size / (1024 * 1024))})
        except Exception as error:  # noqa: BLE001 - the client must see the failure
            self.log(f"download failed: {error!r}")
            await write_json(writer, {"type": "error", "code": "download", "message": str(error)})

    async def handle_load_model(self, writer: asyncio.StreamWriter, message: dict) -> None:
        engine = getattr(self.converter, "engine", None)
        if engine is None:
            await write_json(writer, {"type": "error", "code": "unsupported", "message": "load_model требует бэкенд onnx"})
            return
        ref = message.get("model") or message.get("ref")
        if not isinstance(ref, str) or not ref:
            await write_json(writer, {"type": "error", "code": "bad_request", "message": "нужен model"})
            return
        try:
            async with self._control_lock:
                info = await asyncio.to_thread(engine.load_model, ref, self._progress_emitter(writer))
            if hasattr(self.converter, "rtf"):
                self.converter.rtf = max(0.01, float(engine.rtf() or 1.0))
            await write_json(writer, {"type": "done", **info, "status": engine.status()})
        except Exception as error:  # noqa: BLE001
            self.log(f"load_model failed: {error!r}")
            await write_json(writer, {"type": "error", "code": "load_model", "message": str(error)})

    async def handle_convert_file(self, writer: asyncio.StreamWriter, message: dict) -> None:
        engine = getattr(self.converter, "engine", None)
        if engine is None:
            await write_json(writer, {"type": "error", "code": "unsupported", "message": "convert_file требует бэкенд onnx"})
            return
        input_path = message.get("input")
        output_path = message.get("output")
        if not isinstance(input_path, str) or not isinstance(output_path, str):
            await write_json(writer, {"type": "error", "code": "bad_request", "message": "нужны input и output"})
            return
        try:
            configure = message.get("config") or {}
            configure["model"] = configure.get("model") or message.get("model")
            # Dedicated offline instance (audit-4 #10): the long offline job
            # mutates its own _tail/parameters instead of the shared live
            # converter. Every mutation happens under the same control lock.
            async with self._control_lock:
                offline = await asyncio.to_thread(self._clone_for_offline, engine, configure)
                summary = await asyncio.to_thread(
                    rvc_stream.convert_file, offline, input_path, output_path, self._progress_emitter(writer)
                )
            await write_json(writer, {"type": "done", **summary})
        except Exception as error:  # noqa: BLE001
            self.log(f"convert_file failed: {error!r}")
            try:
                await write_json(writer, {"type": "error", "code": "convert_file", "message": str(error)})
            except (ConnectionError, asyncio.IncompleteReadError):
                pass

    @staticmethod
    def _clone_for_offline(engine: rvc_stream.RvcStreamConverter, configure: dict) -> rvc_stream.RvcStreamConverter:
        offline = rvc_stream.RvcStreamConverter(
            engine.library,
            sample_rate=engine.engine_rate,
            context_s=engine.context_s,
            quantized=engine.quantized,
        )
        # Own adapter (audit-5 #3): the shared adapter is not read-only after
        # all — _ensure_net_g swaps its sessions and _sample_rate moves with
        # the model, so an offline model change (or a crash mid-load) leaked
        # straight into the live stream. A private adapter keeps a failing
        # offline conversion strictly off the shared sidecar state.
        offline.ensure_runtime()
        # Загрузка модели в приватный адаптер: клон всегда пустой, _same_model
        # не должен пропускать загрузку (аудит-6 #1.1).
        model_cfg = configure.get("model") or engine.model_ref
        if model_cfg and offline.model is None:
            offline.load_model(model_cfg)
        # Копируем остальные поля (pitch, index_rate и т.д.) без перезагрузки.
        offline.model_ref = engine.model_ref
        offline.model = engine.model
        offline.model_rate = engine.model_rate
        offline.speaker_id = engine.speaker_id
        offline.f0_up_key = engine.f0_up_key
        offline.formant = engine.formant
        offline.index_rate = engine.index_rate
        offline.index_centroids = engine.index_centroids
        # Explicit config overrides the live state; an unknown model loads into
        # the offline instance only, the live stream keeps its voice.
        offline.configure({k: v for k, v in configure.items() if v is not None})
        if offline.model_ref is None:
            raise RuntimeError("модель не загружена — передайте config.model")
        return offline

    def _progress_emitter(self, writer: asyncio.StreamWriter) -> Callable[[str, int, int], None]:
        loop = asyncio.get_running_loop()

        def emit(stage: str, done: int, total: int) -> None:
            payload = json.dumps(
                {"type": "progress", "stage": stage, "done": done, "total": total},
                ensure_ascii=False,
            ).encode("utf-8")
            loop.call_soon_threadsafe(
                lambda: asyncio.create_task(write_frame(writer, KIND_JSON, payload))
            )

        return emit


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


async def serve(args: argparse.Namespace) -> None:
    converter = make_converter(
        args.backend, args.model, models_dir=args.models_dir, sample_rate=args.sample_rate
    )
    session = Session(converter, verbose=args.verbose)

    server = await asyncio.start_server(
        session.run, host=args.host, port=args.port, limit=MAX_FRAME_BYTES
    )
    addresses = ", ".join(str(sock.getsockname()) for sock in server.sockets or [])
    print(
        f"[nexus-ai] listening on {addresses} · backend={converter.backend}",
        flush=True,
    )
    async with server:
        await server.serve_forever()


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Nexus-Mixer Voice AI sidecar")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=47_600)
    parser.add_argument(
        "--backend",
        choices=("passthrough", "onnx"),
        default="passthrough",
        help="passthrough keeps the dry signal; onnx runs real RVC inference",
    )
    parser.add_argument("--model", default=None, help="path to an .onnx model")
    parser.add_argument(
        "--models-dir", default=None, help="voice model library folder (default Documents/Nexus-Mixer/VoiceModels)"
    )
    parser.add_argument(
        "--sample-rate", type=int, default=48_000, help="engine sample rate for the onnx backend"
    )
    parser.add_argument("--verbose", action="store_true")
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        asyncio.run(serve(args))
    except KeyboardInterrupt:
        print("[nexus-ai] stopped", flush=True)
        return 0
    except (RuntimeError, ValueError) as error:
        print(f"[nexus-ai] {error}", file=sys.stderr, flush=True)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
