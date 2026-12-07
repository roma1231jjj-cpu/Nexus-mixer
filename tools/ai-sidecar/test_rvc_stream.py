#!/usr/bin/env python3
"""Unit tests for rvc_stream with synthetic adapters (no model/network needed).

    python tools/ai-sidecar/test_rvc_stream.py

Covers audit-3 items:

- #7  pitch (f0_up_key), speaker_id and formant must reach the synthesis call
      in both the realtime `_convert` and the offline `convert_file`;
- #9  offline conversion preserves source duration at any sample-rate pair,
      converts short segments instead of dropping them, and blends overlap
      windows with a weighted crossfade;
- #10 a model with only a .npy centroid matrix (no .index) must still load.
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))

import numpy as np

import rvc_stream

SAMPLE_NOTE = 220.0


class FakeAdapter:
    """Records what the pipeline hands to synthesis; returns zeros only."""

    def __init__(self) -> None:
        self.features_frames = 0
        self.f0: np.ndarray | None = None
        self.speaker_id: int | None = None

        self._ensure_base_models()
        self._ensure_net_g("fake")

    @staticmethod
    def _f0_to_coarse(f0: np.ndarray) -> np.ndarray:
        return np.zeros_like(f0)

    def _ensure_base_models(self) -> None:
        return None

    def _ensure_net_g(self, path: str) -> None:
        return None

    def _extract_features(self, window16: np.ndarray) -> np.ndarray:
        hop = 320
        count = max(1, window16.size // hop)
        return np.zeros((count, 768), dtype=np.float32)

    def _extract_f0(self, window16: np.ndarray, n_feature_frames: int) -> np.ndarray:
        return np.full(n_feature_frames, SAMPLE_NOTE, dtype=np.float32)

    def _synthesize(
        self, features: np.ndarray, f0: np.ndarray, f0_coarse: np.ndarray, speaker_id: int | None = None
    ) -> np.ndarray:
        self.features_frames = features.shape[0]
        self.f0 = f0.copy()
        self.speaker_id = speaker_id
        return np.zeros(features.shape[0] * 40, dtype=np.float32)

    def reset(self) -> None:
        self.features_frames = 0
        self.f0 = None
        self.speaker_id = None


class Passthrough:
    """Minimal converter that mimics the duration-preserving synthesis."""

    model_rate = 40_000
    model_ref = "fake"

    def ensure_runtime(self) -> None:
        return None

    def synthesize_window(self, window16: np.ndarray) -> np.ndarray:
        return rvc_stream.resample_poly_np(window16, 16_000, self.model_rate)


def make_converter(tmpdir: str) -> tuple[rvc_stream.RvcStreamConverter, FakeAdapter]:
    library = rvc_stream.ModelLibrary(Path(tmpdir))
    converter = rvc_stream.RvcStreamConverter(library, sample_rate=16_000, context_s=0.16)
    adapter = FakeAdapter()
    converter._adapter = adapter
    converter.model_ref = str(Path(tmpdir) / "fake.onnx")
    converter.model = "fake"
    return converter, adapter


def test_pitch_and_speaker_reach_realtime_synthesis() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        converter, adapter = make_converter(tmpdir)
        adapter.reset()
        out = converter.process(np.zeros(1_600, dtype=np.float32))
        assert out.size == 1_600
        assert adapter.f0 is not None
        assert abs(float(adapter.f0.mean()) - SAMPLE_NOTE) < 1.0, adapter.f0
        assert adapter.speaker_id == 0
        converter.configure({"pitch": 2, "speaker_id": 5})
        out = converter.process(np.zeros(1_600, dtype=np.float32))
        assert out.size == 1_600
        target = SAMPLE_NOTE * (2.0 ** (2.0 / 12.0))
        assert abs(float(adapter.f0.mean()) - target) < 1.0, (adapter.f0, target)
        assert adapter.speaker_id == 5
        assert float(adapter.f0[0]) == float(adapter.f0[-1])
    print("pitch/speaker realtime: OK")


def test_pitch_and_speaker_reach_offline_synthesis() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        import soundfile as sf

        input_path, output_path = str(Path(tmpdir) / "in.wav"), str(Path(tmpdir) / "out.wav")
        sf.write(input_path, np.zeros(16_000, dtype=np.float32), 16_000, subtype="PCM_16")
        converter, adapter = make_converter(tmpdir)
        converter.ensure_runtime = lambda: None  # keep the real pipeline, skip dependency check
        adapter.reset()
        converter.configure({"pitch": -3, "speaker_id": 2})
        summary = rvc_stream.convert_file(converter, input_path, output_path)
        assert summary["seconds"] > 0.05, summary
        target = SAMPLE_NOTE * (2.0 ** (-3.0 / 12.0))
        assert adapter.f0 is not None and abs(float(adapter.f0.mean()) - target) < 1.0
        assert adapter.speaker_id == 2
    print("pitch/speaker offline: OK")


def test_formant_changes_feature_input() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        converter, adapter = make_converter(tmpdir)
        adapter.reset()
        converter.configure({"formant": 0})
        converter.process(np.zeros(1_600, dtype=np.float32))
        neutral_frames = adapter.features_frames
        adapter.reset()
        # Formant +12 = one octave brighter: the working signal runs 2x faster,
        # so the estimators see about half as many feature frames.
        converter.configure({"formant": 12})
        converter.process(np.zeros(1_600, dtype=np.float32))
        assert adapter.features_frames < neutral_frames, (neutral_frames, adapter.features_frames)
        # And clamp rejects absurd values instead of poisoning the ratio.
        status = converter.configure({"formant": 99})
        assert status["formant"] == 12.0, status
    print("formant pipeline: OK")


def test_offline_duration_preserved_across_rates() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        import soundfile as sf

        input_path = str(Path(tmpdir) / "in16.wav")
        wanted = 10.0
        sf.write(input_path, np.zeros(160_000, dtype=np.float32), 16_000, subtype="PCM_16")
        summary = rvc_stream.convert_file(Passthrough(), input_path, str(Path(tmpdir) / "out.wav"))
        assert abs(summary["seconds"] - wanted) < 0.05, summary
        got, rate = sf.read(str(Path(tmpdir) / "out.wav"), dtype="float32")
        assert rate == 40_000
        assert abs(got.size / rate - wanted) < 0.02, got.size
        input_44 = str(Path(tmpdir) / "in44.wav")
        sf.write(input_44, np.zeros(441_000, dtype=np.float32), 44_100, subtype="PCM_16")
        summary44 = rvc_stream.convert_file(Passthrough(), input_44, str(Path(tmpdir) / "out44.wav"))
        assert abs(summary44["seconds"] - wanted) < 0.05, summary44
    print("offline duration across rates: OK")


def test_offline_short_segment_converted() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        import soundfile as sf

        input_path = str(Path(tmpdir) / "short.wav")
        sf.write(input_path, np.zeros(1_600, dtype=np.float32), 16_000, subtype="PCM_16")
        summary = rvc_stream.convert_file(Passthrough(), input_path, str(Path(tmpdir) / "short-out.wav"))
        assert abs(summary["seconds"] - 0.1) < 0.02, summary
        got, _ = sf.read(str(Path(tmpdir) / "short-out.wav"), dtype="float32")
        assert got.size > 1_000, got.size
    print("offline short segment: OK")


def test_blend_segments_crossfades() -> None:
    overlap = 10
    seg_a = np.full(20, 1.0, dtype=np.float32)
    seg_b = np.full(20, 0.0, dtype=np.float32)
    result = rvc_stream._blend_segments([seg_a, seg_b], [0, 10], 30, overlap)
    assert result.size == 30
    mid = float(result[14:16].mean())
    assert 0.1 < mid < 0.9, mid
    assert float(result[5]) == 1.0
    assert float(result[25]) == 0.0
    # An empty overlap list (already blended) must not divide by zero.
    single = rvc_stream._blend_segments([seg_a], [0], 20, 8)
    assert float(single[0]) == 1.0
    assert float(single[19]) == 1.0
    print("blend crossfade: OK")


def test_offline_reports_progress_over_all_windows() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        import soundfile as sf

        input_path = str(Path(tmpdir) / "in.wav")
        sf.write(input_path, np.zeros(320_000, dtype=np.float32), 16_000, subtype="PCM_16")
        seen: list[tuple[int, int]] = []
        rvc_stream.convert_file(
            Passthrough(), input_path, str(Path(tmpdir) / "out.wav"), lambda _s, d, t: seen.append((d, t))
        )
        assert seen, "progress never reported"
        total = seen[0][1]
        assert seen[-1][0] == total - 1, seen
        assert all(t == total for _d, t in seen)
    print("offline progress: OK")


def test_npy_index_loads_without_faiss_index() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        matrix = np.random.default_rng(7).normal(size=(5, 768)).astype(np.float32)
        np.save(tmp / "voice.npy", matrix)
        converter = rvc_stream.RvcStreamConverter(rvc_stream.ModelLibrary(tmp), sample_rate=16_000)
        centroids = converter._load_index(tmp / "voice.onnx")
        assert centroids is not None and centroids.shape == (5, 768)
        # Nothing next to it → None, no crash.
        assert converter._load_index(tmp / "other.onnx") is None
        # A 1-D array is not a centroid matrix → None.
        np.save(tmp / "flat.npy", np.zeros(10, dtype=np.float32))
        assert converter._load_index(tmp / "flat.onnx") is None
    print(".npy index fallback: OK")


def test_knob_change_does_not_reload_same_model() -> None:
    """Audit-4 #7: the UI sends 'woman_1.onnx' while model_ref holds the full
    path after a load — the same voice must not reload on every knob turn."""
    with tempfile.TemporaryDirectory() as tmpdir:
        converter, _adapter = make_converter(tmpdir)
        loads: list[str] = []

        def fake_load(ref: str, progress=None):  # type: ignore[no-untyped-def]
            loads.append(ref)
            return {"model": Path(ref).stem, "modelRate": 40_000, "index": False}

        converter.load_model = fake_load  # type: ignore[method-assign]

        converter.configure({"model": "fake.onnx", "pitch": -2})
        assert loads == [], loads
        assert converter.f0_up_key == -2
        assert converter.engine_rate == 16_000

        # A different stem still reloads.
        converter.configure({"model": "another.onnx"})
        assert loads == ["another.onnx"], loads
    print("same-model configure does not reload: OK")


def main() -> int:
    test_pitch_and_speaker_reach_realtime_synthesis()
    test_pitch_and_speaker_reach_offline_synthesis()
    test_formant_changes_feature_input()
    test_offline_duration_preserved_across_rates()
    test_offline_short_segment_converted()
    test_blend_segments_crossfades()
    test_offline_reports_progress_over_all_windows()
    test_npy_index_loads_without_faiss_index()
    test_knob_change_does_not_reload_same_model()
    print("rvc_stream unit tests: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
