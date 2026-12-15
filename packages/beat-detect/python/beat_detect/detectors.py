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
    # A second pulse estimate may refine local timing when the two agree.
    supporting_beats: np.ndarray | None = None
    # Optional scores for the first of two bars, on their own time base.
    phrase_scores: np.ndarray | None = None
    phrase_fps: float = 50.0

    def validate(self, duration_s: float) -> None:
        for values in (self.beats, self.downbeats, self.phrase_starts, self.supporting_beats):
            if values is None:
                continue
            if (values.ndim != 1 or len(values) > 10 * duration_s + 8
                    or not np.isfinite(values).all() or (values < 0).any()
                    or (values > duration_s + 0.1).any() or (np.diff(values) < 0.06).any()):
                raise ValueError("Detector events must be ordered, finite clip times at least 60 ms apart")
        for p, rate in ((self.downbeat_scores, self.fps), (self.phrase_scores, self.phrase_fps)):
            if p is not None and (p.ndim != 2 or not p.size or not np.isfinite(p).all()
                                  or p.min() < 0 or p.max() > 1 or not 0 < rate <= 10000):
                raise ValueError("Expected probabilities [models, frames] and a positive frame rate")


class Detector(Protocol):
    info: ModelInfo

    def detect(self, mono: np.ndarray, sample_rate: int) -> Evidence: ...


def _choose_pulse(primary, secondary):
    """Use the other tracker only for clear, repeatable pulse failures.

    Keep both sets of bar probabilities. In a slow passage, one model
    hearing *every* intervening bar is evidence for the faster reading.
    A slow tempo alone is insufficient.
    """
    beats, bars = primary
    other, other_bars = secondary
    if len(other) < 12:
        return beats, bars, other
    intervals = np.diff(other)
    period = np.median(intervals)
    steady = np.mean(np.abs(intervals / period - 1) > .25) < .05
    if not steady or not .25 <= period <= 1.5:
        return beats, bars, other
    if len(beats) < 4:
        return other, other_bars, beats
    gaps = np.diff(beats)
    base = np.median(gaps)
    if (other[-1] - other[0] >= .85 * (beats[-1] - beats[0])
            and np.mean(np.abs(gaps / base - 1) > .25) > .08):
        return other, other_bars, beats
    if (base > 60 / 70 and abs(base / period - 1) < .08
            and len(bars) >= 3 and len(other_bars) >= 6
            and abs(np.median(np.diff(bars)) / base - 4) < .25
            and np.mean(np.abs(np.diff(other_bars) / base - 2) < .2) >= .8
            and np.mean(np.min(np.abs(bars[:, None] - other_bars), axis=1) < .1) >= .8):
        return beats, other_bars, other
    return beats, bars, other


BAR_MODELS: dict[str, tuple[str, ...]] = {
    "final0+small0": ("final0", "small0"),
    "final2+small2": ("final2", "small2"),
    "final0+final2+small0+small2": ("final0", "final2", "small0", "small2"),
    "all6": ("final0", "final1", "final2", "small0", "small1", "small2"),
}


class BeatThis:
    """Default uses two soft heads. The small variant is a CPU alternative."""

    def __init__(self, models: tuple[str, ...] = ("final0", "small0"), *, two_bar_pass: bool = True,
                 downbeat_models: tuple[str, ...] | None = None):
        self.models = models
        self.downbeat_models = downbeat_models or models
        self.two_bar_pass = two_bar_pass and len(models) > 1
        label = " + two-bar pass" if self.two_bar_pass else ""
        if self.downbeat_models != models:
            label += f" (bar vote: {' + '.join(self.downbeat_models)})"
        self.info = ModelInfo(f"Beat This! ({' + '.join(models)}){label}", "beat-this==1.1.0", "MIT")

    @lru_cache(maxsize=2)
    def _load(self):
        from beat_this.inference import Audio2Beats, Spect2Frames
        primary, *rest = dict.fromkeys((*self.models, *self.downbeat_models))
        return (Audio2Beats(primary, device="cpu", dbn=False),
                {name: Spect2Frames(name, device="cpu") for name in rest})

    def detect(self, mono: np.ndarray, sample_rate: int) -> Evidence:
        import torch
        primary, others = self._load()
        with torch.inference_mode():
            spect = primary.signal2spect(mono, sample_rate)
            beat, down = primary.spect2frames(spect)
            beats, downbeats = primary.frames2beats(beat, down)
            # Use one spectrogram for all heads. Vary the bar vote without
            # changing the pulse, its fallback or the two-bar phrase pass.
            frames = {self.models[0]: (beat, down)}
            frames.update((name, model(spect)) for name, model in others.items())
            probs = torch.sigmoid(torch.stack([frames[m][1] for m in self.downbeat_models])).numpy()
            support = None
            if len(self.models) > 1:
                beats, downbeats, support = _choose_pulse(
                    (beats, downbeats), primary.frames2beats(*frames[self.models[1]]))
            phrase = None
            phrase_fps = 50.
            if self.two_bar_pass and len(beats) >= 16:
                # Hear two bars as one. Compress *time* on the mel bands
                # so the half-time pulse lands near 120 BPM. This is a
                # separate vote on 1 vs 5 and cannot change the tempo.
                period = float(np.median(np.diff(beats)))
                if 0.3 <= period <= 0.9:
                    speed = 4 * period
                    phrase_fps /= speed
                    fast = torch.nn.functional.interpolate(
                        spect.T[None], scale_factor=1 / speed, mode="linear", align_corners=False,
                    )[0].T.contiguous()
                    heads = [primary.spect2frames(fast)[1], *(others[m](fast)[1] for m in self.models[1:])]
                    phrase = torch.sigmoid(torch.stack(heads)).numpy()
        return Evidence(np.asarray(beats, float), np.asarray(downbeats, float), probs,
                        supporting_beats=np.asarray(support, float) if support is not None else None,
                        phrase_scores=phrase, phrase_fps=phrase_fps)


@lru_cache(maxsize=4)
def _load_detector(name: str) -> Detector:
    if name == "beat-this":
        return BeatThis()
    if name == "beat-this-single-pass":
        return BeatThis(two_bar_pass=False)
    if name == "beat-this-small":
        return BeatThis(("small0",))
    if name.startswith("beat-this-bars-") and name.removeprefix("beat-this-bars-") in BAR_MODELS:
        return BeatThis(downbeat_models=BAR_MODELS[name.removeprefix("beat-this-bars-")])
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
