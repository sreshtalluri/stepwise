"""select_dancers on synthetic tracks: two dancers in front of a still crowd,
a walker passing behind a solo, a low-confidence ghost, and the cap."""
import numpy as np

from dancer_select import select_dancers

FPS, W, H, N = 15.0, 576, 1024, 300
rng = np.random.default_rng(0)


def person(cx, top, height, move, conf=0.95, frames=range(N)):
    """(frame -> (box, kps)). `move` is limb swing in box heights."""
    out = {}
    base = rng.uniform(-0.25, 0.25, (17, 2))
    for f in frames:
        swing = move * np.sin(f / FPS * 2 * np.pi * 1.5 + np.arange(17))[:, None]
        rel = base + swing + rng.normal(0, 0.003, (17, 2))
        k = np.column_stack([cx + rel[:, 0] * height, top + height / 2 + rel[:, 1] * height, np.full(17, conf)])
        out[f] = (np.array([cx - height / 4, top, cx + height / 4, top + height]), k)
    return out


def clip(people: dict, n=N) -> list:
    raw = []
    for f in range(n):
        here = [(t, p[f]) for t, p in people.items() if f in p]
        raw.append({"boxes": np.array([b for _, (b, _) in here]).reshape(-1, 4),
                    "keypoints": np.array([k for _, (_, k) in here]).reshape(-1, 17, 3),
                    "track_ids": np.array([t for t, _ in here], dtype=np.int64)})
    return raw


def run(people, n=N):
    return select_dancers(clip(people, n), list(people), FPS, W)


def test_dancers_in_front_of_a_still_crowd():
    people = {1: person(220, 400, 450, 0.06), 2: person(360, 410, 430, 0.05)}
    for i in range(15):  # audience: smaller, higher in frame, barely moving
        people[10 + i] = person(30 + i * 35, 250, 220, 0.003)
    main, extra, _ = run(people)
    assert main == [1, 2]
    assert len(extra) == 15


def test_walker_behind_a_solo_is_an_extra():
    people = {1: person(288, 300, 500, 0.05),
              2: person(520, 330, 380, 0.05, conf=0.75, frames=range(100, 150))}
    main, extra, d = run(people)
    assert main == [1] and extra == [2]
    assert next(x for x in d if x["track"] == 2)["reason"] == "background"


def test_low_confidence_ghost_is_dropped_even_if_central():
    people = {1: person(200, 300, 500, 0.05), 2: person(330, 300, 480, 0.05, conf=0.35)}
    main, extra, d = run(people)
    assert main == [1]
    assert next(x for x in d if x["track"] == 2)["reason"] == "low_confidence"


def test_cap_turns_the_rest_into_extras_not_a_refusal():
    people = {i: person(40 + i * 60, 300, 450, 0.05) for i in range(1, 9)}
    main, extra, _ = select_dancers(clip(people), list(people), FPS, W, max_main=6)
    assert len(main) == 6 and len(extra) == 2


def test_a_waiting_battler_is_main_but_a_still_bystander_is_not():
    """Moderate motion from a second participant stays visible."""
    people = {1: person(200, 300, 500, 0.06),
              2: person(400, 310, 480, 0.033)}
    for i in range(10):
        people[10 + i] = person(30 + i * 50, 200, 200, 0.003)
    main, extra, d = run(people)
    assert main == [1, 2], d[:3]
    # A parent standing still beside a solo: as big and present, but barely moving.
    main, _, d = run({1: person(200, 300, 500, 0.06), 2: person(420, 300, 500, 0.003)})
    assert main == [1]
    assert next(x for x in d if x["track"] == 2)["reason"] == "not_dancing"


def test_a_still_solo_is_not_counted():
    main, extra, _ = run({1: person(288, 300, 500, 0.0)})
    assert main == [] and extra == [1]


def test_no_tracks():
    assert select_dancers(clip({}), [], FPS, W) == ([], [], [])


def burst_person(active, joints=range(5, 17), n=600, conf=0.95):
    """A mostly still track with a short interval of limb movement."""
    out = person(400, 310, 480, 0.0, frames=range(n))
    joints = np.array(list(joints))
    for f in active:
        _, k = out[f]
        phase = f / FPS * 2 * np.pi * 1.5 + joints
        k[joints, 0] += 480 * 0.12 * np.sin(phase)
        k[joints, 1] += 480 * 0.12 * np.cos(phase)
        k[joints, 2] = conf
    return out


def test_a_four_second_solo_after_waiting_qualifies():
    people = {1: person(200, 300, 500, 0.06, frames=range(600)),
              2: burst_person(range(480, 540)),
              3: burst_person(range(480, 495)),
              4: burst_person(range(480, 510))}
    main, extra, decisions = run(people, n=600)
    assert main == [1, 2] and extra == [3, 4], decisions


def test_a_long_waiter_with_a_single_moving_arm_does_not_qualify():
    main, extra, decisions = run({1: burst_person(range(480, 540), joints=[7, 9])}, n=600)
    assert main == [] and extra == [1], decisions


def test_a_burst_needs_confident_limb_motion():
    main, extra, decisions = run({1: burst_person(range(480, 540), conf=0.4)}, n=600)
    assert main == [] and extra == [1], decisions


def test_a_fragmented_burst_does_not_count_as_sustained_motion():
    dancer = burst_person(range(480, 555))
    for f in range(480, 555, 2):
        del dancer[f]
    main, extra, decisions = run({1: dancer}, n=600)
    assert main == [] and extra == [1], decisions


def test_common_translation_and_scale_changes_do_not_qualify():
    spectator = person(400, 310, 480, 0.0, frames=range(600))
    for f in range(480, 540):
        _, k = spectator[f]
        phase = f / FPS * 2 * np.pi * 1.5
        center = np.array([400, 550])
        k[:, :2] = center + (k[:, :2] - center) * (1 + 0.25 * np.sin(phase))
        k[:, :2] += 480 * 0.12 * np.cos(phase)
    main, extra, decisions = run({1: spectator}, n=600)
    assert main == [] and extra == [1], decisions


def test_a_short_noisy_pose_interval_does_not_qualify():
    spectator = person(400, 310, 480, 0.0, frames=range(600))
    noise = np.random.default_rng(0)
    for f in range(480, 540):
        _, k = spectator[f]
        k[:, :2] += noise.normal(0, 480 * 0.015, (17, 2))
    main, extra, decisions = run({1: spectator}, n=600)
    assert main == [] and extra == [1], decisions
