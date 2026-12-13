"""Deterministic articulated 2D tracks. No recordings in these tests."""

import numpy as np

from choreography import group_routines
from dancer_select import select_dancers
from test_dancer_select import clip, FPS, W, N


def perform(cx, *, style=0, delay=0, scale=1, path=None, frames=range(N), variance=0.006, split_at=0):
    rng = np.random.default_rng(round(cx))
    line = cx if path is None else path
    out = {}
    for i in frames:
        t = (i - delay) / FPS
        p = 2 * np.pi * t
        wave = np.sin(p)
        side = np.cos(p / 2)
        neck = np.array([0.1 * side, -1])
        joints = np.zeros((17, 2))
        joints[:5] = neck + [0, -0.45]
        alt = style if i >= split_at else 0
        for sign in (-1, 1):
            j = 5 + int(sign > 0)
            shoulder = joints[j] = neck + [sign * 0.4, 0]
            arm = sign * (0.7 + 1.18 * np.sin(p + sign * 0.33))
            if alt == 1:
                arm = sign * (0.7 - 1.18 * np.sin(p + sign * 0.33))
            elbow = joints[j + 2] = shoulder + np.array([np.sin(arm), np.cos(arm)]) * 0.62
            joints[j + 4] = elbow + np.array([np.sin(arm + 0.6), np.cos(arm + 0.6)]) * 0.53
            hip = joints[j + 6] = np.array([sign * 0.25, 0])
            knee = joints[j + 8] = hip + [0.16 * wave, 0.86 - 0.13 * abs(wave)]
            joints[j + 10] = knee + [sign * 0.2 - 0.22 * side, 0.85]
        h = 120 * scale
        x = (line(i) if callable(line) else line) + 0.25 * h * side
        pos = joints * h + [x, 600 + h * wave * 0.12] + rng.normal(0, variance * h, joints.shape)
        out[i] = (np.array([x - h, 600 - 1.6 * h, x + h, 600 + 1.95 * h]),
                  np.column_stack((pos, np.full(17, 0.94))))
    return out


def groups(people):
    raw = clip(people)
    main, _, records = select_dancers(raw, list(people), FPS, W)
    assert len(main) == len(people)
    return group_routines(raw, [r["track"] for r in records], FPS)


def test_nine_people_one_sequence_before_the_mesh_budget():
    routines = groups({i: perform(48 + 55 * i, scale=0.78 + 0.04 * i) for i in range(9)})
    assert len(routines) == 1 and set(routines[0]["members"]) == set(range(9))
    assert routines[0]["lead"] == routines[0]["members"][0]


def test_two_parts_despite_same_footwork_and_tempo():
    found = groups({1: perform(100), 2: perform(205, delay=2, scale=0.82),
                    3: perform(320, style=1), 4: perform(450, style=1, delay=-1)})
    assert sorted(sorted(g["members"]) for g in found) == [[1, 2], [3, 4]]


def test_a_shared_start_is_not_enough():
    assert len(groups({1: perform(90), 2: perform(220, style=1, split_at=N // 2)})) == 2


def test_alternating_solos_without_overlap_keep_two_choices():
    assert len(groups({1: perform(90, frames=range(145)), 2: perform(310, frames=range(165, N))})) == 2


def test_late_entrance_counts_once_and_can_offer_a_different_part():
    # The second part is visible for only the last 3.5 s of a 20 s video.
    late = range(N - 53, N)
    together = groups({1: perform(200), 2: perform(410, frames=late)})
    assert together == [{"lead": 1, "members": [1, 2]}]
    assert len(groups({1: perform(200), 2: perform(410, frames=late, style=1)})) == 2


def test_short_common_transition_is_not_a_shared_routine():
    found = groups({1: perform(90, frames=range(175)), 2: perform(310, frames=range(125, N))})
    assert len(found) == 2


def test_agreement_survives_short_occlusion_and_changing_places():
    found = groups({1: perform(120, path=lambda i: 320 + 170 * np.cos(i / 44)),
                    2: perform(485, path=lambda i: 320 - 170 * np.cos(i / 44),
                               frames=[i for i in range(N) if i < 100 or i > 142],
                               variance=0.03, delay=1)})
    assert found == [{"lead": 1, "members": [1, 2]}]


def test_fast_pulse_at_old_half_second_lag_is_visible():
    # Exactly repeated every half second. The second lag catches the swing.
    raw = clip({1: perform(300)})
    raw = [raw[(i % 8) * 2] for i in range(N)]
    main, _, _ = select_dancers(raw, [1], 16, W)
    assert main == [1]


def test_passing_and_stationary_tracks_are_not_members():
    passing = perform(310, path=lambda i: W * (i - 50) / 105, frames=range(50, 155))
    raw = clip({1: perform(120), 2: passing})
    main, extra, _ = select_dancers(raw, [1, 2], FPS, W)
    assert main == [1] and extra == [2]
