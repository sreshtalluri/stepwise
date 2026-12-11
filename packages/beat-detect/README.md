# Beat and count proposals

The pipeline proposes timing for a lesson. Learners can change it. The detector never edits their saved counts.

## Use

```python
from beat_detect import propose_grid

proposal = propose_grid("clip.mp4", clip_duration_s=19.7)
grid = proposal.to_grid()  # countOneS, secondsPerCount, countTotal, optional beatTimesS
```

The player and metronome interpolate the same beat map for sustained drift. Steady music gets a single fitted clock. The nominal count total stays compatible with older readers. The player recomputes visible counts against the actual sample timeline, including pickups.

| Field | What it describes |
|---|---|
| `confidence` | Pulse regularity and coverage. Zero disables the proposal in the service. |
| `count_one_confidence` | Evidence for a bar start in 4/4. Values below 0.5 invite checking. |
| `phrase_contrast` | Evidence for which alternating bar starts an eight. Zero means unresolved. |
| `count_one_alternates`, `alternates` | Other bar phases and tempo candidates |
| `model` | Detector name, version and license |

The default [Beat This!](https://github.com/CPJKU/beat_this) backend runs final0 and small0 on the same spectrogram. Both checkpoints ship in the CPU image. The primary supplies beat times. When the models disagree on the bar, a supported alternate needs stronger mean **and** median bass attacks across four or more bars to win. Disagreement stays visible. A trained phrase head can vote on the first of two bars. Otherwise a change in musical energy can suggest a phrase. A short or ambiguous passage keeps the earlier bar. Neither score is a calibrated probability. A dancer can intentionally count differently from the recording.

## Bring a model

For experiments pass an object with a `ModelInfo` and `detect` to `propose_grid(path, detector=my_detector)`. For deployment package it with a zero-argument factory and an entry point.

```toml
[project.entry-points."stepwise.beat_detectors"]
my_model = "my_package:make_detector"
```

```python
from beat_detect import Evidence, ModelInfo

class MyDetector:
    info = ModelInfo("My model", "weights-v1", "internal")

    def __init__(self, predictor):
        self.predictor = predictor

    def detect(self, mono, sample_rate):
        beats, bars, eights = self.predictor(mono, sample_rate)
        return Evidence(beats, bars, phrase_starts=eights)
```

Input is mono float audio at 22,050 Hz. Event arrays are ordered one-dimensional NumPy arrays of seconds from clip start, including any silence. Bars can be empty. `phrase_starts` is optional. To supply soft evidence, also pass `downbeat_scores` shaped (models, frames) with probabilities in [0, 1] and a frame rate `fps`. Compensate any model delay in the adapter. One instance is cached per process. Use `fit_evidence` to replay inference without rerunning the model.

Install the package and bake its weights into `beat_image` in `services/motion-api/modal_app.py`. Set `STEPWISE_BEAT_DETECTOR=my_model` in the deploy shell. This is operator configuration only. Built-ins are `beat-this` (default) and `beat-this-small`. Revert that setting and redeploy to roll back. Existing lessons and local edits stay unchanged.

## Compare

```sh
cd python
uv sync
uv run pytest
uv run python -m beat_detect.evaluate ~/.stepwise-clips --model beat-this --model beat-this-small
```

Supply `--labels path.json` for another set in the format of `evaluation/labels/count_one.json`. Missing files and copied annotations are excluded. Check the denominator. The command scores tempo within 4%, then bar phase modulo four and exact eight phase modulo eight within 70 ms of a reference pulse. Existing labels were snapped to an earlier fitted grid. The offset measures agreement with that reference, **not** speaker latency or independent onset accuracy. The ten recorded fixtures have model evidence and bass accents only. They test bar selection, without the music needed to test the phrase heuristic. Reserve new songs with independently annotated beat times and eights for a release comparison.
