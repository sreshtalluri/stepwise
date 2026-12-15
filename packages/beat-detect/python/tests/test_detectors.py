"""The detector, bar, phrase and variable pulse are independent decisions."""
import numpy as np
import pytest
import soundfile as sf

from beat_detect import Evidence, ModelInfo, fit_evidence, get_detector, propose_grid
from beat_detect.evaluate import score
from beat_detect.timing import phrase_choice, tempo_map


def test_plugin_with_event_times_only_and_a_trained_phrase_head(tmp_path):
    beats = np.arange(0.2, 16, 0.5)

    class External:
        info = ModelInfo("Our model", "2026.12", "test")

        def detect(self, mono, sample_rate):
            assert mono.ndim == 1 and sample_rate == 22050
            return Evidence(beats, beats[1::4], phrase_starts=beats[5::8])

    path = tmp_path / "track.wav"
    sf.write(path, np.zeros((16 * 44100, 2)), 44100)
    grid = propose_grid(path, detector=External())
    assert grid.model == External.info
    assert grid.count_one_s == pytest.approx(beats[5])
    assert grid.count_one_confidence == 1
    assert grid.phrase_contrast == 1
    for alt in grid.count_one_alternates:
        assert alt.count_one_s == pytest.approx(grid.count_one_s + alt.shift_counts * grid.seconds_per_count)


def test_frame_rate_and_missing_beats():
    beats = np.arange(0.2, 16, 0.5)
    down = np.zeros((1, 1600))
    down[:, np.round(beats[3::4] * 100).astype(int)] = 0.95
    ev = Evidence(np.delete(beats, 6), beats[3::4], down, 100)
    grid = fit_evidence(np.zeros(16 * 22050), 22050, ev)
    assert grid.count_one_s == pytest.approx(beats[3])
    assert grid.count_one_confidence == 0.95


def test_config_selects_registered_model_only(monkeypatch):
    monkeypatch.setenv("STEPWISE_BEAT_DETECTOR", "beat-this-small")
    assert get_detector().models == ("small0",)
    assert get_detector("beat-this").models == ("final0", "small0")
    with pytest.raises(ValueError, match="installed beat detector"):
        get_detector("nonexistent")


def test_installed_factory_can_replace_downbeat_head_only(tmp_path, monkeypatch):
    """Use actual distribution discovery and config, without downloading weights."""
    from beat_detect import detectors

    metadata = tmp_path / "stepwise_trial-1.dist-info"
    metadata.mkdir()
    (metadata / "METADATA").write_text("Name: stepwise-trial\nVersion: 1\n")
    (metadata / "entry_points.txt").write_text(
        "[stepwise.beat_detectors]\ntrial = stepwise_trial:Trial\n"
    )
    (tmp_path / "stepwise_trial.py").write_text("""
from dataclasses import replace
from beat_detect import ModelInfo, get_detector

class Trial:
    info = ModelInfo('trial bars', '1', 'test')

    def detect(self, mono, sample_rate):
        base = get_detector('beat-this-single-pass').detect(mono, sample_rate)
        return replace(base, downbeats=base.beats[2::4], downbeat_scores=None)
""")
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.setenv("STEPWISE_BEAT_DETECTOR", "trial")
    beats = np.arange(.1, 16., .5)
    original = Evidence(beats, beats[::4], np.zeros((1, 800)))
    monkeypatch.setattr(detectors.BeatThis, "detect", lambda *_: original)
    try:
        plugin = get_detector()
        assert get_detector() is plugin
        mono = np.zeros(16 * 22050)
        result = fit_evidence(mono, 22050, plugin.detect(mono, 22050), model=plugin.info)
        assert result.model.name == "trial bars"
        assert result.bpm == pytest.approx(120.)
        assert result.playback_count_one_s == pytest.approx(beats[2])
    finally:
        detectors._load_detector.cache_clear()


@pytest.mark.parametrize("times", [[1, 1], [0.1, 0.10000001], [2, 1], [np.nan], [np.inf], [-1], [11]])
def test_bad_detector_evidence_rejected(times):
    with pytest.raises(ValueError):
        Evidence(np.asarray(times), np.array([])).validate(10)


def test_drift_reduces_late_clicks_without_wobbling_straight_songs():
    steady = 0.1 + 0.5 * np.arange(80)
    assert tempo_map(steady + 0.01 * np.sin(steady), 0.5, 0.1) is None
    drift = steady + 0.15 * np.sin(steady / 4)
    times = tempo_map(np.delete(drift, 12), 0.5, 0.1)
    assert len(times) == len(steady)
    assert np.max(abs(times - drift)) < 0.005
    # A single extra beat is not a tempo change.
    assert tempo_map(np.insert(steady, 25, steady[25] - 0.25), 0.5, 0.1) is None


def test_energy_suggests_a_phrase_only_with_contrast():
    times = np.arange(0, 20, 0.5)
    assert phrase_choice(np.ones(20000), 1000, times, None) == (0, 0.0)
    pulses = np.repeat([0.1, 0.6] * 5, 2000)
    assert phrase_choice(pulses, 1000, times, None)[0] == 4
    assert phrase_choice(pulses, 1000, times[:8], None) == (0, 0.0)


def test_comparison_separates_bar_and_eight_and_excludes_wrong_tempos():
    label = {"count_one_s": 0.1, "spc": 0.5}
    assert score(label, 2.1, 120) == dict(tempo=True, bar=True, eight=False, offset_ms=0)
    assert score(label, 4.1, 120)["eight"]
    assert not score(label, 0.1, 60)["bar"]


def test_audit_separates_nominal_and_audible_phase():
    from beat_detect.propose import ProposedGrid
    from beat_detect.evaluate import compare, summarize
    result = ProposedGrid(1.1, .5, 32, .91, 120, beat_times_s=[.02, .52, 1.02, 1.53])
    label = {"clip": "phrase", "spc": .5, "count_one_s": 1.1, "raw": 1.035, "method": "tap"}
    row = compare(label, result)
    assert row["playback_s"] == result.to_grid()["countOneS"] == 1.02
    assert row["nominal"]["eight"]
    assert not row["playback"]["eight"]
    assert row["raw"]["eight"] and row["raw"]["offset_ms"] == -15
    assert summarize([row, {"raw": None}], "raw")["n"] == 1
    assert summarize([row], "playback")["median_abs_ms"] == 80
    for times in ([], [1.02], [1.02, 1.025], [1.5, 2], [.6, float("nan")]):
        result.beat_times_s = times
        assert result.playback_count_one_s == 1.1


def test_count_total_uses_same_floor_as_typescript_on_a_binary_rounding_edge():
    from beat_detect.propose import _count_total
    assert _count_total(0, .1, 1.0) == 11


def test_acceleration_keeps_the_first_pulse_and_the_phrase():
    # A line through the middle would put count 1 closer to a different beat.
    intervals = np.linspace(.54, .46, 95)
    expected = np.r_[.12, .12 + np.cumsum(intervals)]
    model = Evidence(expected, expected[3::4], phrase_starts=expected[7::8])
    proposal = fit_evidence(np.zeros(48 * 22050), 22050, model)
    assert len(proposal.beat_times_s) == len(expected)
    assert proposal.playback_count_one_s == pytest.approx(expected[7], abs=.001)
    assert np.max(np.abs(proposal.beat_times_s - expected)) < .001


def test_second_pulse_can_refine_drift_but_never_invent_subdivisions():
    true = np.r_[.1, .1 + np.cumsum(np.linspace(.54, .46, 47))]
    support = true.copy()
    support[5] += .18
    support[10] -= .015
    times = tempo_map(true, .5, .1, support)
    uncorrected = tempo_map(true, .5, .1)
    assert len(times) == len(true)
    assert times[5] == uncorrected[5]
    assert 0 < uncorrected[10] - times[10] < .008
    assert tempo_map(.1 + np.arange(24) * .5, .5, .1, support) is None


def test_two_bar_pass_needs_repeated_support_and_respects_phrase_labels():
    beats = np.arange(.1, 16, .5)
    probs = np.zeros((2, 16 * 25))
    xy = np.rint(beats[4::8] * 25).astype(int)
    probs[:, xy[0]] = .99
    mono = np.zeros(16000)
    assert phrase_choice(mono, 1000, beats, None, probs, 25) == (0, 0)
    probs[:, xy] = .90
    assert phrase_choice(mono, 1000, beats, None, probs, 25) == (4, .90)
    assert phrase_choice(mono, 1000, beats, beats[::8], probs, 25) == (0, 1)
    probs[0, xy] = 0
    probs[0, xy - 50] = .3
    assert phrase_choice(mono, 1000, beats, None, probs, 25) == (0, 0)


def test_rescue_uses_only_a_coherent_second_opinion_of_comparable_length():
    from beat_detect.detectors import _choose_pulse
    reference = np.arange(.1, 24, .5)
    # Excess subdivisions, a different pulse in a few gaps.
    noisy = np.sort(np.r_[reference, reference[::3] + .15])
    primary = noisy, noisy[::4]
    other = reference, reference[::4]
    assert np.array_equal(_choose_pulse(primary, other)[0], reference)
    assert np.array_equal(_choose_pulse(primary, (reference[:18], reference[:18:4]))[0], noisy)
    # A single omitted event is fine.
    assert np.array_equal(_choose_pulse((np.delete(reference, 2), other[1]), other)[0],
                          np.delete(reference, 2))


def test_slow_track_needs_supported_intervening_bars_to_double():
    from beat_detect.detectors import _choose_pulse
    ticks = np.arange(.02, 25, .96)
    primary = ticks, ticks[::4]
    assert np.array_equal(_choose_pulse(primary, primary)[1], ticks[::4])
    assert np.array_equal(_choose_pulse(primary, (ticks, ticks[1::2]))[1], ticks[::4])
    assert np.array_equal(_choose_pulse(primary, (ticks, ticks[::2]))[1], ticks[::2])


def test_cuts_keep_the_labelled_phase_even_before_clip_start():
    from beat_detect.evaluate import cuts
    ref = dict(spc=.5, count_one_s=.04, raw=.09)
    cases = list(cuts(ref, np.arange(12000), 1000))
    assert len(cases) == 8
    assert [i for i, _, _ in cases] == list(range(1, 9))
    for i, shifted, _ in cases:
        assert shifted["count_one_s"] == pytest.approx((1.27 - i) * .5)
        assert shifted["raw"] - shifted["count_one_s"] == pytest.approx(.05)
    assert ref["count_one_s"] == .04


@pytest.mark.parametrize("bad", [np.array([[np.inf]]), np.full((2, 30), -1), np.zeros(30)])
def test_rejects_invalid_phrase_scores(bad):
    with pytest.raises(ValueError):
        Evidence(np.array([]), np.array([]), phrase_scores=bad).validate(10)
