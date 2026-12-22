# Not part of upstream Fast-SAM-3D-Body -- see PROVENANCE.md.
"""Find active performers after track hygiene, before 3D reconstruction.

Box-relative keypoint travel discounts pans and zooms. Compare more than
one interval so that a repeating move cannot look still just because the
lag equals its period. Use sustained bursts as well as median motion so
that trading solos or pausing for the other part can still qualify.
"""
from __future__ import annotations

import numpy as np

KPT_FLOOR = 0.5
KPT_MIN_SCORE = 0.3
STILL_MOTION = 0.07
# Budget for *distinct routine* meshes. All active tracks remain in the
# video and detector data. No limit on the number of people in the input.
MAX_MESHES = 6


def _sustained_activity(f, rel, good, fps, pairs):
    # COCO shoulder/elbow/wrist and hip/knee/ankle vectors. Direction changes
    # discount common translations and scale changes from camera or box jitter.
    roots = [5, 6, 11, 12]
    ends = [[7, 9], [8, 10], [13, 15], [14, 16]]
    vectors = rel[:, ends] - rel[:, roots, None]
    lengths = np.linalg.norm(vectors, axis=-1)
    directions = vectors / np.maximum(lengths[..., None], 1e-6)
    reliable = good[:, ends] & good[:, roots, None]
    window = max(1, round(3 * fps))
    best = 0.0
    for i, dest in pairs:
        valid = good[i] & good[dest]
        count = valid.sum(axis=1)
        delta = np.minimum(0.6, np.linalg.norm(rel[dest] - rel[i], axis=-1))
        motion = 2 * np.where(valid, delta, 0).sum(axis=1) / np.maximum(count, 1)
        # Weight angular changes by limb length so short projected segments
        # cannot turn small keypoint errors into large apparent movements.
        turning = np.linalg.norm(directions[dest] - directions[i], axis=-1)
        moved = ((turning * np.minimum(lengths[dest], lengths[i]) >= 0.025)
                 & reliable[i] & reliable[dest])
        active = ((moved.any(axis=-1).sum(axis=1) >= 2) & (count >= 8)
                  & (motion >= STILL_MOTION))
        times = f[i[active]]
        # Count observations against wall-clock frames, including missed poses.
        # Allow pauses, but require activity throughout most of the window.
        start = np.arange(len(times))
        stop = np.searchsorted(times, times + window)
        supported = ((stop - start >= 0.7 * window)
                     & (times[stop - 1] - times[start] >= 2.5 * fps))
        totals = np.r_[0.0, np.cumsum(motion[active])]
        if supported.any():
            means = (totals[stop[supported]] - totals[start[supported]]) / (stop - start)[supported]
            best = max(best, float(means.max()))
    return best


def _activity(f, rel, good, fps, confident):
    observations = []
    pairs = []
    for duration in (0.30, 0.50):
        lag = max(1, round(duration * fps))
        j = np.searchsorted(f, f + lag)
        i = np.flatnonzero(j < len(f))
        i = i[f[j[i]] == f[i] + lag]
        dest = j[i]
        pairs.append((i, dest))
        ok = good[i] & good[dest]
        valid = ok.sum(axis=1)
        delta = np.minimum(0.6, np.linalg.norm(rel[dest] - rel[i], axis=-1))
        d = np.where(ok, delta, 0).sum(axis=1) / np.maximum(valid, 1)
        # Shorter lags have a higher jitter floor. Compare displacement in
        # half-second units for a common stationary threshold.
        observations.append(d[valid >= 4] * 2.0)
    motion = np.concatenate(observations)
    if not motion.size:
        return 0.0
    overall = float(max(np.median(motion), 0.65 * np.quantile(motion, 0.80)))
    if overall < STILL_MOTION and rel.shape[1] >= 17:
        return max(overall, _sustained_activity(f, rel, confident, fps, pairs))
    return overall


def track_features(raw_detections: list, track_ids, fps: float, frame_w: float) -> dict[int, dict]:
    rows: dict[int, list] = {int(t): [] for t in track_ids}
    for i, det in enumerate(raw_detections):
        for box, kps, tid in zip(det["boxes"], det["keypoints"], det["track_ids"]):
            if tid in rows:
                rows[tid].append((i, box, kps))
    n = max(1, len(raw_detections))
    w = max(1, frame_w)
    out = {}
    for tid, r in rows.items():
        if not r:
            continue
        f = np.array([x[0] for x in r])
        b = np.stack([x[1] for x in r])
        k = np.stack([x[2] for x in r])
        h = np.maximum(1e-6, b[:, 3] - b[:, 1])
        c = (b[:, :2] + b[:, 2:4]) / 2
        rel = (k[:, :, :2] - c[:, None]) / h[:, None, None]
        conf = k[:, :, 2] if k.shape[-1] >= 3 else np.ones(k.shape[:2])
        ok = (conf >= KPT_MIN_SCORE) & np.isfinite(rel).all(axis=-1)
        # A passing track travels nearly linearly from edge to edge, often
        # in just a few seconds. Dancers switching positions tend to return.
        x = c[:, 0] / w
        traverse = (len(x) > 3 and abs(x[-1] - x[0]) > 0.65
                    and abs(np.corrcoef(x, f)[0, 1]) > 0.97)
        out[tid] = {
            "frames": len(f),
            "presence": len(f) / n,
            "height": float(np.median(h)),
            "centrality": float(np.median(1 - np.abs(x - 0.5) * 2)),
            "motion": _activity(f, rel, ok, fps, ok & (conf >= KPT_FLOOR)),
            "kpt": float(np.median(conf.mean(1))),
            "passing": bool(traverse),
        }
    return out


def select_dancers(raw_detections: list, track_ids, fps: float, frame_w: float,
                   max_main: int | None = None) -> tuple[list[int], list[int], list[dict]]:
    """Return active ids, excluded ids and decisions in representative order."""
    feats = track_features(raw_detections, track_ids, fps, frame_w)
    tallest = max([1, *(x["height"] for x in feats.values() if x["kpt"] >= KPT_FLOOR)])
    for x in feats.values():
        size = x["height"] / tallest
        # Saturate motion for expressive dancers. Visibility, body size and
        # tracking quality matter more for instruction than raw speed.
        x["score"] = (x["presence"] * size * x["kpt"]
                      * min(1, x["motion"] / 0.125) * (0.65 + 0.35 * x["centrality"]))
    order = sorted(feats, key=lambda t: (-feats[t]["score"], t))
    main, extra, decisions = [], [], []
    for tid in order:
        x = feats[tid]
        size = x["height"] / tallest
        # Presence helps choose a lead, but three seconds of clear,
        # sustained dancing can be an entire part in a long recording.
        foreground_part = (x["frames"] >= 3 * fps and size >= 0.65 and
                           x["kpt"] >= 0.8 and x["motion"] >= 0.11)
        why = None
        if x["kpt"] < KPT_FLOOR or not np.isfinite(x["score"]):
            why = "low_confidence"
        elif x["motion"] < STILL_MOTION:
            why = "not_dancing"
        elif x["passing"] and (x["presence"] < 0.65 or x["motion"] < 0.12):
            why = "passing"
        elif (x["frames"] < min(len(raw_detections) * 0.5, 1.25 * fps)
              or (x["presence"] < 0.25 and x["kpt"] < 0.8)
              or (size < 0.55 and x["motion"] < 0.115)):
            why = "background"
        elif main and x["score"] < 0.19 * feats[main[0]]["score"] and not foreground_part:
            why = "background"
        elif max_main is not None and len(main) >= max_main:
            why = "over_cap"
        (extra if why else main).append(tid)
        decisions.append({"track": tid, "action": "extra" if why else "main", "reason": why,
                          **{k: round(v, 3) if isinstance(v, float) else v for k, v in x.items()}})
    return sorted(main), sorted(extra), decisions
