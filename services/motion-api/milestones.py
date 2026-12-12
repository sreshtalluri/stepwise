"""Early results a job can show before it succeeds (the flow redesign).

Two things the processing screen uses to make the wait useful:

1. `counts_milestone(grid)`: the beat proposal, trimmed to what the screen
   needs to draw the count strip on the raw video. It becomes JobStatus
   `milestones.counts` (job-status.schema.json). A PROPOSAL, same as the
   lesson's; the screen does not present it as more than that.

2. `build_detections(...)`: `{clip_id}.detections.json`, the detector's 2D pass,
   drawn over the learner's own clip while the 3D is still being built. It is
   the raw RTMO+ByteTrack output that already exists after process_clip's pass
   1 and was until now kept only inside the final npz. Nothing here is
   estimated: these are the detector's own keypoints, so drawing them makes no
   §7h claim beyond "this is what the detector saw in this frame".

   Shape (every coordinate normalised to [0, 1] against the frame):

       {"fps": 5.0, "width": 720, "height": 1280, "times": [t0, t1, ...],
        "dancers": [{"id": 3, "points": [frame, ...]}]}

   where each `frame` is null (the dancer was not detected in that sample) or a
   list of 17 COCO keypoints, each [x, y] or null when the detector's own score
   for it was below MIN_SCORE. Only active dancers are kept. Optional routines group
   dancers by trajectory, with a lead and a list of member ids. The lead
   might have a 3D mesh. Each member has their own actual 2D points.

3. Legacy `build_extras(...)` (no longer published for new lessons): `{clip_id}.extras.json.gz`, everyone pass 1 kept as a
   real body who is NOT a main dancer (tools/dancer_select.py: a crowd, a
   passer-by, the opponent waiting his turn). Pipeline-internal, read by
   nothing yet: it is what a later "show more people" needs to reconstruct one
   extra without detecting again -- the npz that holds every detection is
   deleted after export. Every frame, in pixels, exactly as pass 2 gets them:

       {"fps": 15.0, "width": 720, "height": 1280,
        "extras": [{"id": 345, "frames": [i, ...], "boxes": [[x1, y1, x2, y2], ...],
                    "keypoints": [[[x, y, score], ... 17], ...],
                    "thumb": {"time": t, "box": [x1, y1, x2, y2]}}]}

   `thumb` is the frame where the extra's box is biggest, box in [0, 1], for
   a picker tile. Removal deletes the file with the rest of the lesson
   (retention.clip_artifact_paths).

Plain python, no numpy, so both api.py and the GPU worker import it and it is
unit-testable anywhere.
"""
from __future__ import annotations

MIN_SCORE = 0.3
TARGET_FPS = 5.0


def counts_milestone(grid: dict | None) -> dict | None:
    """beat_detect.ProposedGrid (as a dict) -> JobStatus milestones.counts."""
    if not grid or not grid.get("seconds_per_count", 0) > 0:
        return None
    return {
        "bpm": round(float(grid["bpm"]), 2),
        "count_one_s": round(float(grid["count_one_s"]), 4),
        "seconds_per_count": round(float(grid["seconds_per_count"]), 5),
        "confidence": round(float(grid.get("confidence") or 0.0), 3),
        **{k: grid[k] for k in ("count_one_confidence", "phrase_contrast") if grid.get(k) is not None},
        **({"beat_times_s": grid["beat_times_s"]} if grid.get("beat_times_s") else {}),
    }


def build_detections(sample_times_s, raw_detections, confident_track_ids,
                     frame_width: int, frame_height: int, target_fps: float = TARGET_FPS,
                     *, routines: list[dict] | None = None) -> dict:
    times = [float(t) for t in sample_times_s]
    src_fps = (len(times) - 1) / max(1e-6, times[-1] - times[0]) if len(times) > 1 else target_fps
    step = max(1, round(src_fps / target_fps))
    idx = list(range(0, len(times), step))
    w, h = max(1, frame_width), max(1, frame_height)
    ids = sorted(int(t) for t in confident_track_ids)
    dancers = {tid: [] for tid in ids}

    for i in idx:
        det = raw_detections[i]
        by_id = {int(tid): det["keypoints"][n] for n, tid in enumerate(list(det["track_ids"]))}
        for tid in ids:
            kp = by_id.get(tid)
            dancers[tid].append(None if kp is None else [
                [round(float(p[0]) / w, 3), round(float(p[1]) / h, 3)]
                if len(p) < 3 or float(p[2]) >= MIN_SCORE else None
                for p in kp
            ])

    return {
        "fps": round(src_fps / step, 3),
        "width": frame_width,
        "height": frame_height,
        "times": [round(times[i], 3) for i in idx],
        "dancers": [{"id": tid, "points": dancers[tid]} for tid in ids],
        **({"routines": routines} if routines is not None else {}),
    }


def build_extras(sample_times_s, raw_detections, extra_track_ids,
                 frame_width: int, frame_height: int) -> dict:
    times = [float(t) for t in sample_times_s]
    fps = (len(times) - 1) / max(1e-6, times[-1] - times[0]) if len(times) > 1 else 0.0
    w, h = max(1, frame_width), max(1, frame_height)
    extras = {int(t): {"id": int(t), "frames": [], "boxes": [], "keypoints": []} for t in extra_track_ids}
    for i, det in enumerate(raw_detections):
        for n, tid in enumerate(list(det["track_ids"])):
            e = extras.get(int(tid))
            if e is None:
                continue
            e["frames"].append(i)
            e["boxes"].append([round(float(v), 1) for v in det["boxes"][n]])
            e["keypoints"].append([[round(float(p[0]), 1), round(float(p[1]), 1), round(float(p[2]), 2)]
                                   for p in det["keypoints"][n]])
    out = []
    for e in extras.values():
        if not e["frames"]:
            continue
        x1, y1, x2, y2 = max(e["boxes"], key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
        i = e["frames"][e["boxes"].index([x1, y1, x2, y2])]
        e["thumb"] = {"time": round(times[i], 3),
                      "box": [round(x1 / w, 3), round(y1 / h, 3), round(x2 / w, 3), round(y2 / h, 3)]}
        out.append(e)
    return {"fps": round(fps, 3), "width": frame_width, "height": frame_height, "extras": out}
