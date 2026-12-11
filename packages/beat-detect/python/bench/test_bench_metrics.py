"""Our count-1 and tempo metrics (pure numpy, so CI runs them without mir_eval)."""
import numpy as np

from bench import median_offset_ms, phase_hit, tempo_class


def test_tempo_class_names_the_usual_confusions():
    assert tempo_class(121, 120) == "ok"
    assert tempo_class(240, 120) == "double"
    assert tempo_class(60, 120) == "half"
    assert tempo_class(130, 98) == "4:3"  # job 614b
    assert tempo_class(100, 120) == "other"


def test_phase_hit_tells_count_one_from_five():
    spc, one = 0.5, 1.0
    assert phase_hit(1.0 + 8 * spc + 0.05, one, spc, 8)  # next eight, 50 ms late
    assert not phase_hit(1.0 + 4 * spc, one, spc, 8)  # the 5
    assert phase_hit(1.0 + 4 * spc, one, spc, 4)  # still a bar downbeat
    assert not phase_hit(1.0 + 0.1, one, spc, 4)  # 100 ms off


def test_median_offset_is_signed_and_ignores_far_beats():
    ref = np.arange(0, 10, 0.5)
    assert abs(median_offset_ms(ref + 0.02, ref) - 20) < 1e-6
    assert abs(median_offset_ms(np.r_[ref - 0.03, 7.25], ref) + 30) < 1e-6
