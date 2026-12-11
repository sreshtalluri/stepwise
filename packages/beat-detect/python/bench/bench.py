"""Beat / downbeat / count-1 benchmark: N models x a labelled set -> CSV + markdown.

    python bench/bench.py --ours MEDIA_DIR [--extra-labels X.json] \
        [--gtzan ANN_DIR AUDIO_DIR] [--ballroom ANN_DIR AUDIO_DIR] [--per-genre 10] \
        [--models ours,bt-final0,...] --out OUT_DIR

Runs on CPU. Never commit audio or results with user media in them; OUT_DIR
and the cache belong in a scratch folder. See docs/research/downbeat-bench.md.

Sets
- ours: evaluation/labels/count_one.json (+ --extra-labels, same shape) and
  MEDIA_DIR/<clip>.mp4. The owner labelled count 1 on a constant grid
  (count_one_s, spc), so reference beats are that grid and reference
  downbeats every 4th beat from count 1. ponytail: a constant grid is wrong
  on drifting clips (solo-07 125->130 BPM, tiktok-44s two tempos); beat F
  there understates every model. Per-beat labels would fix it.
- gtzan / ballroom: `<time> <bar position>` .beats files (GTZAN-rhythm,
  CPJKU BallroomAnnotations). No 8-count labels, so count-1-of-8 is blank.

Models (MODELS below): name -> fn(wav_path) -> {"beats", "downbeats",
optionally "count_one", "bpm", "segments"}. Add one by adding a function.
"count_one" defaults to the production rule: the first downbeat at or after
the first beat. Results are cached per (model, file) in --cache.

Metrics: mir_eval beat F / CMLt / AMLt, downbeat F (70 ms, no 5 s trim:
dance clips count from the start), tempo Acc1 (4%) / Acc2 (x2, x1/2, x3,
x1/3) and the error class, plus ours: bar_ok (count 1 on a reference
downbeat, 70 ms), eight_ok (on count 1 of the 8, i.e. not the 5),
offset_ms (median signed est - ref beat offset).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.insert(0, str(HERE.parent))  # beat_detect
TOL = 0.07


# ---------------------------------------------------------------- scoring (pure numpy)

def tempo_class(est_bpm: float, ref_bpm: float) -> str:
    """'ok' within 4%, else the nearest of the usual confusions, else 'other'."""
    if not (est_bpm > 0 and ref_bpm > 0):
        return "none"
    for name, r in (("ok", 1), ("double", 2), ("half", 0.5), ("4:3", 4 / 3), ("3:4", 0.75),
                    ("triple", 3), ("third", 1 / 3), ("3:2", 1.5), ("2:3", 2 / 3)):
        if abs(est_bpm / (ref_bpm * r) - 1) <= 0.04:
            return name
    return "other"


def phase_hit(count_one: float, ref_one: float, spc: float, period: int) -> bool:
    """count_one lands on ref_one moved by whole `period`-beat spans, within 70 ms."""
    n = round((count_one - ref_one) / spc)
    return n % period == 0 and abs(count_one - (ref_one + n * spc)) <= TOL


def median_offset_ms(est: np.ndarray, ref: np.ndarray) -> float:
    """Median signed (est - ref) for each ref beat with an est beat within half a beat."""
    if len(est) == 0 or len(ref) < 2:
        return float("nan")
    half = np.median(np.diff(ref)) / 2
    d = est[np.abs(est[None, :] - ref[:, None]).argmin(1)] - ref
    d = d[np.abs(d) < half]
    return float(np.median(d) * 1000) if len(d) else float("nan")


def bpm_of(beats: np.ndarray) -> float:
    return 60 / float(np.median(np.diff(beats))) if len(beats) > 2 else 0.0


def score(item: dict, est: dict) -> dict:
    import mir_eval

    ref_b, ref_d = item["beats"], item["downbeats"]
    est_b = np.asarray(est["beats"], float)
    est_d = np.asarray(est["downbeats"], float)
    _, cmlt, _, amlt = mir_eval.beat.continuity(ref_b, est_b) if len(est_b) > 1 else (0, 0, 0, 0)
    ref_bpm = bpm_of(ref_b)
    est_bpm = est.get("bpm") or bpm_of(est_b)
    tc = tempo_class(est_bpm, ref_bpm)
    one = est.get("count_one")
    if one is None:
        after = est_d[est_d >= (est_b[0] - TOL)] if len(est_b) else est_d
        one = float(after[0]) if len(after) else None
    spc = 60 / ref_bpm if ref_bpm else 0
    if one is None or not spc:
        bar_ok, eight_ok = 0.0, (0.0 if item.get("count_one") is not None else float("nan"))
    else:
        bar_ok = float(np.min(np.abs(ref_d - one)) <= TOL) if len(ref_d) else 0.0
        eight_ok = float(phase_hit(one, item["count_one"], spc, 8)) if item.get("count_one") is not None else float("nan")
    return {
        "beat_f": mir_eval.beat.f_measure(ref_b, est_b, TOL),
        "downbeat_f": mir_eval.beat.f_measure(ref_d, est_d, TOL),
        "cmlt": cmlt, "amlt": amlt,
        "ref_bpm": round(ref_bpm, 1), "est_bpm": round(est_bpm, 1),
        "tempo_acc1": float(tc == "ok"),
        "tempo_acc2": float(tc in ("ok", "double", "half", "triple", "third")),
        "tempo_class": tc,
        "bar_ok": bar_ok, "eight_ok": eight_ok,
        "offset_ms": round(median_offset_ms(est_b, ref_b), 1),
        "count_one_est": None if one is None else round(one, 3),
    }


# ---------------------------------------------------------------- sets

def wav_of(src: Path, cache: Path) -> Path:
    """Mono 44.1 kHz wav via the pinned imageio-ffmpeg (production's decoder)."""
    import imageio_ffmpeg

    out = cache / "wav" / (hashlib.sha1(str(src.resolve()).encode()).hexdigest()[:16] + ".wav")
    if not out.exists():
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-v", "error", "-i", str(src), "-vn",
                        "-ac", "1", "-ar", "44100", str(out)], check=True)
    return out


def duration(wav: Path) -> float:
    import soundfile as sf

    return sf.info(str(wav)).duration


def load_ours(media: Path, extra: list[Path], cache: Path) -> list[dict]:
    labels = json.loads((ROOT / "evaluation/labels/count_one.json").read_text())["labels"]
    for x in extra:
        labels += json.loads(x.read_text())["labels"]
    items = []
    for lb in labels:
        src = media / f"{lb['clip']}.mp4"
        if not src.exists():
            print(f"skip {lb['clip']}: no {src}", file=sys.stderr)
            continue
        wav = wav_of(src, cache)
        spc, one, end = lb["spc"], lb["count_one_s"], duration(wav)
        beats = one + spc * np.arange(-int(one / spc), int((end - one) / spc) + 1)
        n0 = -int(one / spc)
        downbeats = beats[(np.arange(len(beats)) + n0) % 4 == 0]
        items.append({"set": "ours", "name": lb["clip"], "group": lb.get("group", "ours"), "wav": wav,
                      "beats": beats, "downbeats": downbeats, "count_one": one})
    return items


def load_beats_files(set_name: str, ann: Path, audio: Path, per_group: int, cache: Path) -> list[dict]:
    """GTZAN-rhythm / Ballroom: annotation `<stem>.beats` lines `time barpos`;
    audio found by stem anywhere under `audio`. Group = genre / dance style."""
    by_stem = {p.stem.lower().replace(".", "_"): p for p in audio.rglob("*") if p.suffix.lower() in (".wav", ".au", ".mp3", ".flac")}
    groups: dict[str, list] = defaultdict(list)
    for a in sorted(ann.rglob("*.beats")):
        stem = a.stem.lower().removeprefix("gtzan_").replace(".", "_")
        src = by_stem.get(stem)
        if src is None:
            continue
        rows = np.loadtxt(a, ndmin=2)
        if rows.shape[1] < 2 or len(rows) < 8:
            continue
        group = src.parent.name if set_name == "ballroom" else stem.split("_")[0]
        if len(groups[group]) < per_group:
            groups[group].append((a.stem, src, rows))
    items = []
    for group, rs in groups.items():
        for stem, src, rows in rs:
            items.append({"set": set_name, "name": stem, "group": group, "wav": wav_of(src, cache),
                          "beats": rows[:, 0], "downbeats": rows[rows[:, 1] == 1, 0], "count_one": None})
    return items


# ---------------------------------------------------------------- models

@lru_cache(maxsize=None)
def _bt_frames(ckpt: str):
    from beat_this.inference import Audio2Frames

    return Audio2Frames(ckpt, device="cpu")


@lru_cache(maxsize=None)
def _bt_post(kind: str):
    from beat_this.model.postprocessor import Postprocessor

    if kind == "minimal":
        return Postprocessor("minimal")
    p = Postprocessor("dbn")
    if kind == "dbn70":  # the dance-practice tempo band propose.py already assumes
        from madmom.features.downbeats import DBNDownBeatTrackingProcessor

        p.dbn = DBNDownBeatTrackingProcessor(beats_per_bar=[3, 4], min_bpm=70.0, max_bpm=180.0,
                                             fps=50, transition_lambda=100)
    return p


def _load(wav: Path, sr: int = 22050) -> np.ndarray:
    import librosa

    return librosa.load(str(wav), sr=sr, mono=True)[0]


def beat_this(ckpt: str, post: str):
    def run(wav: Path) -> dict:
        beat, down = _bt_frames(ckpt)(_load(wav), 22050)
        b, d = _bt_post(post)(beat, down)
        return {"beats": b, "downbeats": d}
    return run


def ours_impl(wav: Path, downbeat_variant: str | None = None) -> dict:
    """propose.py: one constant grid, downbeats every 4 counts from count 1.
    `downbeat_variant` selects which checkpoints feed `_count_one`'s bar-phase
    vote (propose.py's `_DOWNBEAT_VARIANTS`); None uses propose.py's own
    default, so `ours` always tracks production, whatever that is."""
    from beat_detect.propose import propose_grid

    kwargs = {} if downbeat_variant is None else {"downbeat_variant": downbeat_variant}
    g = propose_grid(wav, **kwargs)
    end = duration(wav)
    k = np.arange(-int(g.count_one_s / g.seconds_per_count), int((end - g.count_one_s) / g.seconds_per_count) + 1)
    beats = g.count_one_s + g.seconds_per_count * k
    return {"beats": beats, "downbeats": beats[k % 4 == 0], "count_one": g.count_one_s, "bpm": g.bpm,
            "alternates": [a.label for a in g.alternates]}


def ours(wav: Path) -> dict:
    return ours_impl(wav)


def madmom_dbn(wav: Path) -> dict:
    """madmom RNN + DBN downbeats. Models CC BY-NC-SA: a baseline, never shipped."""
    from madmom.features.downbeats import DBNDownBeatTrackingProcessor, RNNDownBeatProcessor

    out = DBNDownBeatTrackingProcessor(beats_per_bar=[3, 4], fps=100)(RNNDownBeatProcessor()(str(wav)))
    return {"beats": out[:, 0], "downbeats": out[out[:, 1] == 1, 0]}


_ALLIN1 = """
import json, sys, allin1
r = allin1.analyze(sys.argv[1], device="cpu", keep_byproducts=False)
json.dump({"beats": r.beats, "downbeats": r.downbeats, "bpm": r.bpm,
           "segments": [[s.start, s.end, s.label] for s in r.segments]}, open(sys.argv[2], "w"))
"""


def allin1(wav: Path) -> dict:
    """All-In-One in its own interpreter (NATTEN/demucs stack): $ALLIN1_PYTHON."""
    py = os.environ.get("ALLIN1_PYTHON")
    if not py:
        raise RuntimeError("set ALLIN1_PYTHON to an interpreter with allin1 installed")
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "r.json"
        subprocess.run([py, "-c", _ALLIN1, str(wav), str(out)], check=True, cwd=tmp,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return json.loads(out.read_text())


def pick_eight(beats: np.ndarray, one: float, spc: float, wav: Path, boundaries=()) -> float:
    """1 vs 5: of the two 2-bar phases (count 1, or count 1 + one bar), the one
    where more section boundaries (+-half a beat) and bigger energy jumps land.
    Energy jump at t: log RMS over the next bar minus over the previous bar."""
    import librosa

    y = _load(wav)
    rms = librosa.feature.rms(y=y, hop_length=512)[0]
    ft = librosa.frames_to_time(np.arange(len(rms)), sr=22050, hop_length=512)
    bar = 4 * spc
    end = ft[-1] if len(ft) else 0

    def jump(t):
        a, b = rms[(ft >= t - bar) & (ft < t)], rms[(ft >= t) & (ft < t + bar)]
        return float(np.log(b.mean() + 1e-6) - np.log(a.mean() + 1e-6)) if len(a) and len(b) else 0.0

    scores = []
    for shift in (0, bar):
        ts = np.arange(one + shift - 8 * spc * int((one + shift) / (8 * spc)), end, 8 * spc)
        seg = sum(np.min(np.abs(ts - s)) <= spc / 2 for s in boundaries if 0 < s < end)
        scores.append(seg + np.mean([max(0.0, jump(t)) for t in ts]) if len(ts) else seg)
    return one + bar * int(np.argmax(scores))


def ours_energy8(wav: Path) -> dict:
    r = ours(wav)
    r["count_one"] = pick_eight(r["beats"], r["count_one"], 60 / r["bpm"], wav)
    return r


def ours_allin1seg(wav: Path) -> dict:
    r, seg = ours(wav), cached("allin1", allin1, wav)
    r["count_one"] = pick_eight(r["beats"], r["count_one"], 60 / r["bpm"], wav, [s[0] for s in seg["segments"]])
    return r


def allin1_sections(wav: Path) -> dict:
    """allin1's own beats; count 1 = its first downbeat, moved a bar if its
    section boundaries (+ energy) say the eight starts there."""
    r = dict(cached("allin1", allin1, wav))
    d = np.asarray(r["downbeats"])
    if len(d) and len(r["beats"]) > 2:
        spc = float(np.median(np.diff(r["beats"])))
        r["count_one"] = pick_eight(np.asarray(r["beats"]), float(d[0]), spc, wav, [s[0] for s in r["segments"]])
    return r


MODELS = {"ours": ours, "ours+energy8": ours_energy8, "ours+allin1seg": ours_allin1seg,
          "madmom-dbn": madmom_dbn, "allin1": lambda w: cached("allin1", allin1, w),
          "allin1+sections": allin1_sections}
for _c in ("final0", "final1", "final2", "small0", "small1", "small2"):
    MODELS[f"bt-{_c}"] = beat_this(_c, "minimal")
    MODELS[f"bt-{_c}-dbn"] = beat_this(_c, "dbn")
    MODELS[f"bt-{_c}-dbn70"] = beat_this(_c, "dbn70")
# Ensemble variants for `ours`: same grid, more checkpoints feeding
# `_count_one`'s downbeat-score average. Keep in sync with propose.py's
# `_DOWNBEAT_VARIANTS` (every key, so one of these is always a named alias of
# "ours" -- whichever is currently the default there -- which is intentional).
# One name = one `--models` value, so a rerun of a given variant on the
# owner's 11 clips is one command: see docs/research/downbeat-bench.md.
for _v in ("final0+small0", "final2+small2", "final0+final2+small0+small2", "all6"):
    MODELS[f"ours-{_v}"] = (lambda v: lambda w: ours_impl(w, v))(_v)

CACHE: Path | None = None


def cached(name: str, fn, wav: Path) -> dict:
    """Model output per (name, wav) as JSON, so slow models run once."""
    f = CACHE / "est" / name / (wav.stem + ".json")
    if f.exists():
        return json.loads(f.read_text())
    r = fn(wav)
    r = {k: (np.asarray(v).tolist() if k in ("beats", "downbeats") else v) for k, v in r.items()}
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(r))
    return r


# ---------------------------------------------------------------- report

METRICS = ["beat_f", "downbeat_f", "cmlt", "amlt", "tempo_acc1", "tempo_acc2", "bar_ok", "eight_ok", "offset_ms"]


def _mean(rows, k):
    v = [r[k] for r in rows if isinstance(r[k], (int, float)) and not np.isnan(r[k])]
    if k == "offset_ms":
        return f"{np.median(np.abs(v)):.0f}" if v else ""
    return f"{np.mean(v):.2f}" if v else ""


def report(rows: list[dict], out: Path) -> None:
    with open(out / "results.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    models = list(dict.fromkeys(r["model"] for r in rows))
    lines = ["# Beat / downbeat benchmark", "",
             "Means per model (offset_ms: median of |per-clip median offset|). bar_ok: count 1 on a "
             "reference downbeat; eight_ok: on count 1 of the 8 (ours only).", ""]
    for s in dict.fromkeys(r["set"] for r in rows):
        sub = [r for r in rows if r["set"] == s]
        n = len({r["name"] for r in sub})
        lines += [f"## {s} ({n} clips): overall", "", "| model | " + " | ".join(METRICS) + " | tempo errors |",
                  "|---" * (len(METRICS) + 2) + "|"]
        for m in models:
            mr = [r for r in sub if r["model"] == m]
            if not mr:
                continue
            errs = ", ".join(f"{k} {v}" for k, v in sorted(_count(r["tempo_class"] for r in mr).items()) if k != "ok")
            lines.append(f"| {m} | " + " | ".join(_mean(mr, k) for k in METRICS) + f" | {errs} |")
        groups = list(dict.fromkeys(r["group"] for r in sub))
        if len(groups) > 1:
            for k in ("downbeat_f", "bar_ok", "tempo_acc1"):
                lines += ["", f"### {s}: {k} by group", "", "| model | " + " | ".join(groups) + " |",
                          "|---" * (len(groups) + 1) + "|"]
                for m in models:
                    lines.append(f"| {m} | " + " | ".join(
                        _mean([r for r in sub if r["model"] == m and r["group"] == g], k) for g in groups) + " |")
        if n <= 40:  # per-clip grid: where each model goes wrong
            names = list(dict.fromkeys(r["name"] for r in sub))
            lines += ["", f"### {s}: per clip", "",
                      "Cell: tempo class, count 1 (`1✓` right, `5✗` right bar but the 5, `bar✗` not on a "
                      "downbeat, `bar✓` no 8-count label), downbeat F.", "",
                      "| model | " + " | ".join(names) + " |", "|---" * (len(names) + 1) + "|"]
            for m in models:
                cell = {r["name"]: r for r in sub if r["model"] == m}
                lines.append(f"| {m} | " + " | ".join(_cell(cell.get(x)) for x in names) + " |")
        lines.append("")
    (out / "report.md").write_text("\n".join(lines))


def _count(xs):
    c = defaultdict(int)
    for x in xs:
        c[x] += 1
    return c


def _cell(r):
    if r is None:
        return ""
    if not r["bar_ok"]:
        one = "bar✗"
    elif isinstance(r["eight_ok"], float) and np.isnan(r["eight_ok"]):
        one = "bar✓"
    else:
        one = "1✓" if r["eight_ok"] else "5✗"
    return f"{r['tempo_class']} {one} {r['downbeat_f']:.2f}"


def main() -> None:
    global CACHE
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ours", type=Path, help="dir of <clip>.mp4 for evaluation/labels/count_one.json")
    ap.add_argument("--extra-labels", type=Path, nargs="*", default=[])
    ap.add_argument("--gtzan", type=Path, nargs=2, metavar=("ANN", "AUDIO"))
    ap.add_argument("--ballroom", type=Path, nargs=2, metavar=("ANN", "AUDIO"))
    ap.add_argument("--per-genre", type=int, default=10)
    ap.add_argument("--models", default=",".join(MODELS))
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--cache", type=Path, help="default OUT/cache")
    a = ap.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    CACHE = a.cache or a.out / "cache"
    items = load_ours(a.ours, a.extra_labels, CACHE) if a.ours else []
    if a.gtzan:
        items += load_beats_files("gtzan", *a.gtzan, a.per_genre, CACHE)
    if a.ballroom:
        items += load_beats_files("ballroom", *a.ballroom, a.per_genre, CACHE)
    rows = []
    for m in a.models.split(","):
        for it in items:
            try:
                est = cached(m, MODELS[m], it["wav"])
            except Exception as e:  # one broken model/clip should not sink the run
                print(f"{m} {it['name']}: {e!r}", file=sys.stderr)
                continue
            rows.append({"model": m, "set": it["set"], "group": it["group"], "name": it["name"], **score(it, est)})
        print(f"done {m}", file=sys.stderr)
    report(rows, a.out)
    print(a.out / "report.md")


if __name__ == "__main__":
    main()
