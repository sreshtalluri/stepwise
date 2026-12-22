"""Make the uploaded file, detector input and browser timeline agree.

Probe the local file before decoding. Only one video and at most one song
go into the lesson. Drop location metadata, subtitles and attachments.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import subprocess
import tempfile
from fractions import Fraction

import imageio_ffmpeg

MAX_SECONDS = 180.0
MAX_AUDIO_BYTES = 32 * 1024 * 1024
# Restrict demuxers as well as protocols. A playlist is never a video upload.
_INPUT = ["-protocol_whitelist", "file", "-format_whitelist",
          "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mpeg,mpegts,flv,ogg,mp3,aac,wav,flac,aiff"]
_BAD_VIDEO = "Choose a readable video file. MP4, MOV and WebM work best."
_BAD_AUDIO = "Choose a readable song with audio at the selected start time."


class InvalidMedia(Exception):
    def __init__(self, code, message, retryable=False):
        self.code, self.message, self.retryable = code, message, retryable
        super().__init__(message)


def _number(value, default=0.0):
    try:
        n = float(value)
        return n if math.isfinite(n) else default
    except (TypeError, ValueError):
        return default


def probe(path: str, *, song=False):
    exe = shutil.which("ffprobe")
    if not exe:
        raise InvalidMedia("probe_unavailable", "We couldn't check that file. Try again later.", True)
    try:
        raw = subprocess.run(
            [exe, "-v", "error", *_INPUT, "-show_entries",
             "format=duration:stream=index,codec_type,codec_name,duration,width,height,pix_fmt,"
             "avg_frame_rate,color_transfer,sample_aspect_ratio:stream_disposition=attached_pic",
             "-of", "json", path], capture_output=True, check=True, timeout=20,
        )
        return json.loads(raw.stdout)
    except (subprocess.SubprocessError, ValueError) as e:
        if song:
            raise InvalidMedia("invalid_audio", _BAD_AUDIO) from e
        raise InvalidMedia("not_a_video", _BAD_VIDEO) from e


def _streams(info, kind):
    return [s for s in info.get("streams", []) if s.get("codec_type") == kind
            and not s.get("disposition", {}).get("attached_pic")]


def _duration(info, stream):
    return _number(stream.get("duration")) or _number(info.get("format", {}).get("duration"))


def _video_opts(stream):
    w, h = stream.get("width", 0), stream.get("height", 0)
    if min(w, h) < 16 or max(w, h) > 8192 or w * h > 34_000_000:
        raise InvalidMedia("not_a_video", _BAD_VIDEO)
    try:
        rate = float(Fraction(stream.get("avg_frame_rate", "0/1")))
    except (ValueError, ZeroDivisionError):
        rate = 0
    hdr = stream.get("color_transfer") in {"smpte2084", "arib-std-b67"}
    if (stream.get("codec_name") == "h264" and stream.get("pix_fmt") == "yuv420p"
            and max(w, h) <= 1920 and min(w, h) <= 1080 and rate <= 60 and not hdr
            and stream.get("sample_aspect_ratio", "1:1") in ("1:1", "N/A")):
        return ["-c:v", "copy"]
    # ffmpeg applies display rotation while decoding. Never stretch a portrait
    # to landscape. Bound both axes and keep even dimensions for yuv420p.
    filters = [
        "scale=w='if(gte(iw,ih),min(1920,iw),min(1080,iw))':"
        "h='if(gte(iw,ih),min(1080,ih),min(1920,ih))':"
        "force_original_aspect_ratio=decrease:force_divisible_by=2",
        "setsar=1",
    ]
    if hdr:
        filters += ["zscale=t=linear:npl=100", "format=gbrpf32le", "zscale=p=bt709",
                    "tonemap=tonemap=hable", "zscale=t=bt709:m=bt709:r=tv"]
    if rate > 30:
        filters += ["fps=30"]
    return ["-vf", ",".join(filters), "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-threads", "4", "-crf", "20", "-preset", "veryfast", "-g", "30"]


def _audio_key(exe, path):
    # Matching pictures with a different soundtrack must never reuse another
    # song or its counts. Quarantine checks still use the visual fingerprint.
    done = subprocess.run(
        [exe, "-v", "error", *_INPUT, "-i", path, "-map", "0:a:0", "-ac", "1",
         "-ar", "8000", "-f", "s16le", "-"], capture_output=True, timeout=30, check=True)
    if not done.stdout:
        raise InvalidMedia("invalid_audio", _BAD_AUDIO)
    return hashlib.sha256(done.stdout).hexdigest()


def prepare(path: str, soundtrack: str | None = None, offset_s: float = 0) -> str | None:
    """Normalize in place and return the soundtrack hash, or None for silent.

    Positive offset starts the song later. Negative skips its introduction.
    The length is always determined by the video. No silent video trimming.
    """
    info = probe(path)
    videos = _streams(info, "video")
    if not videos:
        raise InvalidMedia("not_a_video", _BAD_VIDEO)
    video = videos[0]
    duration = _duration(info, video)
    if duration <= 0:
        raise InvalidMedia("not_a_video", _BAD_VIDEO)
    if duration > MAX_SECONDS + 0.05:
        raise InvalidMedia("clip_too_long",
                           f"That video is {math.ceil(duration)} seconds. Trim it to three minutes or less.")
    exe = imageio_ffmpeg.get_ffmpeg_exe()
    cmd = [exe, "-nostdin", "-v", "error", "-y", *_INPUT, "-i", path]
    audio = _streams(info, "audio")
    options = ["-map", f"0:{video['index']}", *_video_opts(video)]
    if soundtrack:
        song = probe(soundtrack, song=True)
        audio = _streams(song, "audio")
        if (not audio or not math.isfinite(offset_s) or offset_s >= duration or offset_s < -3600
                or (offset_s < 0 and -offset_s >= _duration(song, audio[0]))):
            raise InvalidMedia("invalid_audio", _BAD_AUDIO)
        cmd.extend([*_INPUT, "-i", soundtrack])
        af = f"atrim=start={max(0, -offset_s):.4f},asetpts=PTS-STARTPTS,adelay={round(max(0, offset_s)*1000)}:all=1"
        options.extend(["-map", "1:a:0", "-af", af + ",apad"])
    elif audio:
        options.extend(["-map", "0:a:0"])
    if audio:
        # Match the pinned decoder used by lesson_audio and Beat This.
        options.extend(["-c:a", "aac", "-profile:a", "aac_low", "-ar", "48000", "-ac", "2", "-b:a", "192k"])
    fd, dest = tempfile.mkstemp(suffix=".mp4", dir=os.path.dirname(os.path.abspath(path)))
    os.close(fd)
    try:
        subprocess.run([*cmd, *options, "-map_metadata", "-1", "-map_chapters", "-1",
                        "-movflags", "+faststart", "-t", str(duration), dest],
                       capture_output=True, timeout=240, check=True)
        ready = probe(dest)
        out = _streams(ready, "video")
        if not out or abs(_duration(ready, out[0]) - duration) > 0.20:
            raise InvalidMedia("not_a_video", _BAD_VIDEO)
        key = _audio_key(exe, dest) if audio else None
        os.replace(dest, path)
        return key
    except subprocess.SubprocessError as e:
        if soundtrack:
            raise InvalidMedia("invalid_audio", _BAD_AUDIO) from e
        raise InvalidMedia("not_a_video", _BAD_VIDEO) from e
    finally:
        if os.path.exists(dest):
            os.unlink(dest)
