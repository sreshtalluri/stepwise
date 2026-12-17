"""Run controlled crowd cases through the real detector and routine grouper.

Use local evaluation clips and a local RTMO-m checkpoint. See evaluation/README.md.
Frames stay in memory. No uploads, saved crops, derived movies or reconstruction.
The cases are constructed from existing footage, so they test specific behaviors
and cannot estimate accuracy on unseen formations or choreography.
"""
import argparse
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np


FPS = 15
N = 10 * FPS
W, H = 162, 288
VENDOR = Path(__file__).resolve().parents[1] / "services/motion-api/vendor/fast-sam-3d-body"


def frames(directory, clip):
    path = directory / (clip + ".mp4")
    if not path.is_file():
        raise FileNotFoundError(path)
    raw = subprocess.check_output([
        "ffmpeg", "-loglevel", "error", "-ss", "2", "-i", str(path), "-an",
        "-vf", f"fps={FPS},scale={W}:{H}", "-frames:v", str(N + 2),
        "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1",
    ])
    if len(raw) < W * H * 3 * (N + 2):
        raise ValueError(f"{clip} needs at least ten seconds after the cut")
    return np.frombuffer(raw, np.uint8).reshape((-1, H, W, 3))


def scene(kind, index, a, b, pair):
    if kind == "pairs":
        # Preserve the different bodies and execution of the original duet.
        return np.concatenate([pair[index + j] for j in (0, 1, 0, 1)], axis=1)
    tiles = []
    for j in range(9):
        t = index + (2 * j + 1) % 3
        if kind == "still":
            frame = b[19 + j * 8]
        elif j == 8:
            frame = b[19]
        elif kind == "split" and j >= 4:
            frame = b[t]
        else:
            frame = a[t]
        tiles.append(cv2.convertScaleAbs(frame, alpha=0.92 + 0.017 * j, beta=2 * (j % 3)))
    return np.concatenate([np.concatenate(tiles[i:i + 3], axis=1) for i in (0, 3, 6)], axis=0)


def slot(raw, track, duet):
    centers = [
        np.asarray(box[:4]).reshape(2, 2).mean(axis=0) for frame in raw
        for key, box in zip(frame["track_ids"], frame["boxes"]) if key == track
    ]
    x, y = np.median(centers, axis=0)
    return int(x // (W / 2)) + 1 if duet else int(x // W) + 3 * int(y // H) + 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clips", type=Path)
    parser.add_argument("checkpoint", type=Path)
    args = parser.parse_args()
    if not args.checkpoint.is_file():
        parser.error("Supply a local RTMO-m ONNX checkpoint")

    sys.path.insert(0, str(VENDOR))
    from tools.rtmo_detector import RTMODetector
    from tools.process_clip import CONFIDENT_MIN_FRAMES
    from tools.track_hygiene import clean_tracks
    from tools.dancer_select import select_dancers
    from tools.choreography import group_routines

    clips = [frames(args.clips, c) for c in ("solo-01", "solo-02", "group-synced-01")]
    detector = RTMODetector(onnx_model=str(args.checkpoint), device="cpu")
    everyone = list(range(1, 9))
    expected = {
        "same": [everyone],
        "split": [everyone[:4], everyone[4:]],
        "pairs": [everyone],
        "still": [],
    }
    failed = []
    for kind, reference in expected.items():
        detector.reset()
        raw = []
        for i in range(N):
            image = scene(kind, i, *clips)
            # Exercise detection on decoded pixels, including compression loss.
            ok, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 88])
            if not ok:
                raise RuntimeError("Could not encode the test frame")
            decoded = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
            raw.append(detector.run_human_detection(decoded, bbox_thr=0.1, default_to_full_image=False))
        ids, _ = clean_tracks(raw, FPS, min_frames=CONFIDENT_MIN_FRAMES)
        _, _, decisions = select_dancers(raw, ids, FPS, image.shape[1])
        ranked = [d["track"] for d in decisions if d["action"] == "main"]
        groups = group_routines(raw, ranked, FPS)
        members = sorted(sorted(slot(raw, t, kind == "pairs") for t in g["members"]) for g in groups)
        # A blank detector must never pass the negative case.
        correct = bool(ids) and members == reference
        print(f"{kind}   {len(ids)} tracks   routine membership {members}   {'PASS' if correct else 'FAIL'}")
        if not correct:
            failed.append(kind)
    if failed:
        raise SystemExit("Unexpected routine membership in " + ", ".join(failed))


if __name__ == "__main__":
    main()
