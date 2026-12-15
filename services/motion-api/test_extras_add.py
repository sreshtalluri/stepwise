"""`GET /jobs/{job_id}/extras` and `POST /jobs/{job_id}/extras/{track_id}` --
the "Someone missing? Show more people" picker's backend.

Runs the real api.py handlers against test_retention's in-memory Volume, the
same way every other dispatch endpoint is tested here: the thing worth
checking is the HTTP contract (what gets listed, what gets dispatched once,
what gets refused), not the GPU reconstruction itself (modal_app.py, no
torch/CUDA in this process -- see modal_app.py's own TODO on the npz-reaped
case for what is deliberately NOT covered here).

    python3 -m pytest test_extras_add.py -q
"""
from __future__ import annotations

import gzip
import json
import sys
import types
from pathlib import Path

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_retention import NO_REQUEST, _removal, _seed_lesson, api  # noqa: F401 -- the api fixture

JOB, CLIP = "job_abc", "abc"

EXTRAS_DOC = {
    "fps": 15.0,
    "width": 720, "height": 1280,
    "extras": [
        {"id": 7, "frames": [0, 1, 2, 3], "thumb": {"time": 0.133, "box": [0.1, 0.1, 0.5, 0.6]}},
        {"id": 9, "frames": [0, 1], "thumb": {"time": 0.0, "box": [0.6, 0.2, 0.9, 0.8]}},
    ],
}


def _seed_extras(api, clip_id=CLIP, doc=None):  # noqa: F811
    api.results_volume.files[f"/{clip_id}.extras.json.gz"] = gzip.compress(
        json.dumps(doc if doc is not None else EXTRAS_DOC).encode())


@pytest.fixture()
def spawns(api, monkeypatch):  # noqa: F811
    """Record dispatches on the shared GPU class without calling Modal."""
    calls: list[dict] = []
    method = types.SimpleNamespace(
        spawn=lambda **job: calls.append(job) or types.SimpleNamespace(object_id=f"fc-{len(calls)}"))
    monkeypatch.setattr(api, "_reconstructor", lambda: types.SimpleNamespace(add_extra_track=method))
    return calls


def test_no_extras_sidecar_is_an_empty_list_not_404(api):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    assert api.get_job_extras(JOB) == {"extras": []}


def test_lists_thumb_duration_and_default_status(api):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    doc = api.get_job_extras(JOB)
    assert doc == {"extras": [
        {"id": 7, "thumb": {"time": 0.133, "box": [0.1, 0.1, 0.5, 0.6]}, "seconds_on_screen": 0.3,
         "status": "available"},
        {"id": 9, "thumb": {"time": 0.0, "box": [0.6, 0.2, 0.9, 0.8]}, "seconds_on_screen": 0.1,
         "status": "available"},
    ]}


def test_extras_gone_after_removal_like_everything_else(api):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    api.remove_lesson(CLIP, _removal(api), NO_REQUEST)
    assert "/abc.extras.json.gz" not in api.results_volume.files
    with pytest.raises(HTTPException) as e:
        api.get_job_extras(JOB)
    assert e.value.status_code == 410


def test_post_unknown_track_is_404(api, spawns):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 404, NO_REQUEST)
    assert e.value.status_code == 404
    assert spawns == []


def test_post_refuses_a_removed_lesson(api, spawns):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    api.remove_lesson(CLIP, _removal(api), NO_REQUEST)
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 7, NO_REQUEST)
    assert e.value.status_code == 410
    assert spawns == []


def test_post_dispatches_once_and_a_repeat_is_idempotent(api, spawns):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)

    resp = api.add_extra(JOB, 7, NO_REQUEST)
    assert resp.id == 7 and resp.status == "queued"
    assert spawns == [{"clip_id": CLIP, "job_id": JOB, "track_id": 7}]

    # The GET surfaces the same status, folded in from the sidecar.
    doc = api.get_job_extras(JOB)
    [seven, nine] = doc["extras"]
    assert seven["status"] == "queued" and nine["status"] == "available"

    # A second POST (double tap, retried request) costs no second dispatch.
    again = api.add_extra(JOB, 7, NO_REQUEST)
    assert again.status == "queued"
    assert spawns == [{"clip_id": CLIP, "job_id": JOB, "track_id": 7}], "re-dispatched a queued add"


@pytest.mark.parametrize("state", ["processing", "added"])
def test_already_queued_processing_or_added_is_never_redispatched(api, spawns, state):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    api.results_volume.files["/abc.extras-add.json"] = json.dumps(
        {"7": {"state": state, "error": None, "updated_at": 0}}).encode()

    resp = api.add_extra(JOB, 7, NO_REQUEST)
    assert resp.status == state
    assert spawns == []


def test_a_failed_add_may_be_asked_for_again(api, spawns):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    api.results_volume.files["/abc.extras-add.json"] = json.dumps(
        {"7": {"state": "failed", "error": {"code": "export_error", "message": "x", "retryable": True},
               "updated_at": 0}}).encode()

    resp = api.add_extra(JOB, 7, NO_REQUEST)
    assert resp.status == "queued"
    assert spawns == [{"clip_id": CLIP, "job_id": JOB, "track_id": 7}]


def test_one_add_at_a_time_per_lesson(api, spawns):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    assert api.add_extra(JOB, 7, NO_REQUEST).status == "queued"
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 9, NO_REQUEST)
    assert e.value.status_code == 409 and len(spawns) == 1


def test_no_add_while_the_lesson_is_still_being_made(api, spawns):  # noqa: F811
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    doc = json.loads(api.results_volume.files[f"/{JOB}.job-status.json"])
    api.results_volume.files[f"/{JOB}.job-status.json"] = json.dumps({**doc, "state": "processing"}).encode()
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 7, NO_REQUEST)
    assert e.value.status_code == 409 and spawns == []

def test_summary_cards_omit_pose_data_and_show_real_durations(api):
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api, doc={"fps": 15, "extras": [
        {"id": 2, "frame_count": 21, "thumb": EXTRAS_DOC["extras"][0]["thumb"]}]})
    [card] = api.get_job_extras(JOB)["extras"]
    assert card["seconds_on_screen"] == 1.4
    assert set(card) == {"id", "thumb", "status", "seconds_on_screen"}


def test_add_reservation_works_across_replicas_before_status_is_visible(api, spawns):
    import time
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    api._handoff_dict["extra-dispatch:abc"] = {"at": time.time(), "nonce": "other"}
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 7, NO_REQUEST)
    assert e.value.status_code == 409 and spawns == []
    assert api._handoff_dict["extra-dispatch:abc"]["nonce"] == "other"


def test_processing_uses_worker_clock_and_stale_tracks_can_be_retried(api, spawns):
    import time
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    api._write_extras_add(CLIP, 7, {"state": "processing", "updated_at": time.time()})
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 9, NO_REQUEST)
    assert e.value.status_code == 409 and spawns == []
    api._write_extras_add(CLIP, 7, {"state": "processing", "updated_at": time.time() - 7200})
    card = api.get_job_extras(JOB)["extras"][0]
    assert card["status"] == "failed" and card["retryable"]
    assert api.add_extra(JOB, 7, NO_REQUEST).status == "queued"
    assert len(spawns) == 1


def test_dispatch_error_unblocks_retry_and_removal_also_deletes_status(api, spawns, monkeypatch):
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)

    def fail():
        raise RuntimeError("private details")

    with monkeypatch.context() as m:
        m.setattr(api, "_add_extra_track_fn", fail)
        with pytest.raises(HTTPException) as e:
            api.add_extra(JOB, 7, NO_REQUEST)
        assert e.value.status_code == 503
    card = api.get_job_extras(JOB)["extras"][0]
    assert card["status"] == "failed" and "private details" not in str(card)
    assert api.add_extra(JOB, 7, NO_REQUEST).status == "queued"
    api.remove_lesson(CLIP, _removal(api), NO_REQUEST)
    assert "/abc.extras-add.json" not in api.results_volume.files
    assert api._cancelled == ["fc-1"]


def test_adding_a_dancer_obeys_preview_quota_and_nonretryable_failure(api, spawns, monkeypatch):
    _seed_lesson(api, CLIP, JOB)
    _seed_extras(api)
    monkeypatch.setenv("STEPWISE_PREVIEW", "1")
    monkeypatch.setenv("STEPWISE_PREVIEW_DAILY_LIMIT", "1")
    api._write_extras_add(CLIP, 9, {"state": "failed", "error": {
        "code": "needs_reprocess", "retryable": False}})
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 9, NO_REQUEST)
    assert e.value.status_code == 409 and spawns == []
    assert not api.get_job_extras(JOB)["extras"][1]["retryable"]
    api._preview_limit(charge=True)
    with pytest.raises(HTTPException) as e:
        api.add_extra(JOB, 7, NO_REQUEST)
    assert e.value.status_code == 429 and spawns == []


def test_refresh_after_external_add_resolves_new_version_even_with_cached_lesson(api, monkeypatch):
    from test_retention import _marked_in_r2
    heads = _marked_in_r2(api, monkeypatch, CLIP, JOB)
    assert api.get_job_result(JOB).status_code == 302
    assert len(heads) == 1
    api._write_extras_add(CLIP, 7, {"state": "added", "updated_at": 1})
    assert api.get_job_result(JOB).status_code == 302
    assert len(heads) == 2
