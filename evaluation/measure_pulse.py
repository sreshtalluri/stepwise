"""Score complete playback clocks against MIDI, including changing tempo.

From packages/beat-detect/python, with a local copy of BabySlakh
(https://zenodo.org/records/4603844, CC BY 4.0, Manilow et al.):

    uv run --with mido python ../../../evaluation/measure_pulse.py /path/to/babyslakh_16k

Or with the 40 eval_session performances in Google's Groove MIDI Dataset v1.0.0
(https://magenta.withgoogle.com/datasets/groove, Google LLC, CC BY 4.0):

    uv run --with mido python ../../../evaluation/measure_pulse.py /path/to/groove --dataset groove

Use --dataset groove-other for the remaining test-set 4/4 beats with audio
and a duration of at least 20 seconds. These two groups are disjoint.

Reads WAV and MIDI pairs in place. Does not download, save or publish audio.
MIDI supplies metrical positions, with no labels for which bar a dancer would
call count 1 of an eight.
"""
from __future__ import annotations

import argparse
import csv
from pathlib import Path

import librosa
import mido
import numpy as np
import soundfile

from beat_detect import fit_evidence, get_detector
from beat_detect.evaluate import playback


def pairs(directory: Path, dataset: str):
    if dataset == "babyslakh":
        for path in sorted(directory.glob("Track*/all_src.mid")):
            yield path, path.with_name("mix.wav")
        return
    with (directory / "info.csv").open(newline="", encoding="utf-8") as f:
        names = {
            row["midi_filename"] for row in csv.DictReader(f)
            if row["split"] == "test" and row["beat_type"] == "beat"
            and row["time_signature"] == "4-4" and row["audio_filename"]
            and float(row["duration"]) >= 20
            and row["session"].endswith("/eval_session") == (dataset == "groove")
        }
    for path in sorted(directory.glob("drummer*/*/*.mid")):
        if path.relative_to(directory).as_posix() in names:
            yield path, path.with_suffix(".wav")


def references(directory: Path, dataset: str = "babyslakh"):
    # Require a constant tempo and an explicit 4/4 meter from the first tick.
    for path, mix in pairs(directory, dataset):
        if not mix.is_file():
            continue
        tick, meters, tempos = 0, set(), set()
        for event in mido.MidiFile(path).merged_track:
            tick += event.time
            if event.type == "time_signature":
                meters.add((tick, event.numerator, event.denominator))
            if event.type == "set_tempo":
                tempos.add((tick, event.tempo))
        if meters != {(0, 4, 4)} or len(tempos) != 1:
            continue
        t, tempo = tempos.pop()
        if t == 0:
            yield mix, tempo / 1e6


def excerpt(mix: Path, period: float, fraction: float, amount: float):
    source = soundfile.info(mix)
    offset = round(source.frames * fraction) / source.samplerate
    y, sr = librosa.load(mix, sr=22050, offset=offset, duration=24)
    t = np.arange(len(y)) / sr
    # A smooth ramp from 1 - amount to 1 + amount. Both endpoints stay fixed.
    u = (1 - amount) * t + amount * t * t / t[-1]
    audio = np.interp(u, t, y).astype("float32") if amount else y
    n = np.arange(np.ceil(offset / period), np.floor((offset + t[-1]) / period) + 1)
    ref = np.interp(n * period - offset, u, t)
    return audio, sr, (ref, ref[n % 4 == 0])


def matches(ref, est):
    """One-to-one chronological matches within 70 ms."""
    i = j = hits = 0
    while i < len(ref) and j < len(est):
        if abs(ref[i] - est[j]) <= .070:
            i, j, hits = i + 1, j + 1, hits + 1
        elif ref[i] < est[j]:
            i += 1
        else:
            j += 1
    return hits, len(ref), len(est)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--model")
    parser.add_argument("--dataset", choices=("babyslakh", "groove", "groove-other"), default="babyslakh")
    args = parser.parse_args()
    files = list(references(args.directory, args.dataset))
    expected = {"groove": 40, "groove-other": 25}.get(args.dataset)
    groove = expected is not None
    if groove and len(files) != expected:
        parser.error(f"Expected all {expected} {args.dataset} pairs from Groove v1.0.0, found {len(files)}")
    if not files:
        parser.error("No eligible mixes")
    detector = get_detector(args.model)
    print(detector.info)
    # Groove performances are shorter. Take one native-speed cut per
    # performance to avoid counting heavily overlapping excerpts as trials.
    windows = ((.18, 0),) if groove else ((.18, -.04), (.40, .06), (.63, .10))
    for ramp in ((False,) if groove else (False, True)):
        scores = []
        offsets = []
        tempos = 0
        for mix, period in files:
            for fraction, amount in windows:
                audio, sr, ref = excerpt(mix, period, fraction, amount if ramp else 0)
                grid = fit_evidence(audio, sr, detector.detect(audio, sr))
                est = playback(grid, len(audio) / sr)
                scores.append([matches(a, b) for a, b in zip(ref, est)])
                tempos += int(bool(grid.confidence) and abs(grid.bpm * period / 60 - 1) <= .04)
                if len(est[0]):
                    offsets.extend(np.abs(ref[0][:, None] - est[0]).min(axis=1))
        print(f"{len(files)} recordings, {'ramped' if ramp else 'steady'}, tempo {tempos}/{len(scores)}")
        for name, (hits, n_ref, n_est) in zip(("beat", "bar"), np.sum(scores, axis=0)):
            print(f"  {name} F1 {2 * hits / (n_ref + n_est):.3f} ({hits} matches, {n_ref} reference, {n_est} estimated)")
        if offsets:
            print(f"  median distance to nearest tick {1000 * np.median(offsets):.1f} ms")


if __name__ == "__main__":
    main()
