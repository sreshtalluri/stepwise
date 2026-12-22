import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from evaluation.review_timing import main, review


def example(one=0, period=0.5, suggested=None, corrected=None):
    return {
        "format": "stepwise.timing.v1",
        "duration_s": 20,
        "suggested": suggested,
        "corrected": corrected or {"count_one_s": one, "seconds_per_count": period},
    }


class TimingReviewTests(unittest.TestCase):
    def setUp(self):
        self.fixed = {"count_one_s": 0, "seconds_per_count": 0.5}

    def test_no_suggestion(self):
        result = review(example())
        self.assertEqual(result.phase, "no suggestion")
        self.assertIsNone(result.error_s)
        self.assertIsNone(result.tempo)

    def test_phase_modulo_eight(self):
        for time, phase, shift in [
            (0, "same phase", 0), (4, "same phase", 0),
            (2, "1/5 swap", 4), (6, "1/5 swap", 4),
            (1.5, "other phase shift", 3),
        ]:
            with self.subTest(time=time):
                result = review(example(time, suggested=self.fixed))
                self.assertEqual((result.phase, result.shift_beats), (phase, shift))
                self.assertEqual(result.error_s, 0)
        negative = review(example(0, suggested={"count_one_s": 0.5, "seconds_per_count": 0.5}))
        self.assertEqual(negative.shift_beats, 7)

    def test_offbeat_is_independent_of_phase(self):
        result = review(example(2.07, suggested=self.fixed))
        self.assertEqual(result.phase, "1/5 swap")
        self.assertFalse(result.offbeat)
        result = review(example(2.08, suggested=self.fixed))
        self.assertEqual(result.phase, "1/5 swap")
        self.assertTrue(result.offbeat)
        self.assertAlmostEqual(result.error_s, 0.08)
        early = review(example(1.92, suggested=self.fixed))
        self.assertTrue(early.offbeat)
        self.assertAlmostEqual(early.error_s, -0.08)

    def test_variable_timing_interpolation_and_extrapolation(self):
        variable = {"count_one_s": 0.20, "seconds_per_count": 0.5,
                    "beat_times_s": [0, 0.40, 0.85, 1.45, 2.15, 2.95]}
        # The suggestion anchor is index 0.5. Four beats later is 2.55s.
        result = review(example(2.61, suggested=variable))
        self.assertEqual(result.phase, "1/5 swap")
        self.assertAlmostEqual(result.error_s, 0.06)
        self.assertFalse(result.offbeat)
        result = review(example(2.63, suggested=variable))
        self.assertTrue(result.offbeat)
        extrapolated = review(example(5.75, suggested=variable))
        self.assertEqual(extrapolated.phase, "same phase")
        self.assertAlmostEqual(extrapolated.error_s, 0)

    def test_bpm_ratio_and_tempo_classes(self):
        for ratio, category in [(0.98, "within 2%"), (1.02, "within 2%"),
                                (0.97, "other tempo change"), (1.03, "other tempo change"),
                                (0.5, "half tempo"), (2, "double tempo")]:
            with self.subTest(ratio=ratio):
                result = review(example(period=0.5 / ratio, suggested=self.fixed))
                self.assertEqual(result.tempo, category)
                self.assertAlmostEqual(result.tempo_change, ratio - 1)

    def test_invalid_examples(self):
        cases = [
            {**example(), "format": "v2"},
            {**example(), "duration_s": True},
            {**example(), "duration_s": 0},
            {**example(), "duration_s": float("nan")},
            {**example(), "corrected": None},
            example(one=-1), example(one=21), example(period=0), example(period=float("inf")),
            example(corrected={**self.fixed, "beat_times_s": [0]}),
            example(corrected={**self.fixed, "beat_times_s": [0, 0]}),
            example(corrected={**self.fixed, "beat_times_s": [0, True]}),
            example(suggested={**self.fixed, "beat_times_s": None}),
            {**example(), "url": "private"},
        ]
        for case in cases:
            with self.subTest(case=case):
                with self.assertRaises(ValueError):
                    review(case)

    def test_cli_outputs_ordinals_and_aggregate(self):
        with tempfile.TemporaryDirectory() as directory:
            first = Path(directory) / "private-link.json"
            second = Path(directory) / "other-private.json"
            first.write_text(json.dumps(example(2.08, suggested=self.fixed)), encoding="utf-8")
            second.write_text(json.dumps(example()), encoding="utf-8")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                self.assertEqual(main([str(first), str(second)]), 0)
            output = stdout.getvalue()
            self.assertIn("Example 1: 1/5 swap", output)
            self.assertIn("Example 2: no suggestion", output)
            self.assertIn("1/1 offbeat", output)
            self.assertIn("2 examples, 1 compared", output)
            self.assertNotIn("private", output)

    def test_cli_validates_all_inputs_before_printing(self):
        with tempfile.TemporaryDirectory() as directory:
            first = Path(directory) / "valid.json"
            second = Path(directory) / "private-link.json"
            first.write_text(json.dumps(example()), encoding="utf-8")
            second.write_text('{"format":"stepwise.timing.v1","format":"duplicate"}', encoding="utf-8")
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                self.assertEqual(main([str(first), str(second)]), 1)
            self.assertEqual(stdout.getvalue(), "")
            self.assertEqual(stderr.getvalue(), "Example 2: invalid or unreadable timing example\n")


if __name__ == "__main__":
    unittest.main()
