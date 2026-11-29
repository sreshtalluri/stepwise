# Not part of upstream Fast-SAM-3D-Body -- see PROVENANCE.md.
"""Which of the clean tracks are the clip's MAIN dancers. Runs after
track_hygiene.clean_tracks, still in pass 1, before any GPU time.

clean_tracks answers "is this a real, lasting body?". A crowd around a battle
circle, a gym-goer walking behind a solo, the opponent waiting his turn: all
real, lasting bodies, none of them the dance. This stage answers "is this
person the dance?" with what pass 1 already has -- boxes and 2D keypoints.

Per track (measured on solo-01/02/07, group-synced-01, a dance-class video,
a street show and a battle, 2026-11-28 -- see the research note):

- motion: median speed of the keypoints RELATIVE TO THE TRACK'S OWN BOX, in
  box heights per second, over half a second. Box-relative, so a camera pan
  or zoom moves nobody. Measured: still/seated crowd 0.02-0.06, a dancer
  0.12-0.24, a battler waiting his turn 0.07-0.085, a gesturing spectator
  up to ~0.11 (left to the score: small and off-centre).
- presence: share of the clip's frames the track is seen in.
- size: median box height relative to the tallest track.
- centrality: 1 at the frame's vertical centre line, 0 at either edge.
- kpt: median keypoint confidence -- the false-positive floor.

score = presence x size x min(1, motion / best motion) x (0.5 + 0.5 centrality).
Main = score >= REL_CUT x best, up to MAX_MAIN, after the floors below. The
rest are EXTRAS: never reconstructed, but logged in performance.json and kept
in `{clip_id}.extras.json.gz` (milestones.build_extras) so a later "show more
people" can rebuild one without detecting again.

Pure numpy, unit-tested in test_dancer_select.py.
"""
from __future__ import annotations

import numpy as np

# A track whose keypoints the detector is this unsure of is not a person
# (median of the per-frame mean over 17 joints). Real dancers: 0.88-0.96.
KPT_FLOOR = 0.5
# Below this many box heights per second of box-relative keypoint motion a
# track is standing still -- unless it is one of the STILL_EXEMPT_TOP biggest,
# most present people (size x presence), who still have to clear REL_CUT.
# Measured in 60 s windows: a battler waiting his turn reads 0.069 while the
# still crowd behind him is 0.02-0.06; he is also the second-biggest person in
# frame all minute, which no spectator is. A big still spectator next to a solo
# is exempt too, and REL_CUT drops him (motion/best ~0.2, test_dancer_select).
STILL_MOTION = 0.07
STILL_EXEMPT_TOP = 2
# Main dancers score at least this share of the best-scoring track.
REL_CUT = 0.35
# Hard cap on main dancers. Anyone over it becomes an extra, not a refusal.
MAX_MAIN = 6
KPT_MIN_SCORE = 0.3
MOTION_LAG_S = 0.5


def track_features(raw_detections: list, track_ids, fps: float, frame_w: float) -> dict[int, dict]:
    want = {int(t) for t in track_ids}
    rows: dict[int, list] = {t: [] for t in want}
    for i, det in enumerate(raw_detections):
        for box, kps, tid in zip(det["boxes"], det["keypoints"], np.asarray(det["track_ids"]).tolist()):
            if int(tid) in want:
                rows[int(tid)].append((i, np.asarray(box, np.float64), np.asarray(kps, np.float64)))
    n = max(1, len(raw_detections))
    out = {}
    for tid, r in rows.items():
        if not r:
            continue
        f = np.array([x[0] for x in r])
        b = np.stack([x[1] for x in r])
        k = np.stack([x[2] for x in r])
        h = np.maximum(1e-6, b[:, 3] - b[:, 1])
        c = np.stack([(b[:, 0] + b[:, 2]) / 2, (b[:, 1] + b[:, 3]) / 2], 1)
        rel = (k[:, :, :2] - c[:, None]) / h[:, None, None]
        conf = k[:, :, 2] if k.shape[-1] >= 3 else np.ones(k.shape[:2])
        ok = conf >= KPT_MIN_SCORE
        # Displacement over MOTION_LAG_S, not frame to frame: detector jitter
        # (~1% of box height per frame) does not add up over half a second,
        # a limb does. At lag 1 frame jitter alone reads as ~0.2 /s, a still
        # crowd scored like a slow dancer.
        lag = max(1, round(MOTION_LAG_S * fps))
        at = {fi: j for j, fi in enumerate(f.tolist())}
        per = []
        for j, fi in enumerate(f.tolist()):
            j2 = at.get(fi + lag)
            if j2 is None:
                continue
            m = ok[j] & ok[j2]
            if m.sum() >= 4:
                per.append(float(np.linalg.norm(rel[j2, m] - rel[j, m], axis=1).mean()) * fps / lag)
        out[tid] = {
            "frames": len(f),
            "presence": len(f) / n,
            "height": float(np.median(h)),
            "centrality": float(np.median(1 - np.abs(c[:, 0] - frame_w / 2) / (frame_w / 2))),
            "motion": float(np.median(per)) if per else 0.0,
            "kpt": float(np.median(conf.mean(1))),
        }
    return out


def select_dancers(raw_detections: list, track_ids, fps: float, frame_w: float,
                   max_main: int = MAX_MAIN) -> tuple[list[int], list[int], list[dict]]:
    """Returns (main_ids, extra_ids, decisions). Never returns no main dancer
    when track_ids is non-empty: the best-scoring track always stays."""
    feats = track_features(raw_detections, track_ids, fps, frame_w)
    if not feats:
        return [], [], []
    tallest = max(x["height"] for x in feats.values())
    fastest = max(x["motion"] for x in feats.values()) or 1e-6
    for x in feats.values():
        x["score"] = (x["presence"] * x["height"] / tallest * min(1.0, x["motion"] / fastest)
                      * (0.5 + 0.5 * x["centrality"]))
    # Confident tracks first, so a ghost never becomes the one track that is always kept.
    order = sorted(feats, key=lambda t: (feats[t]["kpt"] < KPT_FLOOR, -feats[t]["score"]))
    best = order[0]
    big = sorted((t for t in feats if feats[t]["kpt"] >= KPT_FLOOR),
                 key=lambda t: -feats[t]["presence"] * feats[t]["height"])[:STILL_EXEMPT_TOP]
    main, extra, decisions = [], [], []
    for tid in order:
        x = feats[tid]
        why = None
        if tid == best:
            pass
        elif x["kpt"] < KPT_FLOOR:
            why = "low_confidence"
        elif x["motion"] < STILL_MOTION and tid not in big:
            why = "not_dancing"
        elif x["score"] < REL_CUT * feats[best]["score"]:
            why = "background"
        elif len(main) >= max_main:
            why = "over_cap"
        (extra if why else main).append(tid)
        decisions.append({"track": tid, "action": "extra" if why else "main", "reason": why,
                          **{k: round(v, 3) if isinstance(v, float) else v for k, v in x.items()}})
    return sorted(main), sorted(extra), decisions
