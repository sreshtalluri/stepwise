"""Automatic beat/downbeat *proposal* for a clip's audio.

This is a proposal generator, not a decider (docs/OPEN-DECISIONS.md A5,
docs/DESIGN.md honesty rules). It never claims to know count 1 or the tempo —
it guesses, scores its own confidence, and flags the classic half/double-time
ambiguity so a UI (built later, not here) can let a human overrule it.
`packages/navigation/src/core.ts`'s `gridFromTaps()` is the manual path this
feeds a *starting point* for; manual tap-in always wins.

Beats: Beat This! (`beat-this`, MIT code and weights), CPU, final0. Count 1:
the bar phase in final0's and small0's averaged downbeat probabilities; bass onsets
break a split vote when the evidence is strong. See README.
"""

from __future__ import annotations

import os
import subprocess
import tempfile
from dataclasses import dataclass, field

from pathlib import Path

import imageio_ffmpeg
import librosa
import numpy as np

from .detectors import Detector, Evidence, ModelInfo, get_detector
from .timing import phrase_choice, tempo_map

_AUDIO_EXTS = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac"}

# Typical dance-practice tempo band. Outside this range, half/double-time
# confusion is the most likely explanation (per A5), not a genuinely fast/slow track.
_PLAUSIBLE_BPM = (70, 180)


@dataclass
class TempoAlternate:
    """A half-time / double-time reading of the same beat grid.

    Any beat tracker (Beat This! included) can lock onto 2x or 0.5x the tempo
    a human would tap. `secondsPerCount` is the SAME anchor grid
    re-hypothesized at a different subdivision — not a different countOneS.
    """

    label: str  # "double-time" | "half-time" | "4:3" | "3:4"
    seconds_per_count: float
    bpm: float


@dataclass
class CountOneAlternate:
    """Another beat that could be count 1, on the same grid.

    `shift_counts` is how far it sits from the proposal's count 1 (-1 = one
    count earlier). `confidence` is the share of the music's low-band accent
    that falls on this beat-of-the-bar -- how hard the track leans on it, NOT a
    probability that the dancer counts from it (solo-02's truth has the weaker
    accent). Ordered best guess first (see _count_one), so a UI's "try another
    1" can walk them.
    """

    count_one_s: float
    shift_counts: int
    confidence: float


@dataclass
class ProposedGrid:
    """A *guess*, shaped to slot into `LessonStructure["grid"]`
    (`{countOneS, secondsPerCount, countTotal}`) — see `to_grid()`.

    Never present this as ground truth. `confidence` is the whole point of
    this module per the honesty boundary (DESIGN.md §7h): a wrong guess
    presented confidently is worse than an honest low score.
    """

    count_one_s: float
    seconds_per_count: float
    count_total: int | None  # None if no clip_duration_s was supplied
    confidence: float  # 0..1, trust in the GRID (tempo + beat spacing), not in which beat is 1
    bpm: float
    alternates: list[TempoAlternate] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    count_one_alternates: list[CountOneAlternate] = field(default_factory=list)
    # 0..1, trust in WHICH beat is count 1 (the bar phase). < 0.5: a guess. See _count_one.
    count_one_confidence: float = 0.0
    # Bar confidence above deliberately does not claim to resolve 1 vs 5.
    phrase_contrast: float = 0.0
    beat_times_s: list[float] = field(default_factory=list)
    model: ModelInfo | None = None

    @property
    def playback_count_one_s(self) -> float:
        """Match apps/web/lib/structure.ts, including equidistant pulses.

        Keep the nominal fit in exported documents for old readers and
        the count-total invariant. Actual practice follows a local clock.
        """
        anchor = self.count_one_s
        times = self.beat_times_s
        if (len(times) < 2 or len(times) > 4096 or not np.isfinite(times).all()
                or (np.diff(times) < 0.04).any()):
            return anchor
        nearest = min(times, key=lambda b: (abs(b - anchor), -b))
        return nearest if abs(nearest - anchor) < self.seconds_per_count / 2 else anchor

    def to_grid(self) -> dict:
        """`{countOneS, secondsPerCount, countTotal}` — exact `CountGrid`
        shape from `packages/navigation/src/core.ts`. Raises if `count_total`
        is unknown (caller never supplied the clip's end time)."""
        if self.count_total is None:
            raise ValueError("count_total is unknown; pass clip_duration_s to propose_grid()")
        return {
            "countOneS": self.playback_count_one_s,
            "secondsPerCount": self.seconds_per_count,
            "countTotal": self.count_total,
            **({"beatTimesS": self.beat_times_s} if self.beat_times_s else {}),
        }


def _extract_audio(source: Path) -> Path:
    """Extract mono 22.05kHz audio from a video via ffmpeg. Returns a temp wav path.

    The ffmpeg is imageio-ffmpeg's pinned static build (7.x), never the system
    one. TikTok audio is HE-AAC with an edit list trimming the encoder
    priming; Debian bookworm's ffmpeg 5.1 (what `apt install ffmpeg` gave the
    Modal beat image) trims it twice, so the whole track -- and count 1 --
    came out 115 ms early on solo-02 (1.789 s on Modal vs 1.905 s locally).
    """
    fd, path = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    tmp = Path(path)
    try:
        subprocess.run(
            [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-v", "error", "-i", str(source),
             "-vn", "-ac", "1", "-ar", "22050", str(tmp)],
            check=True, timeout=120,
        )
        return tmp
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _fit_grid(beats: np.ndarray, unit: float | None = None) -> tuple[float, float, np.ndarray, np.ndarray]:
    """(seconds_per_count, phase_s, idx, keep): the least-squares constant grid
    `phase_s + seconds_per_count * idx` through the model's beats `beats[keep]`.

    `idx` is each kept beat's count number, stepped by the gap rounded to
    `unit` (default: the median gap) so a beat the model skipped does not
    shift every later count. propose_grid passes half the median when the
    model tracked half-time.

    A spurious extra beat between two real ones (job 614b: one 0.30 s from its
    neighbour at 98 BPM) splits one gap into two counts and pushes every later
    beat a count off the line, so the fit is a compromise and counts sit up to
    ~75 ms off (p90). Beats more than a quarter count off the fitted grid are
    dropped and the grid refit, up to three times, never dropping more than
    half. This is the nominal tempo. timing.tempo_map keeps reliable local
    variations for the metronome, loops and count display.
    """
    keep = np.ones(len(beats), bool)
    for attempt in range(4):
        b = beats[keep]
        gaps = np.diff(b)
        steps = np.maximum(1, np.round(gaps / (unit or np.median(gaps)))).astype(int)
        idx = np.concatenate([[0], np.cumsum(steps)])
        spc, phase = np.polyfit(idx, b, 1)
        off = np.abs(b - (phase + spc * idx)) > 0.25 * spc
        # Continuous acceleration can put the first and last beats far
        # from a straight line. When the local intervals agree, retain
        # them before outlier rejection can discard an entire pickup.
        if attempt == 0 and off.any() and tempo_map(b, spc, phase) is not None:
            return float(spc), float(phase), idx, keep
        if attempt == 3 or not off.any() or (~keep).sum() + off.sum() > len(beats) / 2:
            return float(spc), float(phase), idx, keep
        keep[np.flatnonzero(keep)[off]] = False
    raise AssertionError("unreachable")


def _beat_accents(y: np.ndarray, sr: int, beats: np.ndarray) -> np.ndarray:
    """Low-band (<150 Hz, kick) onset strength at each beat, +-50 ms. Tests
    replace this with values recorded from the real clips, alongside the detector evidence."""
    hop = 256
    S = np.abs(librosa.stft(y, hop_length=hop))
    low = librosa.onset.onset_strength(
        S=librosa.amplitude_to_db(S[librosa.fft_frequencies(sr=sr) < 150]), sr=sr, hop_length=hop)
    ft = librosa.frames_to_time(np.arange(len(low)), sr=sr, hop_length=hop)
    return np.array([low[(ft > b - 0.05) & (ft < b + 0.05)].max(initial=0.0) for b in beats])


def _bar_scores(probs: np.ndarray, times: np.ndarray, idx: np.ndarray, fps: float = 50) -> np.ndarray:
    """(models, 4): per model, the mean over each beat-of-the-bar (idx mod 4)
    of its peak downbeat probability within +-40 ms of the count."""
    radius = max(0.04 * fps, 0.51)
    at = np.stack([probs[:, max(0, int(np.floor(t * fps - radius)) + 1):int(np.ceil(t * fps + radius))]
                   .max(axis=1, initial=0.0) for t in times], axis=1)
    return _phase_means(at, idx)


def _phase_means(values: np.ndarray, idx: np.ndarray) -> np.ndarray:
    return np.stack([values[:, idx % 4 == i].mean(axis=1) if (idx % 4 == i).any()
                     else np.zeros(len(values)) for i in range(4)], axis=1)


def _count_one(y: np.ndarray, sr: int, beats: np.ndarray, idx: np.ndarray, evidence: Evidence,
               spc: float, phase_s: float) -> tuple[float, float, list[CountOneAlternate]]:
    """Infer the bar first. Never override a consensus with a loud kick.

    A split vote is weak even if one head is very sure. Break it only when
    BOTH mean and median bass onsets prefer a supported phase by a clear
    margin across several bars. This guards against a single bass drop.
    """
    if len(beats) < 8:
        return float(beats[0]) if len(beats) else phase_s, 0.0, []
    if evidence.downbeat_scores is None:
        # A detector that reports event times only. Missing events give no vote.
        events = np.array([float((np.abs(evidence.downbeats - t) < 0.07).any()) for t in beats])
        soft = _phase_means(events[None, :], idx)
    else:
        soft = _bar_scores(evidence.downbeat_scores, beats, idx, evidence.fps)
    mean = soft.mean(0)
    k = int(np.argmax(mean))
    phase_confidence = float(mean[k] - np.sort(mean)[-2])
    accent = _beat_accents(y, sr, beats)
    scores = _phase_means(accent[None, :], idx)[0]
    votes = [int(np.argmax(row)) for row in soft if row.max() > 0.3]
    if len(set(votes)) > 1:
        phase_confidence = min(phase_confidence, 0.49)
        winner = int(scores.argmax())
        if winner in votes and winner != k and votes.count(winner) >= votes.count(k):
            a, b = accent[idx % 4 == winner], accent[idx % 4 == k]
            if (min(len(a), len(b)) >= 4 and scores[winner] > 1.2 * scores[k]
                    and np.median(a) > 1.2 * np.median(b)):
                k = winner
    other = next((p for p in votes if p != k), None)
    share = scores / scores.sum() if scores.sum() > 0 else np.full(4, 0.25)
    # idx starts at 0 on the first beat heard, so count 1 is grid count k.
    rest = sorted((i for i in range(4) if i != k), key=lambda i: (i != other, -share[i]))
    alternates = [CountOneAlternate(float(phase_s + spc * i), i - k, round(float(share[i]), 3)) for i in rest]
    return float(phase_s + spc * k), round(phase_confidence, 3), alternates


def _onset_acf(y: np.ndarray, sr: int, lags_s: list[float]) -> np.ndarray:
    """Onset-strength autocorrelation (1 at lag 0) at each lag, best of +-1 frame."""
    hop = 256
    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    e = env - env.mean()
    ac = np.correlate(e, e, "full")[len(e) - 1:]
    if not ac[0] > 0:
        return np.zeros(len(lags_s))
    ac = ac / ac[0]
    lag = [int(round(s * sr / hop)) for s in lags_s]
    return np.array([ac[max(0, n - 1):n + 2].max(initial=0.0) for n in lag])


def _count_total(count_one_s: float, seconds_per_count: float, clip_duration_s: float) -> int:
    """Mirrors `normalizeStructure`'s countTotal formula in core.ts exactly."""
    return max(1, int(np.floor((clip_duration_s - count_one_s) / seconds_per_count)) + 1)


def decode_audio(source: str | Path) -> tuple[np.ndarray, int]:
    """Decode clips identically in production, replay and cut tests."""
    source = Path(source)
    audio_path = source if source.suffix.lower() in _AUDIO_EXTS else _extract_audio(source)
    try:
        return librosa.load(str(audio_path), sr=22050, mono=True)
    finally:
        if audio_path != source:
            audio_path.unlink(missing_ok=True)


def propose_grid(source: str | Path, *, clip_duration_s: float | None = None,
                 detector: Detector | None = None) -> ProposedGrid:
    """Propose a beat grid for a clip. `source` may be a video (audio is
    extracted via ffmpeg) or an audio file directly. `clip_duration_s`, if
    given, fills in `count_total`; without it the field is left None (same
    reasoning as `endS` in core.ts — the caller owns the clip's true end)."""
    y, sr = decode_audio(source)
    detector = detector if detector is not None else get_detector()
    return fit_evidence(y, sr, detector.detect(y, sr), clip_duration_s=clip_duration_s, model=detector.info)


def fit_evidence(y: np.ndarray, sr: int, evidence: Evidence, *,
                 clip_duration_s: float | None = None, model: ModelInfo | None = None) -> ProposedGrid:
    """Common fitting path for all models, including offline replay."""
    evidence.validate(len(y) / sr)
    warnings: list[str] = []
    count_one_alternates: list[CountOneAlternate] = []
    beat_times, downbeat_times = evidence.beats, evidence.downbeats
    phrase_contrast = 0.0
    timed: list[float] = []

    if len(beat_times) < 4:
        warnings.append(f"only {len(beat_times)} beats detected; grid is a low-confidence guess")
        seconds_per_count = float(np.median(np.diff(beat_times))) if len(beat_times) > 1 else 0.5
        count_one_s = float(beat_times[0]) if len(beat_times) else 0.0
        confidence = 0.0
        count_one_confidence = 0.0
    else:
        median_gap = float(np.median(np.diff(beat_times)))
        bar_beats = float(np.median(np.diff(downbeat_times))) / median_gap if len(downbeat_times) > 2 else 4.0
        if 60.0 / median_gap < _PLAUSIBLE_BPM[0] and round(bar_beats) == 2:
            # Beat This! tracked half-time: slow beats AND its own bars only 2
            # of them long, i.e. a 4/4 bar heard as two beats (the 2026-10-06
            # TikTok: beats 0.97 s apart, a few real 0.48 s ones, downbeats
            # 1.94 s apart = ~124 BPM). A genuinely slow song keeps 4-beat
            # bars and is left alone. Count in half gaps, then score count 1
            # on the full grid: the model's beats only sit on every other count.
            seconds_per_count, phase_s, idx, keep = _fit_grid(beat_times, median_gap / 2)
            count_idx = np.arange(int(idx[-1]) + 1)
            count_times = phase_s + seconds_per_count * count_idx
            warnings.append("the beat tracker heard half-time; counts were doubled")
        else:
            seconds_per_count, phase_s, idx, keep = _fit_grid(beat_times)
            count_idx, count_times = idx, beat_times[keep]
        count_one_s, count_one_confidence, count_one_alternates = _count_one(
            y, sr, count_times, count_idx, evidence, seconds_per_count, phase_s)
        mapping = tempo_map(beat_times, seconds_per_count, phase_s, evidence.supporting_beats)
        if mapping is not None:
            timed = mapping.tolist()
        if len(count_times) >= 8:
            k = int(round((count_one_s - phase_s) / seconds_per_count))
            pulses = mapping if mapping is not None else phase_s + seconds_per_count * np.arange(idx[-1] + 1)
            shift, phrase_contrast = phrase_choice(y, sr, pulses[k:], evidence.phrase_starts,
                                                   evidence.phrase_scores, evidence.phrase_fps)
            if shift:
                count_one_s += shift * seconds_per_count
                for alternate in count_one_alternates:
                    alternate.shift_counts -= shift
            if mapping is not None and k + shift < len(mapping):
                # A strong tempo change can move the fitted line past an
                # adjacent beat, or outside the clip. Preserve which beat
                # was selected when the viewer snaps to the local clock.
                anchor = float(mapping[k + shift])
                if count_one_s < 0 or abs(anchor - count_one_s) >= .4 * seconds_per_count:
                    count_one_s = anchor
                    for alternate in count_one_alternates:
                        alternate.count_one_s = float(mapping[k + shift + alternate.shift_counts])
        if count_one_confidence < 0.5:
            warnings.append("the beat models disagree on which beat starts the bar; count 1 is a weak guess")
        # Regularity: tight, evenly-spaced intervals -> high confidence.
        # Coefficient of variation of 0 -> confidence 1; >=0.5 -> confidence 0.
        intervals = np.diff(beat_times[keep]) / np.diff(idx)
        cv = float(np.std(intervals) / np.mean(intervals)) if np.mean(intervals) > 0 else 1.0
        regularity = max(0.0, 1.0 - cv / 0.5)
        # Penalize very short beat counts (little evidence).
        coverage = min(1.0, len(beat_times) / 8)
        confidence = round(regularity * coverage, 3)
    # A beat a few ms before the clip is a pickup. Move to the same
    # phase inside the clip instead of moving the whole grid by a beat.
    if count_one_s < 0 and abs(count_one_s) < 0.04:
        count_one_s = 0.0
    elif count_one_s < 0:
        count_one_s += 8 * seconds_per_count
        for alternate in count_one_alternates:
            alternate.shift_counts -= 8
    bpm = 60.0 / seconds_per_count

    alternates = [
        TempoAlternate("double-time", seconds_per_count / 2, bpm * 2),
        TempoAlternate("half-time", seconds_per_count * 2, bpm / 2),
    ]
    # 4:3 is out of the x2 / /2 alternates' reach: job 614b's onsets repeat as
    # strongly every 0.75 count (130 BPM) as every count (98). Offer it when
    # the onset autocorrelation there is within 10% of the chosen tempo's.
    ac = _onset_acf(y, sr, [seconds_per_count, seconds_per_count * 0.75, seconds_per_count * 4 / 3])
    for label, ratio, r in (("4:3", 0.75, ac[1]), ("3:4", 4 / 3, ac[2])):
        if ac[0] > 0 and r >= 0.9 * ac[0]:
            alternates.append(TempoAlternate(label, seconds_per_count * ratio, bpm / ratio))

    if not (_PLAUSIBLE_BPM[0] <= bpm <= _PLAUSIBLE_BPM[1]):
        warnings.append(
            f"tempo {bpm:.0f} BPM is outside the typical {_PLAUSIBLE_BPM[0]}-{_PLAUSIBLE_BPM[1]} dance-practice "
            "range; half/double-time confusion is the likely explanation (see alternates)"
        )
        confidence = min(confidence, 0.4)

    count_total = _count_total(count_one_s, seconds_per_count, clip_duration_s) if clip_duration_s else None

    return ProposedGrid(
        count_one_s=count_one_s,
        seconds_per_count=seconds_per_count,
        count_total=count_total,
        confidence=confidence,
        bpm=bpm,
        alternates=alternates,
        warnings=warnings,
        count_one_alternates=count_one_alternates,
        count_one_confidence=count_one_confidence,
        beat_times_s=timed,
        phrase_contrast=phrase_contrast,
        model=model,
    )
