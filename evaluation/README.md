# Evaluation clips

## Where things live, and why

| What | Where | Why there |
|---|---|---|
| The **manifest** (`clips.yaml`) | **In git** | Text. Diffable, reviewable, and it records *why* each clip exists. |
| The **videos** | **Modal Volume `stepwise-eval`** | Large binaries, and other people's work. Never in git. Every GPU run reads the same bytes without re-downloading. |
| A **local cache** | `~/.stepwise-clips/` | Working copies. Gitignored. |
| **Labels** (`labels/*.json`) | **In git** | Hand-labelled ground truth, including for uploaded lessons that are not in `clips.yaml` (keyed by a short clip name). **Never a job id**: a job id is the lesson's link, anyone holding it can open or remove the lesson, and this repo is public. `labels/count_one.json`: the owner's count 1 (one entry per dance: a label with `method: "copied"` was carried over from another copy of the same dance by /owner, so it is not a second opinion), scored by `packages/beat-detect/python/tests/test_count_one_labels.py`. Never the video. |

The manifest is the artifact that matters. A clip is not "an interesting video" —
it is a **hypothesis about where the pipeline breaks**, and the `why:` field
records that. Six months from now the URL may be dead; the reasoning still tells
you what to replace it with.

## Usage

```sh
uv tool install yt-dlp          # one time
pip install pyyaml              # one time

python evaluation/fetch.py --list       # manifest status
python evaluation/fetch.py solo-03      # fetch one
python evaluation/fetch.py --all        # fetch everything with a URL
python evaluation/fetch.py --status     # what is actually in the Volume
```

Then in a Modal function, mount it alongside the weights:

```python
clips = modal.Volume.from_name("stepwise-eval", create_if_missing=True)

@app.function(volumes={"/weights": weights, "/clips": clips}, gpu=GPU_TIER)
def run_eval(clip_id: str):
    path = f"/clips/{clip_id}.mp4"
```

## Rights — read this before making anything public

Three different situations, and they are not the same:

1. **Private pipeline testing.** Downloading a clip to check whether the
   reconstruction works. Defensible. Keep it in the private Volume, do not
   redistribute, do not commit it.
2. **A public demo.** The landing page shows a live lesson to strangers. This
   needs **explicit permission from the dancer**, recorded in the manifest.
3. **Anything a user uploads.** Their responsibility, stated in the ToS — but
   the upload screen must say it in plain language, once.

Set `rights:` honestly on every entry:

- `untested` — downloaded for private testing, no permission sought. **Never public.**
- `personal-test-only` — deliberately kept private.
- `permission-granted` — the dancer said yes. Record who and when in `notes:`.
- `needs-permission` — earmarked for public use, not cleared yet.

### Retention (legal tracker 35)

The Volume holds other people's videos outside the lessons' 180-day sweep, so it
has its own rule:

1. **A video is kept only while its entry is in `clips.yaml`.** Dropping a clip
   from the set means deleting its entry in the same commit, then running
   `python evaluation/fetch.py --prune` (lists what would go) and
   `python evaluation/fetch.py --prune --yes` (deletes it). The local cache
   `~/.stepwise-clips/` follows the same rule by hand.
2. **`untested` clips are reviewed every six months** (next: 2027-05): each one
   either still earns its place (its `why:` is still a question the pipeline
   needs answered) or its entry goes and the prune removes the video.
3. **An `untested` clip is never used publicly** (above).

Not automated: rule 2 is a calendar entry for the owner, because every clip in
the set is `untested` today and an automatic "delete after N days" would delete
the whole evaluation set. Removal requests reach these clips too: if a dancer
asks, delete the entry and prune.

The `demo-public` entry is the one that must reach `permission-granted`. The
easiest source is the community this is launching into — the dance school, the
DJ's teams. Ask one person, get a yes in writing, and you have a demo clip that
is both legally clean and genuinely from the audience you are building for.

## What the set is designed to check

The core and stress entries track single-dancer reconstruction, difficult
motion, visibility, grounding and timing conditions. `stress-cropped-feet` has
a negative success criterion. No foot should be drawn solid and grounding
should report `none` when feet are outside the frame.

Multiple dancers are supported, including dancers performing different parts.
Controlled crowd checks exercise routine grouping and dancer selection.
Automatic 3D selects up to six routine leads. Additional active dancers remain
selectable in the video, and bystanders are excluded from the cast by default.
The learner can request an excluded person through the "Someone missing?" flow. The
manifest's `violator-crowd` entry is a placeholder for a sourced crowd clip.

Hard cuts can split a dancer's track and existing track reconnection may join
the pieces. Identity continuity through edits remains unreliable. The
`violator-cuts` entry is a placeholder for a sourced edited clip to characterize
that behavior. It records observed handling without assuming a rejection rule.

The `demo-public` entry remains reserved for a clip with explicit permission.

## Crowd regression

Run [measure_groups.py](measure_groups.py) in the motion detector's Python environment with FFmpeg on the path. This needs local copies of `solo-01.mp4`, `solo-02.mp4` and `group-synced-01.mp4` and the RTMO-m checkpoint used by the service. The CPU run used rtmlib 0.0.16, onnxruntime 1.32.0 and bytetracker 0.3.2.

```sh
python evaluation/measure_groups.py "$HOME/.stepwise-clips" \
  "$HOME"/.cache/rtmlib/hub/checkpoints/rtmo-m_*.onnx
python evaluation/measure_groups.py "$HOME/.stepwise-clips" \
  "$HOME"/.cache/rtmlib/hub/checkpoints/rtmo-m_*.onnx --case waiting
```

Each case uses ten seconds at 15 fps. Three scenes use a 3 × 3 grid of tiles. One has eight moving copies and one static person. Another gives half of the moving tiles different choreography. The third has only stationary poses. A fourth scene lines up four copies of a real duet. Small exposure and timing differences between copies test grouping across a slight delay. The test checks membership by screen position and ignores which dancer was chosen to lead. A waiting case builds a 34-second detection timeline in memory from a ten-second composite with the same three tracked bodies in both controls. The moving lead continues, another dancer performs a four-second solo after 15 seconds of standing and then holds still, and a spectator moves for 0.6 seconds. The positive control yields two routines. The negative control removes the solo and yields one routine. Six CPU cases passed. No videos are written or uploaded. These constructed scenes leave natural crowds, moving cameras and serious occlusions for separate review.

## Review count 1 corrections

After setting the downbeat in a lesson, open **Counts and timing** and expand
**Export this timing correction**. **Download timing example** saves one JSON
file on the device. It contains clip duration, the current suggested timing
when available, and the timing the learner chose. Each grid records the first
visible 1 and seconds per count, plus measured beat times for variable tempo.
The file excludes links, lesson and file IDs, names, media and pose data.

Review files locally from the repository root.

```sh
python3 evaluation/review_timing.py /path/to/stepwise-timing*.json
python3 -m unittest evaluation.test_review_timing
```

The report separates 1 and 5 swaps from other shifts within an eight. It
checks the distance to the nearest suggested beat using a 70 ms tolerance
and flags tempo changes over 2%. These are review thresholds. A tempo edit
can also change which beat lands on 1.

Keep volunteered examples separate from the owner-labelled evaluation set.
People are more likely to export a difficult clip. Confirm a correction
against a recording you have permission to use before using it as a label.
The download and review tool send nothing to the service and leave the
detector weights unchanged.

## Independent timing check

[Google's Groove MIDI Dataset v1.0.0](https://magenta.withgoogle.com/datasets/groove) is licensed CC BY 4.0. Its human drummers play electronic kits, with synthesized audio recordings and MIDI metronome ticks. The evaluation uses one native-speed excerpt up to 24 seconds, beginning at 18% of each eligible performance. One-to-one beat and bar matches within 70 ms count as hits. These MIDI references do not label which bar a dancer would call count 1 of an eight. Possible overlap with detector training data is unknown.

From the beat-detect Python environment, point the script at a local copy of the dataset:

```sh
cd packages/beat-detect/python
uv run --with mido python ../../../evaluation/measure_pulse.py /path/to/groove --dataset groove
uv run --with mido python ../../../evaluation/measure_pulse.py /path/to/groove --dataset groove-other
```

The groups are disjoint. Main (`2fa0f1b`) and Studio tied on both sets. The 40 `eval_session` performances gave both builds 40/40 tempos within 4%, 1560/1560 beat matches and 404/404 bar matches, F1 1.000 and 8.7 ms median distance. On the other 25 eligible test files, both builds gave 25/25 tempos within 4%, 1042/1042 beat matches with 1045 estimated (F1 0.999) and 262/262 bar matches with 265 estimated (F1 0.994), with 9.7 ms median distance. These checks supplement the BabySlakh measurements and do not replace them.
