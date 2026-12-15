"""modal_app's half of "Someone missing? Show more people":
`_add_extra_track` (the GPU stage, reconstruction) and `_export_extra_and_report`
(the CPU stage's status wrapper, same shape as `_export_and_report`).

Early-exit branches only -- the actual SAM 3D Body reconstruction needs a GPU
and is not run here, same as the rest of the pipeline's GPU work. `_add_extra_track`
only imports `tools.process_clip` et al. (cv2, the vendored checkout) PAST
those branches, on purpose -- exactly so this file can exercise them with
nothing more than numpy. Fixture npz files are written directly with
`np.savez_compressed`, matching `tools.process_clip.save_clip_result`'s own
keys, rather than importing that module here too.

    python3 -m pytest test_extras_reconstruct.py -q
"""
from __future__ import annotations

import json
import sys
import types
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import modal_app  # noqa: E402

CLIP, JOB = "abc", "job_abc"


class _FakeVolume:
    """Enough of modal.Volume for `_add_extra_track`/`_export_extra_track`:
    both only ever call `.reload()`/`.commit()`, never the mount."""

    def read_file_into_fileobj(self, path, buf):
        raise FileNotFoundError(path)

    def reload(self) -> None:
        pass

    def commit(self) -> None:
        pass


@pytest.fixture(autouse=True)
def volumes(monkeypatch, tmp_path):
    monkeypatch.setattr(modal_app, "RESULTS_DIR", str(tmp_path))
    monkeypatch.setattr(modal_app, "UPLOADS_DIR", str(tmp_path))
    monkeypatch.setattr(modal_app, "results", _FakeVolume())
    monkeypatch.setattr(modal_app, "uploads", _FakeVolume())
    return tmp_path


def _status(tmp_path, track_id):
    return json.loads((tmp_path / f"{CLIP}.extras-add.json").read_text())[str(track_id)]


def _write_npz(tmp_path, confident_track_ids, raw_detections, n=2):
    """`tools.process_clip.save_clip_result`'s own keys, written directly so
    this file needs nothing past numpy -- see the module docstring."""
    np.savez_compressed(
        str(tmp_path / f"{CLIP}.npz"),
        refused=False,
        sample_times_s=np.array([i / 15 for i in range(n)]),
        per_frame=np.array([{tid: {"skel_state": [0.0] * 8} for tid in confident_track_ids} for _ in range(n)],
                           dtype=object),
        smoothed=np.array({}, dtype=object),
        raw_detections=np.array(raw_detections, dtype=object),
        confident_track_ids=np.array(confident_track_ids, dtype=np.int64),
        faces=np.zeros((1, 3), dtype=np.int64),
        elapsed_s=1.0,
        peak_vram_bytes=0,
        frame_width=100,
        frame_height=100,
        n_frames_ok=n,
        n_frames_total=n,
    )


def _det(track_ids, n=2):
    return [{"boxes": np.array([[0.0, 0.0, 10.0, 10.0]] * len(track_ids)),
             "keypoints": np.zeros((len(track_ids), 17, 3)),
             "track_ids": np.array(track_ids)} for _ in range(n)]


def test_npz_already_reaped_fails_clearly_and_does_not_dispatch(volumes, monkeypatch):
    spawned = []
    monkeypatch.setattr(modal_app, "export_extra_track_glb",
                        types.SimpleNamespace(spawn=lambda *a, **k: spawned.append(a)))

    out = modal_app._add_extra_track(CLIP, JOB, 7)
    assert out == {"added": False, "reason": "no_npz"}
    assert spawned == []
    status = _status(volumes, 7)
    assert status["state"] == "failed"
    assert status["error"] == {
        "code": "needs_reprocess",
        "message": "This lesson's working data has been cleaned up, so this person "
                   "can't be added without reconstructing the whole clip again.",
        "retryable": False,
    }


def test_track_already_reconstructed_only_dispatches_export(volumes, monkeypatch):
    """A retry after the export stage alone failed, or a second POST that
    raced the first past idempotency: the npz already has this track, so no
    second GPU reconstruction runs -- only export is (re)dispatched."""
    _write_npz(volumes, confident_track_ids=[7], raw_detections=_det([7]))
    spawned = []
    monkeypatch.setattr(modal_app, "export_extra_track_glb",
                        types.SimpleNamespace(spawn=lambda *a, **k: spawned.append(a) or
                                              types.SimpleNamespace(object_id="fc-export-x")))

    out = modal_app._add_extra_track(CLIP, JOB, 7)
    assert out == {"added": False, "export_call_id": "fc-export-x"}
    assert spawned == [(CLIP, JOB, 7)]
    assert _status(volumes, 7)["state"] == "processing"


def test_track_never_seen_fails_clearly_and_does_not_dispatch(volumes, monkeypatch):
    _write_npz(volumes, confident_track_ids=[1], raw_detections=_det([1]))
    spawned = []
    monkeypatch.setattr(modal_app, "export_extra_track_glb",
                        types.SimpleNamespace(spawn=lambda *a, **k: spawned.append(a)))

    out = modal_app._add_extra_track(CLIP, JOB, 7)
    assert out == {"added": False, "reason": "no_boxes"}
    assert spawned == []
    status = _status(volumes, 7)
    assert status["state"] == "failed"
    assert status["error"]["code"] == "not_found"
    assert status["error"]["retryable"] is False


# ---- _export_extra_and_report: the status wrapper around _export_extra_track ----

def test_export_stage_marks_added_only_after_it_returns(volumes, monkeypatch):
    monkeypatch.setattr(modal_app, "_export_extra_track",
                        lambda clip_id, job_id, track_id: {"clip_id": clip_id, "track_id": track_id})
    out = modal_app._export_extra_and_report(CLIP, JOB, 7)
    assert out == {"clip_id": CLIP, "track_id": 7}
    assert _status(volumes, 7)["state"] == "added"


def test_export_stage_failure_is_a_retryable_export_error(volumes, monkeypatch):
    def boom(clip_id, job_id, track_id):
        raise RuntimeError("pymomentum fell over")
    monkeypatch.setattr(modal_app, "_export_extra_track", boom)

    with pytest.raises(RuntimeError):
        modal_app._export_extra_and_report(CLIP, JOB, 7)
    status = _status(volumes, 7)
    assert status["state"] == "failed"
    assert status["error"] == {"code": "export_error", "retryable": True}


def test_export_stage_removed_meanwhile_writes_no_status(volumes, monkeypatch):
    import retention

    def taken_down(clip_id, job_id, track_id):
        raise retention.Removed()
    swept = []
    monkeypatch.setattr(retention, "stop_and_sweep", lambda *args: swept.append(args[2]))
    monkeypatch.setattr(modal_app, "_export_extra_track", taken_down)

    out = modal_app._export_extra_and_report(CLIP, JOB, 7)
    assert out == {"added": False, "reason": "removed"}
    assert swept == [CLIP]
    assert not (volumes / f"{CLIP}.extras-add.json").exists()

def test_gpu_failure_is_retryable_and_does_not_expose_exception(volumes, monkeypatch):
    def boom(*args):
        raise ValueError("private processing details")
    monkeypatch.setattr(modal_app, "_add_extra_track", boom)
    with pytest.raises(ValueError):
        modal_app._recover_and_report(CLIP, JOB, 7, None, None)
    status = _status(volumes, 7)
    assert status["state"] == "failed"
    assert status["error"] == {"code": "reconstruction_error", "retryable": True}


@pytest.mark.parametrize("packed", [True, False])
def test_recovered_mesh_keeps_owner_count_edits(volumes, packed):
    import gzip
    path = volumes / "stored.gz"
    grid = {"count_one_s": 1.78, "count_one_source": "owner", "beat_times_s": [.01, .45]}
    doc = {"proposed_counts": grid}
    path.write_bytes(gzip.compress(json.dumps({"doc": doc} if packed else doc).encode()))
    fresh = {"proposed_counts": {"count_one_s": .01}}
    modal_app._preserve_lesson_counts(fresh, str(path))
    assert fresh == doc


def test_recovery_only_exposes_chosen_track_and_keeps_other_active_dancers(volumes, monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).parent / "vendor/fast-sam-3d-body/tools"))
    _write_npz(volumes, [5, 2], _det([5, 2, 3, 7]))
    current = {"dancers": [{"id": 5}, {"id": 3}], "routines": [{"lead": 5, "members": [5, 3]}]}
    with np.load(volumes / f"{CLIP}.npz", allow_pickle=True) as data:
        doc = modal_app._visible_detections(current, data, 2, 15.)
    assert {d["id"] for d in doc["dancers"]} == {2, 3, 5}
    assert [g["lead"] for g in doc["routines"]] == [5, 3, 2]
