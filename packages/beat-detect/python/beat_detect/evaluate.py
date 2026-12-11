"""Compare installed detectors on a directory of permissioned clips.

Run from packages/beat-detect/python with
    python -m beat_detect.evaluate ~/.stepwise-clips --model beat-this --model beat-this-small
Never contact a media server. Missing clips do not change the denominator.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from .detectors import get_detector
from .propose import propose_grid


def score(label: dict, one: float, bpm: float) -> dict:
    """Phase uses the reference clock, so choosing another tempo cannot hide a miss."""
    period = float(label["spc"])
    beats_off = round((one - label["count_one_s"]) / period)
    ms = 1000 * (one - label["count_one_s"] - beats_off * period)
    tempo = abs(bpm * period / 60 - 1) <= 0.04
    aligned = tempo and abs(ms) <= 70
    return {"tempo": tempo, "bar": aligned and beats_off % 4 == 0,
            "eight": aligned and beats_off % 8 == 0, "offset_ms": round(ms, 1)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--labels", type=Path,
                        default=Path(__file__).resolve().parents[4] / "evaluation/labels/count_one.json")
    parser.add_argument("--model", action="append")
    args = parser.parse_args()
    labels = json.loads(args.labels.read_text())["labels"]
    files = {p.stem: p for p in args.directory.iterdir() if p.suffix.lower() in
             {".mp4", ".mov", ".wav", ".mp3", ".m4a", ".webm", ".flac"}}
    sample = [row for row in labels if row["clip"] in files and row.get("method") != "copied"]
    if not sample:
        parser.error("No labelled clips in this directory")
    print(f"{len(sample)} independently labelled clips available out of {len(labels)} labels")
    for model in args.model or [None]:
        detector = get_detector(model)
        print(f"\n{detector.info.name} {detector.info.version}")
        rows = []
        for label in sample:
            result = propose_grid(files[label["clip"]], detector=detector)
            row = score(label, result.count_one_s, result.bpm)
            rows.append(row)
            print(f"{label['clip']:20s} {result.bpm:6.2f} bpm  1 at {result.count_one_s:6.3f}s  {row}")
        print("  ".join(f"{key} {sum(r[key] for r in rows)}/{len(rows)}" for key in ("tempo", "bar", "eight")))
        print("Median absolute timing error against the reference grid",
              round(float(np.median([abs(r["offset_ms"]) for r in rows])), 2), "ms")


if __name__ == "__main__":
    main()
