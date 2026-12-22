"""Direct upload (api.py POST /clips/direct + /clips/finalize): a clip the
browser put straight into R2 goes through the same ingest as POST /clips, and
the incoming object never outlives finalize, taken in or refused.

    python3 -m pytest test_direct_upload.py -q
"""
from __future__ import annotations

import shutil
import subprocess
import types

import pytest
from botocore.exceptions import ClientError
from fastapi import HTTPException

from test_retention import NO_REQUEST, api  # noqa: F401 -- the fixture


@pytest.fixture()
def r2(api, monkeypatch, tmp_path):  # noqa: F811
    """An in-memory bucket behind the few S3 calls storage.py makes."""
    objects: dict[str, bytes] = {}

    def head_object(Bucket, Key):  # noqa: N803
        if Key not in objects:
            raise ClientError({"Error": {"Code": "404"}}, "HeadObject")
        return {"ContentLength": len(objects[Key])}

    fake = types.SimpleNamespace(
        head_object=head_object,
        delete_object=lambda Bucket, Key: objects.pop(Key, None),
        download_file=lambda bucket, key, path: open(path, "wb").write(objects[key]),
        upload_file=lambda path, bucket, key, ExtraArgs=None: objects.__setitem__(key, open(path, "rb").read()),
        generate_presigned_url=lambda op, Params, ExpiresIn: f"https://r2.example/{Params['Key']}?len={Params['ContentLength']}",
    )
    monkeypatch.setattr(api.storage, "enabled", lambda: True)
    monkeypatch.setattr(api.storage, "client", lambda: fake)
    monkeypatch.setattr(api.storage, "bucket", lambda: "b")
    return objects


def _clip(tmp_path, seconds: float) -> bytes:
    if not shutil.which("ffmpeg"):
        pytest.skip("needs ffmpeg")
    out = tmp_path / f"{seconds}.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
                    f"testsrc2=size=160x284:rate=15:duration={seconds}",
                    "-c:v", "libx264", "-crf", "35", str(out)], check=True)
    return out.read_bytes()


def _put(api, r2, data: bytes) -> str:  # noqa: F811
    """What the browser does: ask for a URL for its byte count, PUT the bytes there."""
    d = api.start_direct_upload(api.DirectUploadRequest(bytes=len(data)), NO_REQUEST)
    assert d.upload_url.startswith("https://r2.example/incoming/") and d.max_bytes == api.MAX_DIRECT_UPLOAD_BYTES
    assert d.upload_url.endswith(f"?len={len(data)}"), "the length must be signed into the URL"
    r2[f"incoming/{d.clip_id}.mp4"] = data
    return d.clip_id


def test_a_direct_upload_becomes_a_job_under_the_clip_id_it_was_given(api, r2, tmp_path):  # noqa: F811
    clip_id = _put(api, r2, _clip(tmp_path, 3))
    out = api.finalize_direct_upload(api.FinalizeRequest(clip_id=clip_id), NO_REQUEST)
    assert (out.clip_id, out.job_id, out.deduplicated) == (clip_id, f"job_{clip_id}", False)
    assert len(api._spawned) == 1
    assert f"/{clip_id}.mp4" in api.uploads_volume.files, "run_clip reads its input from the Volume"
    assert f"incoming/{clip_id}.mp4" not in r2 and f"video/{clip_id}.mp4" in r2
    with pytest.raises(HTTPException) as e:  # finalized once; a second time there is nothing there
        api.finalize_direct_upload(api.FinalizeRequest(clip_id=clip_id), NO_REQUEST)
    assert e.value.status_code == 404


@pytest.mark.parametrize("make, code", [
    (lambda tmp_path: _clip(tmp_path, 182), "clip_too_long"),
    (lambda tmp_path: b"this is not a video", "not_a_video"),
])
def test_ffprobe_refuses_before_any_gpu_and_the_upload_is_not_kept(api, r2, tmp_path, make, code):  # noqa: F811
    import fingerprint
    if not fingerprint.probe_available():
        pytest.skip("needs ffprobe")
    clip_id = _put(api, r2, make(tmp_path))
    with pytest.raises(HTTPException) as e:
        api.finalize_direct_upload(api.FinalizeRequest(clip_id=clip_id), NO_REQUEST)
    assert e.value.status_code == 422 and e.value.detail["error"]["code"] == code
    assert api._spawned == [] and api.uploads_volume.files == {} and r2 == {}


@pytest.mark.parametrize("n, status", [(0, 422), (-1, 422), (5, 413)])
def test_no_url_for_an_empty_or_oversize_file(api, r2, monkeypatch, n, status):  # noqa: F811
    monkeypatch.setattr(api, "MAX_DIRECT_UPLOAD_BYTES", 4)
    charged = []
    monkeypatch.setattr(api.ratelimit, "charge", lambda *a: charged.append(a))
    with pytest.raises(HTTPException) as e:
        api.start_direct_upload(api.DirectUploadRequest(bytes=n), NO_REQUEST)
    assert e.value.status_code == status and charged == []


def test_an_oversize_object_is_refused_unread(api, r2, monkeypatch):  # noqa: F811
    clip_id = _put(api, r2, b"12345")
    monkeypatch.setattr(api, "MAX_DIRECT_UPLOAD_BYTES", 4)  # e.g. lowered since the URL was minted
    with pytest.raises(HTTPException) as e:
        api.finalize_direct_upload(api.FinalizeRequest(clip_id=clip_id), NO_REQUEST)
    assert e.value.status_code == 413 and r2 == {}


def test_minting_a_url_is_the_charge_and_finalize_does_not_charge_again(api, r2, monkeypatch, tmp_path):  # noqa: F811
    charged = []
    monkeypatch.setattr(api.ratelimit, "charge", lambda ip, job_id, clip_id: charged.append(clip_id))
    clip_id = _put(api, r2, _clip(tmp_path, 3))
    assert charged == [clip_id]
    api.finalize_direct_upload(api.FinalizeRequest(clip_id=clip_id), NO_REQUEST)
    assert charged == [clip_id] and len(api._spawned) == 1


def test_an_ip_over_its_limit_gets_no_url(api, r2, monkeypatch):  # noqa: F811
    def limited(*a):
        raise api.ratelimit.Limited("too_many_lessons", "Try again in about an hour.", 3600)
    monkeypatch.setattr(api.ratelimit, "charge", limited)
    with pytest.raises(HTTPException) as e:
        api.start_direct_upload(api.DirectUploadRequest(bytes=10), NO_REQUEST)
    assert e.value.status_code == 429 and r2 == {}


def test_no_r2_no_direct_door_and_no_foreign_keys(api, r2, monkeypatch):  # noqa: F811
    r2["video/somebody-elses.mp4"] = b"x"
    with pytest.raises(HTTPException) as e:
        api.finalize_direct_upload(api.FinalizeRequest(clip_id="../video/somebody-elses"), NO_REQUEST)
    assert e.value.status_code == 404 and "video/somebody-elses.mp4" in r2
    monkeypatch.setattr(api.storage, "enabled", lambda: False)
    with pytest.raises(HTTPException) as e:
        api.start_direct_upload(api.DirectUploadRequest(bytes=10), NO_REQUEST)
    assert e.value.status_code == 404
