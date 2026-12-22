"""Real local files through the normalization, routing and fingerprint paths."""
import asyncio
import io
import json
import shutil
import subprocess

import numpy as np
import pytest
from fastapi import HTTPException, UploadFile

import media
from test_retention import NO_REQUEST, api  # noqa: F401

pytestmark = pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="needs ffmpeg")


def _file(path, f, *args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f, *args, str(path)], check=True)
    return path


def video(tmp_path, length=3):
    return _file(tmp_path/"clip.mp4", f"testsrc2=size=96x128:rate=10:duration={length}", "-c:v", "libx264")


def song(tmp_path, freq=620):
    return _file(tmp_path/f"{freq}.wav", f"sine=frequency={freq}:duration=1.5")


def upload(f):
    return UploadFile(file=io.BytesIO(f.read_bytes()), filename=f.name)


@pytest.mark.parametrize("length", [68, 180])
def test_ordinary_long_upload_keeps_the_whole_dance(api, tmp_path, length):
    response = asyncio.run(api.upload_clip(NO_REQUEST, upload(video(tmp_path, length))))
    output = tmp_path/"ready.mp4"
    output.write_bytes(api.uploads_volume.files[f"/{response.clip_id}.mp4"])
    assert float(media.probe(str(output))["format"]["duration"]) == pytest.approx(length, abs=0.02)
    assert len(api._spawned) == 1


@pytest.mark.parametrize("length", [180.2, 220])
def test_long_file_is_refused_without_a_dispatch(api, tmp_path, length):
    with pytest.raises(HTTPException) as error:
        asyncio.run(api.upload_clip(NO_REQUEST, upload(video(tmp_path, length))))
    assert error.value.detail["error"]["code"] == "clip_too_long"
    assert not api._spawned and not api.uploads_volume.files


def test_song_alignment_keeps_tail_of_video(tmp_path):
    clip = video(tmp_path)
    key = media.prepare(str(clip), str(song(tmp_path)), 0.6)
    assert len(key) == 64
    info = media.probe(str(clip))
    assert float(info["format"]["duration"]) == pytest.approx(3, abs=0.04)
    assert [s["codec_name"] for s in info["streams"]] == ["h264", "aac"]
    out = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(clip), "-vn", "-ar", "8000",
                                   "-ac", "1", "-f", "f32le", "-"])
    a = np.frombuffer(out, dtype=np.float32)
    assert np.max(abs(a[:4000])) < 0.001 and np.max(abs(a[5200:8000])) > 0.01
    assert len(a) >= 23000 and np.max(abs(a[20000:])) < 0.001


def test_different_music_does_not_reuse_the_wrong_counts(api, tmp_path):
    clip = video(tmp_path)
    first = asyncio.run(api.upload_clip(NO_REQUEST, upload(clip), upload(song(tmp_path, 330))))
    api.results_volume.files[f"/{first.job_id}.job-status.json"] = json.dumps({
        "schema_version": "1.0.0", "job_id": first.job_id, "state": "succeeded",
        "stage_message": "", "progress": 1.0, "error": None, "retry_count": 0,
    }).encode()
    same = asyncio.run(api.upload_clip(NO_REQUEST, upload(clip), upload(song(tmp_path, 330))))
    second = asyncio.run(api.upload_clip(NO_REQUEST, upload(clip), upload(song(tmp_path, 550))))
    assert same.job_id == first.job_id and same.deduplicated
    assert second.job_id != first.job_id and not second.deduplicated
    assert len(api._spawned) == 2


def test_incompatible_container_becomes_faststart_h264(tmp_path):
    webm = _file(tmp_path/"input.webm", "testsrc2=size=220x320:rate=15:duration=2", "-c:v", "libvpx-vp9")
    assert media.prepare(str(webm)) is None
    data = webm.read_bytes()
    assert 0 < data.index(b"moov") < data.index(b"mdat")
    info = media.probe(str(webm))["streams"][0]
    assert (info["codec_name"], info["width"], info["height"]) == ("h264", 220, 320)


@pytest.mark.parametrize("offset", [-5, 10, float("nan")])
def test_song_outside_clip_is_rejected(tmp_path, offset):
    with pytest.raises(media.InvalidMedia) as e:
        media.prepare(str(video(tmp_path)), str(song(tmp_path)), offset)
    assert e.value.code == "invalid_audio"


def test_audio_only_and_playlists_are_not_video(api, tmp_path):
    playlist = tmp_path / "input.m3u8"
    playlist.write_text("#EXTM3U\n#EXTINF:10\nsegment.ts\n")
    for f in [song(tmp_path), playlist]:
        with pytest.raises(HTTPException) as err:
            asyncio.run(api.upload_clip(NO_REQUEST, upload(f)))
        assert err.value.detail["error"]["code"] == "not_a_video"
    assert api._spawned == []
