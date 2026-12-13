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
