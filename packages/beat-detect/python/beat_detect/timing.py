"""Musical time after inference. No dependency on a specific beat model."""
from __future__ import annotations

import numpy as np


def tempo_map(beats: np.ndarray, spc: float, phase: float,
              support: np.ndarray | None = None) -> np.ndarray | None:
    """A sparse or noisy tracker should not wobble a steady metronome.

    Only switch to local beat timing for *sustained* drift. Infer dropped
    beats on the dominant pulse, interpolate them, smooth timing quantization
    over adjacent pulses, and reject an isolated extra or implausible gap.
    """
    if len(beats) < 12 or not 0.16 < spc < 1.6:
        return None
    gaps = np.diff(beats)
    steps = np.maximum(1, np.rint(gaps / spc)).astype(int)
    periods = gaps / steps
    if steps.max() > 5 or np.any(np.abs(periods / spc - 1) > 0.25):
        return None
    idx = np.concatenate(([0], steps.cumsum()))
    errors = beats - (idx * spc + phase)
    window = np.convolve(errors, np.ones(4) / 4, mode="valid")
    if np.max(np.abs(window)) < 0.045:
        return None
    times = np.interp(np.arange(idx[-1] + 1), idx, beats)
    if support is not None and len(support):
        # The secondary tracker may recover an omitted tick. Never let
        # disagreeing events, extra subdivisions or a distant onset move
        # the lattice. Work in linear memory on a long clip.
        right = np.searchsorted(support, times)
        left = support[np.maximum(0, right - 1)]
        right = support[np.minimum(len(support) - 1, right)]
        near = np.where(np.abs(left - times) <= np.abs(right - times), left, right)
        close = np.abs(times - near) < min(.06, .125 * spc)
        times[close] = (times[close] + near[close]) / 2
    # Symmetric, zero phase, no edge padding. A linear grid is invariant.
    times[1:-1] = np.convolve(times, [0.25, 0.5, 0.25], mode="valid")
    return times.round(6)


def _two_bar_vote(bars: np.ndarray, scores: np.ndarray, fps: float) -> float:
    """Signed contrast between 1 and 5, requiring repeated pairwise support."""
    if len(bars) < 4:
        return 0.
    radius = max(1, round(.10 * fps))
    at = np.stack([scores[:, max(0, i-radius):i+radius+1].max(axis=1, initial=0.)
                   for i in np.rint(bars * fps).astype(int)], axis=1)
    pairs = at[:, 1::2] - at[:, :len(bars) - 1:2]
    margin = float(pairs.mean())
    direction = np.sign(margin)
    # A single drop, a tie, or heads voting in opposite directions
    # cannot decide the musical phrase on their own.
    if (abs(margin) < .25 or np.any(direction * pairs.mean(axis=1) < 0)
            or (direction * pairs.mean(axis=0) > .15).sum() < 2):
        return 0.
    return margin


def phrase_choice(mono: np.ndarray, sr: int, times: np.ndarray,
                  phrase_starts: np.ndarray | None, phrase_scores: np.ndarray | None = None,
                  phrase_fps: float = 50.) -> tuple[int, float]:
    """Choose between alternating bars, independently of beat/bar inference.

    times starts on a candidate bar. Prefer a phrase model when it supplies
    evidence. Otherwise look for increases in musical energy across bars,
    which may mark the start of a new phrase. Abstain on short, silent or
    ambiguous examples. The score describes contrast, never a probability.
    """
    bars = times[::4]
    if len(bars) < 2:
        return 0, 0.0
    if phrase_starts is not None and len(phrase_starts):
        near = np.abs(phrase_starts[:, None] - bars[None, :])
        votes = np.argmin(near, axis=1)[near.min(axis=1) <= 0.2] % 2
        if votes.size:
            margin = float(votes.mean() * 2 - 1)
            return (4 if margin > 0 else 0), round(abs(margin), 3)
    if phrase_scores is not None:
        vote = _two_bar_vote(bars, phrase_scores, phrase_fps)
        if vote:
            return (4 if vote > 0 else 0), round(abs(vote), 3)
    if len(bars) < 5 or not mono.size or np.max(np.abs(mono)) < 1e-5:
        return 0, 0.0
    # Log RMS at short intervals, averaged per bar. A single loud drum
    # should not outweigh an entire chorus. Discard very short partial bars.
    hop = max(1, round(0.025 * sr))
    frames = mono[:len(mono) // hop * hop].reshape(-1, hop)
    rms = np.sqrt(np.mean(frames ** 2, axis=1))
    # Put the partition just before the attack. Centering it on the
    # model tick can give half the kick to the previous bar.
    edges = np.maximum(0, np.rint((bars - 0.060) * sr / hop).astype(int))
    bar = round(float(np.median(np.diff(edges))))
    if bar <= 0:
        return 0, 0.0
    jumps: list[list[float]] = [[], []]
    for i, t in enumerate(edges):
        before = rms[max(0, edges[i - 1] if i else t - bar):t]
        after = rms[t:edges[i + 1] if i + 1 < len(edges) else t + bar]
        if min(len(before), len(after)) < 0.4 * bar:
            continue
        jump = np.log((after.mean() + 1e-5) / (before.mean() + 1e-5))
        jumps[i % 2].append(float(np.clip(jump, 0, 1)))
    if min(map(len, jumps)) < 2:
        return 0, 0.0
    a, b = map(np.mean, jumps)
    diff = float(b - a)
    if abs(diff) < 0.08:
        return 0, 0.0
    return (4 if diff > 0 else 0), round(abs(diff), 3)
