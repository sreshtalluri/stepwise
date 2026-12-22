"""Compare installed detectors on a directory of permissioned clips.

Run from packages/beat-detect/python with
    python -m beat_detect.evaluate ~/.stepwise-clips --model beat-this --model beat-this-small
The same available recordings are used for each detector. Exclude copies.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from .detectors import get_detector
from .propose import ProposedGrid, decode_audio, fit_evidence


def playback(grid: ProposedGrid, duration: float):
    """Mirror navigation's timeOfCount, including pickups and extrapolation."""
    if not grid.confidence:
        return np.array([]), np.array([])
    one = grid.playback_count_one_s
    beats = np.array(grid.beat_times_s)
    width = grid.seconds_per_count
    if len(beats) >= 2:
        width = min(width, np.min(np.diff(beats)))
    span = int(np.ceil((duration + abs(one)) / width)) + 2
    index = np.arange(-span, span + 1)
    if len(beats) >= 2:
        i = int(np.clip(np.searchsorted(beats, one) - 1, 0, len(beats) - 2))
        floating = i + (one - beats[i]) / (beats[i + 1] - beats[i]) + index
        j = np.clip(np.floor(floating).astype(int), 0, len(beats) - 2)
        times = beats[j] + (beats[j + 1] - beats[j]) * (floating - j)
    else:
        times = one + index * grid.seconds_per_count
    inside = (times >= 0) & (times < duration)
    return times[inside], times[inside & (index % 4 == 0)]


def score(label: dict, one: float, bpm: float) -> dict:
    """Phase uses the reference clock, so choosing another tempo cannot hide a miss."""
    period = float(label["spc"])
    beats_off = round((one - label["count_one_s"]) / period)
    ms = 1000 * (one - label["count_one_s"] - beats_off * period)
    tempo = abs(bpm * period / 60 - 1) <= 0.04
    aligned = tempo and abs(ms) <= 70
    return {"tempo": tempo, "bar": aligned and beats_off % 4 == 0,
            "eight": aligned and beats_off % 8 == 0, "offset_ms": round(ms, 1)}


def compare(label: dict, result: ProposedGrid) -> dict:
    """Show precisely which clock was scored and preserve all disagreements.

    'raw' may be a tap, a selection on the old grid or missing entirely.
    Keep it distinct from the snapped target and from hardware latency.
    """
    played = result.playback_count_one_s
    raw = label.get("raw")
    return {
        "clip": label["clip"], "method": label.get("method"), "bpm": result.bpm,
        "nominal_s": result.count_one_s, "playback_s": played,
        "bar_confidence": result.count_one_confidence, "phrase_contrast": result.phrase_contrast,
        "nominal": score(label, result.count_one_s, result.bpm),
        "playback": score(label, played, result.bpm),
        "raw": score({**label, "count_one_s": raw}, played, result.bpm)
        if isinstance(raw, (float, int)) and np.isfinite(raw) else None,
    }


def summarize(rows: list[dict], key: str) -> dict:
    samples = [r[key] for r in rows if r.get(key)]
    summary = {"n": len(samples)}
    if samples:
        for k in ("tempo", "bar", "eight"):
            summary[k] = sum(int(r[k]) for r in samples)
        summary["median_abs_ms"] = round(float(np.median([abs(r["offset_ms"]) for r in samples])), 2)
    return summary


def cuts(label: dict, mono: np.ndarray, sr: int):
    """Start just before each count of the first labelled eight.

    Always use the reference clock. Negative reference times preserve
    phase without rounding a partial opening bar to a whole one.
    """
    for i in range(8):
        start = round((label["count_one_s"] + (i - .27) * label["spc"]) * sr)
        audio = mono[start:] if start >= 0 else np.pad(mono, (-start, 0))
        if len(audio) < sr * label["spc"] * 8:
            continue
        shifted = {**label, "count_one_s": label["count_one_s"] - start / sr}
        if isinstance(label.get("raw"), (float, int)):
            shifted["raw"] = label["raw"] - start / sr
        yield i + 1, shifted, audio


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--labels", type=Path,
                        default=Path(__file__).resolve().parents[4] / "evaluation/labels/count_one.json")
    parser.add_argument("--model", action="append")
    parser.add_argument("--cuts", action="store_true",
                        help="Also test eight different starts per recording. Report separately.")
    parser.add_argument("--output", type=Path, help="Save the per-clip comparisons for a local audit")
    args = parser.parse_args()
    labels = json.loads(args.labels.read_text())["labels"]
    files = {p.stem: p for p in args.directory.iterdir() if p.suffix.lower() in
             {".mp4", ".mov", ".wav", ".mp3", ".m4a", ".webm", ".flac"}}
    sample = [row for row in labels if row["clip"] in files and row.get("method") != "copied"]
    if not sample:
        parser.error("No labelled clips in this directory")
    print(f"{len(sample)} non-copy recordings available out of {len(labels)} labels")
    print("Nominal and playback use snapped reference labels. Raw may include manual option selections.")
    reports = []
    for model in args.model or [None]:
        detector = get_detector(model)
        print(f"\n{detector.info.name} {detector.info.version}")
        rows, variants = [], []
        for label in sample:
            y, sr = decode_audio(files[label["clip"]])
            result = fit_evidence(y, sr, detector.detect(y, sr), model=detector.info)
            row = compare(label, result)
            rows.append(row)
            print(f"{label['clip']:20s} {row['bpm']:6.2f} bpm  1 at {row['nominal_s']:.3f}s"
                  f" -> {row['playback_s']:.3f}s playback  {row['playback']}")
            if args.cuts:
                for count, ref, audio in cuts(label, y, sr):
                    grid = fit_evidence(audio, sr, detector.detect(audio, sr), model=detector.info)
                    variants.append({**compare(ref, grid), "starts_on": count})
        totals = {k: summarize(rows, k) for k in ("nominal", "playback", "raw")}
        for k, v in totals.items():
            if v["n"]:
                print(f"  {k:9s}  " + "  ".join(f"{m} {v[m]}/{v['n']}" for m in ("tempo", "bar", "eight"))
                      + f"  median absolute offset {v['median_abs_ms']:.2f} ms")
        report = {"model": vars(detector.info), "rows": rows, "totals": totals}
        if args.cuts:
            cut_totals = summarize(variants, "playback")
            print("  Recut playback (related samples)", cut_totals)
            report.update(cuts=variants, cut_totals=cut_totals)
        reports.append(report)
    if args.output:
        args.output.write_text(json.dumps(reports, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
