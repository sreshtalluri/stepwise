"""Compare synchronized trajectories before spending GPU time on a mesh.

A shared beat is not a shared routine. Require agreement on the directions
of moving limbs, the poses along the way, and the motion over time. If the
dancers never really share the frame, keep both choices. Only joint signals
are used. No appearance or face embeddings are computed.
"""

from __future__ import annotations

import numpy as np

# COCO directed bones. The two sides stay distinct even when a camera pans,
# dancers exchange places, or their sizes differ.
_BONES = np.array(((5, 7), (6, 8), (7, 9), (8, 10), (11, 13),
                   (12, 14), (13, 15), (14, 16), (11, 5), (12, 6)))
_START, _END = _BONES.T
_MIN_SCORE = 0.4


def _features(raw, ids):
    wanted = set(ids)
    # Sample once per frame, no per-pair scan through the detector output.
    tracks = {t: np.full((len(raw), 17, 3), np.nan, np.float32) for t in ids}
    for i, d in enumerate(raw):
        for t, k in zip(d["track_ids"], d["keypoints"]):
            if t in wanted:
                point = tracks[t][i]
                point[:, :2] = k[:, :2]
                point[:, 2] = k[:, 2] if k.shape[1] > 2 else 1
    for t, k in tracks.items():
        v = k[:, _END, :2] - k[:, _START, :2]
        good = (k[:, _END, 2] >= _MIN_SCORE) & (k[:, _START, 2] >= _MIN_SCORE)
        v[~good] = np.nan
        torsos = np.linalg.norm(v[:, -2:], axis=-1)[good[:, -2:]]
        if len(torsos) < 5:
            continue
        height = np.median(torsos)
        if height < 4:
            continue
        v /= height
        # Occlusion can put a wrist on the next person. A single corrupt
        # frame should not determine whether two dances match.
        v[np.linalg.norm(v, axis=-1) > 1.8] = np.nan
        yield t, v


def _agreement(a, b):
    """Twice shared power / total power, by frame and bone. Missing = no vote."""
    ok = np.isfinite(a[..., 0] + b[..., 0])
    a = np.where(ok[..., None], a, 0.0)
    b = np.where(ok[..., None], b, 0.0)
    return (2 * np.sum(a * b, axis=-1), np.sum(a * a + b * b, axis=-1))


def _matches(a, b, fps):
    lag = max(1, round(fps * 0.33))
    valid = np.isfinite(a[..., 0] + b[..., 0])
    visible = valid.sum(axis=1) >= 4
    # A dancer joining the last chorus can be in sync for their entire
    # appearance even if the chorus is a tiny fraction of a long video.
    # Require sustained support across the shorter visible performance.
    support = min(int((np.isfinite(v[..., 0]).sum(axis=1) >= 4).sum()) for v in (a, b))
    if visible.sum() < max(6, min(2 * fps, len(a) * 0.7), 0.5 * support):
        return False
    # Reject distinctly different poses before the more costly velocity test.
    dist = np.linalg.norm(a[:, :8] - b[:, :8], axis=-1)[valid[:, :8]]
    if len(dist) < 4 * fps or np.mean(dist < 0.36) < 0.72:
        return False
    da, db = a[lag:] - a[:-lag], b[lag:] - b[:-lag]
    shared, energy = _agreement(da, db)
    total = energy.sum()
    if total < 0.12 * visible.sum() or shared.sum() < 0.50 * total:
        return False
    # A pair can do the same footwork with intentionally different arms, or
    # share a chorus and split for the verse. Check both dimensions before
    # folding. Avoid requiring correlation from nearly stationary limbs.
    for part in (slice(0, 4), slice(4, 8)):
        power = energy[:, part].sum()
        if power > total * 0.14 and shared[:, part].sum() < 0.29 * power:
            return False
    window = max(1, round(2 * fps))
    starts = np.arange(0, len(energy), window)
    power = np.add.reduceat(energy.sum(axis=1), starts)
    match = np.add.reduceat(shared.sum(axis=1), starts)
    active = power > min(total / len(starts) * 0.35, window * 0.25)
    return bool(active.any() and np.mean(match[active] > 0.28 * power[active]) >= 0.75)


def same_routine(a, b, fps):
    """A small, fixed lead or lag is allowed. Never warp a different phrase."""
    if a is None or b is None:
        return False
    if _matches(a, b, fps):
        return True
    for shift in range(1, round(0.20 * fps) + 1):
        if _matches(a[shift:], b[:-shift], fps) or _matches(a[:-shift], b[shift:], fps):
            return True
    return False


def group_routines(raw, ranked_ids, fps):
    """Greedy by visibility. Never merge through a chain of loose matches."""
    if len(ranked_ids) < 2:
        return [{"lead": int(t), "members": [int(t)]} for t in ranked_ids]
    vectors = dict(_features(raw, ranked_ids))
    groups = []
    for t in ranked_ids:
        for group in groups:
            if same_routine(vectors.get(group["lead"]), vectors.get(t), fps):
                group["members"].append(int(t))
                break
        else:
            groups.append({"lead": int(t), "members": [int(t)]})
    return groups
