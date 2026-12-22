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

The default [Beat This!](https://github.com/CPJKU/beat_this) backend runs final0 and small0 on the same spectrogram. Both checkpoints ship in the CPU image.

1. **Pulse.** The primary supplies beat times. The second tracker can recover a steady pulse when the first repeatedly misses subdivisions or reports a very slow tempo with evidence of intervening bars. A sustained tempo drift enables a local time map. Nearby supporting beats can refine the map.
2. **Downbeat.** In 4/4 a bar starts every four beats. When models disagree, an alternative needs stronger mean and median bass attacks across at least four bars to override the aggregate vote. Disagreement stays visible.
3. **Eight.** A bar start can be 1 or 5. Inspired by [Beyond the Beats](https://zenodo.org/records/17502539), a second pass compresses time on the mel spectrogram so the half-time pulse falls near 120 BPM. The two models can then vote on which bar starts the pair. This vote requires agreement across pairs and cannot change the tempo. A trained phrase model can take precedence. The fallback looks for changes in musical energy. Ambiguous passages keep the earlier bar with a check prompt. Neither confidence score is a calibrated probability. Choreographers can choose a different 1.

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

Input is mono float audio at 22,050 Hz. Event arrays are ordered one-dimensional NumPy arrays of seconds from clip start, including any silence. Bars can be empty. Optional `phrase_starts` are starts of eights. `supporting_beats` can supply a second pulse estimate. Soft evidence uses `downbeat_scores` and `fps`, or `phrase_scores` and `phrase_fps`. Each score matrix has shape (models, frames) with probabilities in [0, 1]. Compensate any model delay in the adapter. One instance is cached per process. Use `fit_evidence` to replay inference without rerunning the model.

To replace just the downbeat estimator inside `detect`, choose an explicit base so the configured plug-in cannot recursively load itself.

```python
from dataclasses import replace
from beat_detect import get_detector

base = get_detector("beat-this").detect(mono, sample_rate)
bars = self.predict_bars(mono, sample_rate, base.beats)
return replace(base, downbeats=bars, downbeat_scores=None)
```

Clear the old soft scores when returning event times only. To replace just the phrase head, use `beat-this-single-pass` and `replace(base, phrase_starts=eights)`. See the distribution discovery test in [test_detectors.py](python/tests/test_detectors.py).

Install the package and bake its weights into `beat_image` in `services/motion-api/modal_app.py`. Set `STEPWISE_BEAT_DETECTOR=my_model` in the deploy shell. This is operator configuration only. Built-ins are `beat-this` (default), `beat-this-single-pass` (no second pass for eights) and `beat-this-small` (one checkpoint). Revert that setting and redeploy to roll back. Existing lessons and local edits stay unchanged.

## Compare

To repeat the [earlier benchmark](../../docs/research/downbeat-bench.md) on the current player, use a fresh output directory. The harness now follows the audible tempo map. The model suffix changes only the bar vote. Pulse and phrase use the same checkpoints in each run. Use `STEPWISE_BEAT_DETECTOR=beat-this-bars-final2+small2` to try the alternate pair in a deployment. The image includes both pairs. The offline `all6` variant needs two more checkpoints.

```sh
cd python
uv run --with mir_eval python bench/bench.py --ours ~/.stepwise-clips \
  --models ours,ours-final2+small2,ours-final0+final2+small0+small2 --out /tmp/stepwise-bars
```

Use the dedicated evaluation for starts at different points in the music.

```sh
cd python
uv sync
uv run pytest
uv run python -m beat_detect.evaluate ~/.stepwise-clips --cuts \
  --model beat-this --model beat-this-single-pass --model beat-this-small \
  --output /tmp/stepwise-comparison.json
```

Supply `--labels path.json` for another set in the format of `evaluation/labels/count_one.json`. Missing files and copied annotations are excluded. Check the denominator. The command scores tempo within 4%, then bar phase modulo four and exact eight phase modulo eight within 70 ms of a reference pulse. It reports the fitted line and the actual playback grid separately. The raw reference may be a tap or an option selection. The other labels were snapped to an earlier fitted grid. These offsets measure agreement with an existing reference. Speaker latency needs a separate measurement.

`--cuts` tests different starts within the same recording. Keep those related samples separate from full songs. The ten recorded fixtures have model evidence and bass accents only. They test bar selection, without the music needed to test the phrase heuristic. For a full timeline comparison against MIDI, see [measure_pulse.py](../../evaluation/measure_pulse.py). Reserve new songs with independently annotated beat times and eights for a release comparison.
