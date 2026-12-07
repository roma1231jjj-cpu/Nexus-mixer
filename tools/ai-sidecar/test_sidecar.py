#!/usr/bin/env python3
"""Extended self-test: transport + the new control-plane messages.

    python tools/ai-sidecar/test_sidecar.py [--with-onnx]

Runs the passthrough transport test always; `--with-onnx` additionally starts
the onnx backend and exercises list_models / configure / doctor (no model
download — only the dry passthrough of an unconfigured converter and the
library scan are touched, so the test stays offline-safe).
"""

from __future__ import annotations

import asyncio
import json
import os
import struct
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))

import sidecar  # noqa: E402
import rvc_stream  # noqa: E402


async def start_session(converter) -> tuple[asyncio.base_server, int]:
    session = sidecar.Session(converter, verbose=False)
    server = await asyncio.start_server(session.run, host="127.0.0.1", port=0)
    port = server.sockets[0].getsockname()[1]
    return server, port


async def handshake(reader, writer, backend_expected: str) -> dict:
    hello = {
        "type": "hello",
        "protocol": sidecar.PROTOCOL_VERSION,
        "client": "self-test",
        "sample_rate": 48_000,
        "chunk_frames": 1_920,
        "channels": 1,
    }
    await sidecar.write_json(writer, hello)
    kind, payload = await sidecar.read_frame(reader)
    assert kind == sidecar.KIND_JSON
    ready = json.loads(payload)
    assert ready["type"] == "ready", ready
    assert ready["backend"] == backend_expected, ready
    return ready


async def json_roundtrip(writer, reader, message: dict) -> dict:
    await sidecar.write_json(writer, message)
    while True:
        kind, payload = await sidecar.read_frame(reader)
        assert kind == sidecar.KIND_JSON
        response = json.loads(payload)
        if response.get("type") == "progress":
            continue
        return response


async def transport_test() -> None:
    converter = sidecar.PassthroughConverter()
    server, port = await start_session(converter)
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    try:
        await handshake(reader, writer, "passthrough")

        samples = (0.1, -0.2, 0.3, 0.0)
        body = struct.pack("<I", 7) + struct.pack(f"<{len(samples)}f", *samples)
        await sidecar.write_frame(writer, sidecar.KIND_AUDIO, body)
        kind, payload = await sidecar.read_frame(reader)
        assert kind == sidecar.KIND_AUDIO
        (seq,) = struct.unpack_from("<I", payload, 0)
        echoed = struct.unpack_from(f"<{len(samples)}f", payload, 4)
        assert seq == 7, seq
        assert len(echoed) == len(samples)
        assert all(abs(a - b) < 1e-6 for a, b in zip(echoed, samples)), (echoed, samples)

        await sidecar.write_frame(writer, sidecar.KIND_PING, b"")
        kind, _ = await sidecar.read_frame(reader)
        assert kind == sidecar.KIND_PONG

        reply = await json_roundtrip(writer, reader, {"type": "doctor"})
        assert reply["type"] == "doctor" and "python" in reply["info"], reply

        print("sidecar transport test: OK")
    finally:
        writer.close()
        await writer.wait_closed()
        server.close()
        await server.wait_closed()


class RateLearningConverter(sidecar.PassthroughConverter):
    """Fake backend that records the engine rate negotiated in the handshake."""

    def __init__(self, startup_rate: int) -> None:
        super().__init__()
        self.engine_rate = startup_rate
        self.configured: list[dict] = []

    def configure(self, params: dict) -> dict:
        self.configured.append(dict(params))
        if isinstance(params.get("sample_rate"), int):
            self.engine_rate = params["sample_rate"]
        return {"engineRate": self.engine_rate}


class SlowConverter(sidecar.PassthroughConverter):
    """Backend whose inference takes a visible amount of wall time."""

    def __init__(self, seconds: float) -> None:
        super().__init__()
        self.seconds = seconds

    def process(self, samples):
        time.sleep(self.seconds)
        return samples


async def concurrent_control_test() -> None:
    """Control traffic must not wait behind a running inference.

    Inference runs on the ordered worker thread (optimization): while one
    connection waits for a converted chunk, a second connection still gets an
    immediate pong. Frame order on the audio connection is kept by the
    single-worker pool.
    """
    converter = SlowConverter(0.3)
    server, port = await start_session(converter)
    audio_reader, audio_writer = await asyncio.open_connection("127.0.0.1", port)
    ctl_reader, ctl_writer = await asyncio.open_connection("127.0.0.1", port)
    try:
        for writer in (audio_writer, ctl_writer):
            await sidecar.write_json(
                writer,
                {
                    "type": "hello",
                    "protocol": sidecar.PROTOCOL_VERSION,
                    "client": "self-test",
                    "sample_rate": 48_000,
                    "chunk_frames": 1_920,
                    "channels": 1,
                },
            )
        for reader in (audio_reader, ctl_reader):
            kind, payload = await sidecar.read_frame(reader)
            assert json.loads(payload)["type"] == "ready"

        body = struct.pack("<I", 1) + struct.pack("<4f", 0.0, 0.0, 0.0, 0.0)
        await sidecar.write_frame(audio_writer, sidecar.KIND_AUDIO, body)
        await asyncio.sleep(0.05)  # inference is now running on the worker
        started = time.perf_counter()
        await sidecar.write_frame(ctl_writer, sidecar.KIND_PING, b"")
        kind, _ = await sidecar.read_frame(ctl_reader)
        assert kind == sidecar.KIND_PONG
        ping_ms = (time.perf_counter() - started) * 1000
        assert ping_ms < 150, ping_ms
        # The audio answer still arrives, in order.
        kind, _ = await sidecar.read_frame(audio_reader)
        assert kind == sidecar.KIND_AUDIO
        print("sidecar concurrent control test: OK (%.1f ms ping during inference)" % ping_ms)
    finally:
        for writer in (audio_writer, ctl_writer):
            writer.close()
            await writer.wait_closed()
        server.close()
        await server.wait_closed()


async def handshake_learns_rate_test() -> None:
    converter = RateLearningConverter(48_000)
    server, port = await start_session(converter)
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    try:
        hello = {
            "type": "hello",
            "protocol": sidecar.PROTOCOL_VERSION,
            "client": "self-test",
            "sample_rate": 44_100,
            "chunk_frames": 1_920,
            "channels": 1,
        }
        await sidecar.write_json(writer, hello)
        kind, payload = await sidecar.read_frame(reader)
        assert kind == sidecar.KIND_JSON
        ready = json.loads(payload)
        assert ready["type"] == "ready" and ready["sample_rate"] == 44_100, ready
        # The converter must have been told the negotiated rate (audit-3 #8):
        # otherwise it keeps resampling 44.1 kHz PCM as if it were 48 kHz.
        assert converter.engine_rate == 44_100, converter.engine_rate
        assert any(c.get("sample_rate") == 44_100 for c in converter.configured), converter.configured
        print("sidecar handshake rate test: OK")
    finally:
        writer.close()
        await writer.wait_closed()
        server.close()
        await server.wait_closed()


async def onnx_test() -> None:
    ok, reason = rvc_stream.RvcStreamConverter.available()
    if not ok:
        print(f"onnx test skipped: {reason}")
        return

    converter = sidecar.OnnxConverter(None, sample_rate=48_000, models_dir=os.path.join(os.path.dirname(__file__), ".test-models"))
    server, port = await start_session(converter)
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    try:
        await handshake(reader, writer, "rvc-onnx")

        # Unconfigured converter must pass the dry signal through unchanged.
        samples = (0.25, -0.25, 0.5, -0.5)
        body = struct.pack("<I", 3) + struct.pack(f"<{len(samples)}f", *samples)
        await sidecar.write_frame(writer, sidecar.KIND_AUDIO, body)
        kind, payload = await sidecar.read_frame(reader)
        assert kind == sidecar.KIND_AUDIO
        echoed = struct.unpack_from(f"<{len(samples)}f", payload, 4)
        assert all(abs(a - b) < 1e-6 for a, b in zip(echoed, samples))

        reply = await json_roundtrip(writer, reader, {"type": "list_models"})
        assert reply["type"] == "models" and isinstance(reply["models"], list), reply
        assert any(p["id"] == "anime-girl" for p in reply["presets"]), reply

        reply = await json_roundtrip(writer, reader, {"type": "doctor"})
        assert reply["info"]["rvcReady"] is True, reply

        # configure with a bogus model must come back as an error, not a crash.
        reply = await json_roundtrip(writer, reader, {"type": "configure", "params": {"model": "нет/такой::модели.onnx"}})
        assert reply["type"] == "error", reply

        print("sidecar onnx control test: OK")
    finally:
        writer.close()
        await writer.wait_closed()
        server.close()
        await server.wait_closed()


async def control_connection_keeps_live_rate_test() -> None:
    """A control-plane hello must not retune the shared converter (audit-4 #6).

    The live audio path negotiated 44.1 kHz; then a control request opens its
    own socket offering 48 kHz. The realtime converter must keep 44.1 kHz.
    """
    converter = RateLearningConverter(44_100)
    server, port = await start_session(converter)
    audio_reader, audio_writer = await asyncio.open_connection("127.0.0.1", port)
    ctl_reader, ctl_writer = await asyncio.open_connection("127.0.0.1", port)
    try:
        hello = {
            "type": "hello",
            "protocol": sidecar.PROTOCOL_VERSION,
            "client": "self-test",
            "sample_rate": 44_100,
            "chunk_frames": 1_920,
            "channels": 1,
        }
        await sidecar.write_json(audio_writer, hello)
        kind, _ = await sidecar.read_frame(audio_reader)
        assert kind == sidecar.KIND_JSON

        control = dict(hello, sample_rate=48_000, role="control")
        await sidecar.write_json(ctl_writer, control)
        kind, payload = await sidecar.read_frame(ctl_reader)
        ready = json.loads(payload)
        assert kind == sidecar.KIND_JSON
        assert ready["type"] == "ready", ready

        # Still 44.1 kHz: the control client never touched the converter.
        assert converter.engine_rate == 44_100, converter.engine_rate
        assert not any(c.get("sample_rate") == 48_000 for c in converter.configured), converter.configured
        print("sidecar control keeps live rate test: OK")
    finally:
        for writer in (audio_writer, ctl_writer):
            writer.close()
            await writer.wait_closed()
        server.close()
        await server.wait_closed()


async def main() -> int:
    await transport_test()
    await handshake_learns_rate_test()
    await concurrent_control_test()
    await control_connection_keeps_live_rate_test()
    if "--with-onnx" in sys.argv:
        await onnx_test()
    print("sidecar self-test: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
