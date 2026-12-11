"""Model boundary. All times are seconds on the decoded clip's timeline.

Install an entry point in "stepwise.beat_detectors" or inject a detector
directly into propose_grid(). A detector never sizes the lesson, guesses a
playback rate, edits an owner's counts or needs to know the viewer schema.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from importlib.metadata import entry_points
from typing import Protocol

import numpy as np


@dataclass(frozen=True)
class ModelInfo:
    name: str
    version: str
    license: str


@dataclass(frozen=True)
class Evidence:
    beats: np.ndarray
    downbeats: np.ndarray
    # Optional per-frame probabilities, one row per model. Event-only
    # detectors can just supply times and omit these two fields.
    downbeat_scores: np.ndarray | None = None
    fps: float = 50.0
    # Optional trained phrase head. These are starts of eights, not bars.
    phrase_starts: np.ndarray | None = None

    def validate(self, duration_s: float) -> None:
        for values in (self.beats, self.downbeats, self.phrase_starts):
            if values is None:
                continue
            if (values.ndim != 1 or len(values) > 10 * duration_s + 8
                    or not np.isfinite(values).all() or (values < 0).any()
                    or (values > duration_s + 0.1).any() or (np.diff(values) < 0.06).any()):
                raise ValueError("Detector events must be ordered, finite clip times at least 60 ms apart")
        p = self.downbeat_scores
        if p is not None and (p.ndim != 2 or not p.size or not np.isfinite(p).all()
                              or p.min() < 0 or p.max() > 1 or not 0 < self.fps <= 10000):
            raise ValueError("Expected downbeat probabilities [models, frames] and a positive frame rate")


class Detector(Protocol):
    info: ModelInfo

    def detect(self, mono: np.ndarray, sample_rate: int) -> Evidence: ...


class BeatThis:
    """Default uses two soft heads. The small variant is a CPU alternative."""

    def __init__(self, models: tuple[str, ...] = ("final0", "small0")):
        self.models = models
        self.info = ModelInfo(f"Beat This! ({' + '.join(models)})", "beat-this==1.1.0", "MIT")

    @lru_cache(maxsize=2)
    def _load(self):
        from beat_this.inference import Audio2Beats, Spect2Frames
        primary, *rest = self.models
        return (Audio2Beats(primary, device="cpu", dbn=False),
                [Spect2Frames(name, device="cpu") for name in rest])

    def detect(self, mono: np.ndarray, sample_rate: int) -> Evidence:
        import torch
        primary, others = self._load()
        with torch.inference_mode():
            spect = primary.signal2spect(mono, sample_rate)
            beat, down = primary.spect2frames(spect)
            beats, downbeats = primary.frames2beats(beat, down)
            probs = torch.sigmoid(torch.stack([down, *(m(spect)[1] for m in others)])).numpy()
        return Evidence(np.asarray(beats, float), np.asarray(downbeats, float), probs, 50.0)


@lru_cache(maxsize=4)
def _load_detector(name: str) -> Detector:
    if name == "beat-this":
        return BeatThis()
    if name == "beat-this-small":
        return BeatThis(("small0",))
    # Deployment config only. Never load Python modules from a user request.
    plugins = list(entry_points(group="stepwise.beat_detectors", name=name))
    if len(plugins) != 1:
        raise ValueError(f"Expected one installed beat detector named {name!r}")
    detector = plugins[0].load()()
    if not isinstance(detector.info, ModelInfo) or not callable(detector.detect):
        raise TypeError("A beat detector must expose ModelInfo and detect(audio, sample_rate)")
    return detector


def get_detector(name: str | None = None) -> Detector:
    return _load_detector(name or os.getenv("STEPWISE_BEAT_DETECTOR") or "beat-this")
