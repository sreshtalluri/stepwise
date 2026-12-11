"""Unit tests run on recorded or synthesized beat-tracker output (the
`fake_model` fixture), so they need neither torch nor the 81 MB checkpoint.
`test_real_model_*` runs Beat This! itself and skips unless the model and its
cached weights are present."""
import json
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from beat_detect import propose
from beat_detect.propose import propose_grid

SR = 22050
FIXTURES = Path(__file__).parent / "fixtures"
RECORDED = json.loads((FIXTURES / "beat-this-recorded.json").read_text())


def frames(times, per_model):
    """(models, frames) downbeat probabilities at 50 fps: each model's value at each time."""
    times = np.asarray(times, float)
    out = np.zeros((len(per_model), int(times.max() * 50) + 3))
    for row, values in zip(out, per_model):
        row[np.round(times * 50).astype(int)] = values
    return out


@pytest.fixture
def fake_model(monkeypatch):
    """Stand in for Beat This!: `fake_model(beats, downbeats)`; both downbeat
    heads say 1 on the downbeats unless `probs` gives their frames."""
    def use(beats, downbeats, probs=None):
        if probs is None:
            probs = frames(downbeats, [np.ones(len(downbeats))] * 2) if len(downbeats) else np.zeros((2, 1))
        monkeypatch.setattr(propose, "_track_beats",
                            lambda y, sr, downbeat_ckpts=(): (np.asarray(beats, float), np.asarray(downbeats, float), probs))
    return use


def _render(path, duration_s, hats=(), kicks=(), claps=()):
    """Synthesized public-domain audio: a 55 Hz kick, a hi-hat (high-passed
    noise) and a louder broadband clap at the given times."""
    y = np.zeros(int(duration_s * SR), dtype=np.float32)
    n = np.arange(int(0.12 * SR))
    kick = (np.sin(2 * np.pi * 55 * n / SR) * np.exp(-n / (0.03 * SR))).astype(np.float32)
    noise = np.random.default_rng(0).standard_normal(int(0.03 * SR)).astype(np.float32)
    hat = np.diff(noise[: int(0.02 * SR)] * 0.3, prepend=0).astype(np.float32)
    for times, sound in ((hats, hat), (kicks, kick), (claps, noise * 1.5)):
        for t in times:
            i = int(t * SR)
            y[i:i + len(sound)] += sound[: max(0, len(y) - i)]
    sf.write(str(path), y, SR)
    return path


def test_propose_grid_on_synthesized_click_track(tmp_path, fake_model):
    bpm, duration_s = 120.0, 20.0
    clicks = np.arange(0, duration_s, 60 / bpm)
    fake_model(clicks, clicks[::4])
    wav = _render(tmp_path / "click.wav", duration_s, hats=clicks)

    result = propose_grid(wav, clip_duration_s=duration_s)

    assert abs(result.bpm - bpm) < 0.01
    assert result.confidence > 0.9
    assert result.count_total in (40, 41)  # 20 s / 0.5 s, float rounding
    assert set(result.to_grid()) == {"countOneS", "secondsPerCount", "countTotal"}


def test_to_grid_requires_clip_duration(tmp_path, fake_model):
    clicks = np.arange(0, 10, 0.6)
    fake_model(clicks, clicks[::4])
    result = propose_grid(_render(tmp_path / "click.wav", 10.0, hats=clicks))  # no clip_duration_s
    assert result.count_total is None
    with pytest.raises(ValueError):
        result.to_grid()


def _solo02_shape():
    """solo-02: 115.07 BPM, three pickup beats, then a kick on every
    downbeat. The owner's count 1 is the first kick (1.905 s on the real clip)."""
    bpm, first_beat, duration_s = 115.07, 0.34, 32.0
    beats = first_beat + 60 / bpm * np.arange(int((duration_s - first_beat) * bpm / 60))
    return bpm, duration_s, beats


def test_solo02_shape_tempo_and_downbeat(tmp_path, fake_model):
    bpm, duration_s, beats = _solo02_shape()
    wav = _render(tmp_path / "solo02.wav", duration_s, hats=beats, kicks=beats[3::4])
    # Model output quantized to its 50 fps frames, like the real thing.
    fake_model(np.round(beats * 50) / 50, np.round(beats[3::4] * 50) / 50)

    result = propose_grid(wav, clip_duration_s=duration_s)

    true_one = beats[3]
    assert abs(result.bpm - bpm) < 0.1, result.bpm
    assert abs(result.count_one_s - true_one) < 0.03, result.count_one_s
    # "Try another 1": the three pickup beats before it, as whole-count shifts.
    assert sorted(a.shift_counts for a in result.count_one_alternates) == [-3, -2, -1]
    # No drift: count 57 (the last full eight) still lands on its beat.
    count_57 = result.count_one_s + 56 * result.seconds_per_count
    assert abs(count_57 - (true_one + 56 * 60 / bpm)) < 0.03, count_57
    assert result.warnings == []


def test_bhangra_grid_lands_on_the_beat_not_between(tmp_path, fake_model):
    """Regression, lesson job_5716ecd3 (bhangra, 94.8 BPM): the librosa grid
    locked onto the off-beat, where the dhol and claps carry more onset energy
    than the beat, so every count sat ~300 ms off (count 1 at 2.26 s). The
    audio here is synthesized the same way -- kicks on the bar downbeats,
    louder claps halfway between beats -- around Beat This!'s recorded beats
    for the real clip, whose bar downbeats all four models put on 2.57 + 2.52n."""
    rec = RECORDED["bhangra"]
    beats = np.array(rec["beats"])
    wav = _render(tmp_path / "bhangra.wav", 48.0, hats=beats, kicks=beats[3::4],
                  claps=(beats[:-1] + beats[1:]) / 2)
    fake_model(beats, rec["downbeats"])

    result = propose_grid(wav, clip_duration_s=47.7)

    assert abs(result.count_one_s - 2.58) < 0.07, result.count_one_s
    assert abs(result.count_one_s - rec["prod_count_one_s_before"]) > 0.25
    grid = result.count_one_s + result.seconds_per_count * np.arange(-3, result.count_total)
    assert np.abs(grid[:, None] - beats[None, :]).min(axis=1).max() < 0.05  # every count on a beat
    assert result.warnings == []


def test_solo07_models_disagree_so_count_one_is_a_guess_and_the_label_is_next(tmp_path, fake_model):
    """solo-07 speeds up (~125 -> 129 BPM) and Beat This! skips the beat at
    ~0.98 s; the skipped beat keeps its count. final0's downbeats sit half a
    bar off the owner's 1 (1.030 s), small0's on it. Averaged, final0 wins
    (recorded probabilities), so count 1 is the known miss in
    test_count_one_labels.py -- but it reads as a guess, and the first "try
    another 1" is small0's pick, the label."""
    rec = RECORDED["solo-07"]
    beats = np.array(rec["beats"])
    _, _, idx, keep = propose._fit_grid(beats)
    assert keep.all() and list(idx[:4]) == [0, 1, 3, 4]
    fake_model(beats, rec["downbeats"], frames(beats, rec["down_probs"]))

    result = propose_grid(_render(tmp_path / "solo07.wav", 23.6, hats=beats), clip_duration_s=23.58)

    assert result.count_one_confidence < 0.5
    assert any("weak guess" in w for w in result.warnings)
    assert abs(result.count_one_alternates[0].count_one_s - rec["label_count_one_s"]) < 0.07
    assert result.count_one_alternates[0].shift_counts == 2


def test_no_downbeat_opinion_is_a_weak_guess(tmp_path, fake_model):
    """Neither model hears a bar line: count 1 is the first beat, and says so."""
    beats = np.arange(0.3, 20, 0.5)
    fake_model(beats, [])
    result = propose_grid(_render(tmp_path / "hats.wav", 20.0, hats=beats), clip_duration_s=20.0)
    assert result.count_one_confidence == 0.0
    assert any("weak guess" in w for w in result.warnings)


def test_a_spurious_beat_is_dropped_not_counted(tmp_path, fake_model):
    """Job 614b: one extra beat 0.30 s after a real one (98 BPM) split a gap
    into two counts, every later beat sat a count off the line, and the
    compromise fit put counts ~75 ms off. The refit drops it."""
    spc = 60 / 98
    beats = 0.4 + spc * np.arange(48)
    noisy = np.sort(np.append(beats, beats[20] + 0.30))
    fake_model(noisy, beats[2::4])

    result = propose_grid(_render(tmp_path / "hats.wav", 31.0, hats=beats), clip_duration_s=31.0)

    assert abs(result.seconds_per_count - spc) < 1e-3, result.seconds_per_count
    assert abs(result.count_one_s - beats[2]) < 0.01, result.count_one_s


def test_four_three_alternate_when_onsets_repeat_at_three_quarters_of_a_count(tmp_path, fake_model):
    """Job 614b's onsets repeat as strongly at 130 BPM as at the tracked 98:
    x2 and /2 cannot reach it, so a "4:3" alternate is offered. A plain click
    track at one tempo gets only the usual two."""
    spc = 60 / 98
    beats = 0.4 + spc * np.arange(48)
    fake_model(beats, beats[::4])
    plain = propose_grid(_render(tmp_path / "plain.wav", 31.0, hats=beats), clip_duration_s=31.0)
    assert [a.label for a in plain.alternates] == ["double-time", "half-time"]

    both = propose_grid(_render(tmp_path / "both.wav", 31.0, hats=beats, claps=0.4 + 0.75 * spc * np.arange(64)),
                        clip_duration_s=31.0)
    four_three = [a for a in both.alternates if a.label == "4:3"]
    assert len(four_three) == 1 and abs(four_three[0].bpm - 98 * 4 / 3) < 0.5, both.alternates


def test_half_time_beats_are_doubled_and_count_one_is_the_bar_line(tmp_path, fake_model):
    """Beat This!'s real output on the 2026-10-06 TikTok (~124 BPM): beats a
    half-time 0.97 s apart plus a few real 0.48 s ones, downbeats every 2nd
    beat. It shipped as 69 BPM with count 1 at 1.70 s, between two counts."""
    beats = [0.32, 1.28, 2.26, 3.22, 4.2, 5.18, 6.14, 7.12, 8.12, 9.08, 10.04, 11.02,
             12.0, 12.48, 12.98, 13.94, 14.44, 14.92, 15.9, 16.82]
    downbeats = [1.28, 3.22, 5.18, 7.12, 9.08, 11.02, 12.98, 14.92, 16.82]
    fake_model(beats, downbeats)
    result = propose_grid(_render(tmp_path / "hats.wav", 17.5, hats=beats), clip_duration_s=17.5)
    assert 120 < result.bpm < 127
    assert abs(result.count_one_s - 1.28) < 0.05
    assert any("half-time" in w for w in result.warnings)


def test_genuinely_slow_song_with_four_beat_bars_is_not_doubled(tmp_path, fake_model):
    """65 BPM with downbeats every 4 beats is a slow song, not half-time."""
    beats = np.arange(0.3, 20, 60 / 65)
    fake_model(beats, beats[::4])
    result = propose_grid(_render(tmp_path / "slow.wav", 20.0, hats=beats, kicks=beats[::4]), clip_duration_s=20.0)
    assert abs(result.bpm - 65) < 0.5
    assert not any("half-time" in w for w in result.warnings)


def test_real_model_on_synthesized_solo02_shape(tmp_path):
    """The one test that runs Beat This! itself. Skipped unless torch,
    beat-this and the cached checkpoints final0 (always, for beat tracking)
    and the default downbeat_variant's are all present (CI caches them; the
    Modal image bakes them in)."""
    pytest.importorskip("beat_this")
    required = {"final0", *propose._DOWNBEAT_VARIANTS[propose._DEFAULT_DOWNBEAT_VARIANT]}
    for ckpt in required:
        if not (Path.home() / f".cache/torch/hub/checkpoints/beat_this-{ckpt}.ckpt").exists():
            pytest.skip(f"{ckpt} checkpoint not cached")
    bpm, duration_s, beats = _solo02_shape()
    wav = _render(tmp_path / "solo02.wav", duration_s, hats=beats, kicks=beats[3::4])

    result = propose_grid(wav, clip_duration_s=duration_s)

    assert abs(result.bpm - bpm) < 0.5, result.bpm
    assert abs(result.count_one_s - beats[3]) < 0.06, result.count_one_s


def test_extract_audio_trims_he_aac_priming_once():
    """The decoded track must be exactly as long as the container says.

    Fixture: a synthesized click, HE-AAC (the codec TikTok uses) in .mp4,
    encoded with macOS AudioToolbox (`-c:a aac_at -profile:a 4`), whose edit
    list trims 2112 priming samples and declares 137151 samples at 44.1 kHz.
    Debian bookworm's ffmpeg 5.1 trimmed the priming twice: 3.062 s here, and
    on solo-02 every beat came out 115 ms early (count 1 at 1.789 s instead
    of 1.905 s). imageio-ffmpeg's 7.x decodes 3.110 s."""
    out = propose._extract_audio(FIXTURES / "he-aac-click.mp4")
    try:
        z, zsr = sf.read(str(out))
    finally:
        out.unlink()
    assert abs(len(z) / zsr - 137151 / 44100) < 0.005, len(z) / zsr
