"""Review optional timing examples locally. Pass one or more exported JSON files."""
from __future__ import annotations

import argparse
from bisect import bisect_right
from collections import Counter
from dataclasses import dataclass
import json
import math
from pathlib import Path
import sys


TIME_TOLERANCE = 0.070
TEMPO_TOLERANCE = 0.02


@dataclass(frozen=True)
class Grid:
    count_one_s: float
    seconds_per_count: float
    beat_times_s: tuple[float, ...] = ()

    def beat_index(self, time: float) -> float:
        times = self.beat_times_s
        if not times:
            return (time - self.count_one_s) / self.seconds_per_count
        index = max(0, min(bisect_right(times, time) - 1, len(times) - 2))
        return index + (time - times[index]) / (times[index + 1] - times[index])

    def beat_time(self, index: float) -> float:
        times = self.beat_times_s
        if not times:
            return self.count_one_s + index * self.seconds_per_count
        left = max(0, min(math.floor(index), len(times) - 2))
        return times[left] + (times[left + 1] - times[left]) * (index - left)


@dataclass(frozen=True)
class Review:
    phase: str
    shift_beats: int | None = None
    error_s: float | None = None
    tempo: str | None = None
    tempo_change: float | None = None

    @property
    def offbeat(self) -> bool:
        return self.error_s is not None and abs(self.error_s) > TIME_TOLERANCE + 1e-9


def number(value: object) -> float:
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("Expected a finite number")
    return float(value)


def grid(value: object, duration: float) -> Grid:
    if not isinstance(value, dict) or set(value) not in (
        {"count_one_s", "seconds_per_count"},
        {"count_one_s", "seconds_per_count", "beat_times_s"},
    ):
        raise ValueError("Invalid timing grid")
    one = number(value["count_one_s"])
    period = number(value["seconds_per_count"])
    if not 0 <= one < duration or not 0.04 <= period <= 60:
        raise ValueError("Timing grid outside permitted range")
    beats = ()
    if "beat_times_s" in value:
        times = value["beat_times_s"]
        if not isinstance(times, list) or not 2 <= len(times) <= 4096:
            raise ValueError("Invalid beat times")
        beats = tuple(number(time) for time in times)
        if beats[0] < -60 or beats[-1] > duration + 60:
            raise ValueError("Beat map outside permitted range")
        if any(not math.isfinite(b - a) or b - a < 0.04 for a, b in zip(beats, beats[1:])):
            raise ValueError("Beat times must increase by at least 40 ms")
    return Grid(one, period, beats)


def review(value: object) -> Review:
    if not isinstance(value, dict) or set(value) != {"format", "duration_s", "suggested", "corrected"}:
        raise ValueError("Invalid timing example")
    if value["format"] != "stepwise.timing.v1":
        raise ValueError("Unsupported format")
    duration = number(value["duration_s"])
    if not 0 < duration <= 24 * 60 * 60:
        raise ValueError("Invalid duration")
    corrected = grid(value["corrected"], duration)
    if value["suggested"] is None:
        return Review("no suggestion")
    suggested = grid(value["suggested"], duration)

    anchor = suggested.beat_index(suggested.count_one_s)
    delta = suggested.beat_index(corrected.count_one_s) - anchor
    nearest = math.floor(delta + 0.5)
    shift = nearest % 8
    residual = corrected.count_one_s - suggested.beat_time(anchor + nearest)
    if not math.isfinite(residual):
        raise ValueError("Invalid beat interpolation")
    phase = {0: "same phase", 4: "1/5 swap"}.get(shift, "other phase shift")

    # Tempo is reciprocal to seconds per count. Compare in BPM units.
    ratio = suggested.seconds_per_count / corrected.seconds_per_count
    change = ratio - 1
    if abs(change) <= TEMPO_TOLERANCE + 1e-9:
        tempo = "within 2%"
    elif abs(ratio / 0.5 - 1) <= TEMPO_TOLERANCE + 1e-9:
        tempo = "half tempo"
    elif abs(ratio / 2 - 1) <= TEMPO_TOLERANCE + 1e-9:
        tempo = "double tempo"
    else:
        tempo = "other tempo change"
    return Review(phase, shift, residual, tempo, change)


def unique_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("examples", nargs="+", type=Path, metavar="JSON")
    args = parser.parse_args(argv)
    results = []
    for index, path in enumerate(args.examples, 1):
        try:
            value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
            results.append(review(value))
        except (OSError, UnicodeError, ValueError, OverflowError, RecursionError):
            print(f"Example {index}: invalid or unreadable timing example", file=sys.stderr)
            return 1

    for index, result in enumerate(results, 1):
        if result.shift_beats is None:
            print(f"Example {index}: no suggestion")
            continue
        timing = "offbeat" if result.offbeat else "within 70 ms"
        print(f"Example {index}: {result.phase} (+{result.shift_beats} beats modulo 8), "
              f"{timing} ({result.error_s * 1000:+.1f} ms), "
              f"{result.tempo} ({result.tempo_change * 100:+.1f}% BPM)")

    phases = Counter(result.phase for result in results)
    tempos = Counter(result.tempo for result in results if result.tempo is not None)
    compared = len(results) - phases["no suggestion"]
    print(f"Summary: {len(results)} examples, {compared} compared, {phases['no suggestion']} without suggestion")
    print(f"Phase: {phases['same phase']} same, {phases['1/5 swap']} 1/5 swaps, "
          f"{phases['other phase shift']} other shifts")
    print(f"Timing: {sum(result.offbeat for result in results)}/{compared} offbeat (>70 ms)")
    print(f"Tempo: {compared - tempos['within 2%']}/{compared} changed (>2%), "
          f"{tempos['half tempo']} half, {tempos['double tempo']} double, "
          f"{tempos['other tempo change']} other")
    return 0


if __name__ == "__main__":
    sys.exit(main())
