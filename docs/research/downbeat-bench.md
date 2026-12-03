# Downbeat model benchmark (2026-12-03)

**Short answer: keep `propose.py`. No model we can run beats it on our clips.
What's left to fix is 1 vs 5, and no beat model solves that.** Every model gets
the tempo right on our 11 labelled clips, and `propose.py` puts count 1 on a
bar downbeat 10/11 times, more than any single model. Count 1 *of the eight*
(1 vs 5) is a coin flip for every model (4–6/11). A simple energy rule on top
of our grid gets 7/11, which on 11 clips is not distinguishable from luck.

Harness: `packages/beat-detect/python/bench/bench.py` (how to run is in its
docstring). It writes a CSV and a markdown report per model x clip. Results
below come from a CPU run on an M-series Mac. No GPU was used.

## Sets

| set | clips | labels | licence / where |
|---|---|---|---|
| **ours** | 11 lessons: the 10 in `evaluation/labels/count_one.json` + one more owner tap from that lesson's labels file on the results Volume (`lesson-b0d0`, a bar off from the detector) | count 1 + the grid (constant BPM) the owner confirmed | People's videos. Kept in a local scratch folder only, never committed. |
| **gtzan** | 100 (10 per genre) | GTZAN-rhythm beats + downbeats (Marchand & Peeters) via `TempoBeatDownbeat/gtzan_tempo_beat` | Audio: GTZAN (copyrighted excerpts, research use, no licence). Annotations: no licence file. Scratch only. **Held out from every Beat This! checkpoint**, and from madmom and allin1 training. |
| ballroom | not run | CPJKU BallroomAnnotations | The MTG audio URL no longer serves the archive. It's also in Beat This!'s and madmom's training data, so it wouldn't be a fair test. |

Reference beats for **ours** are the owner's constant grid, so beat F
understates every model on the two clips whose tempo moves (solo-07 drifts
125→130, tiktok-44s has two tempos). Only count 1 is truly hand-labelled.

## Results: our 11 clips

| model | beat F | downbeat F | CMLt | tempo ok | bar downbeat ok | count 1 of 8 ok |
|---|---|---|---|---|---|---|
| **ours** (propose.py: final0+small0 soft scores, robust grid) | **0.96** | **0.87** | 0.96 | 11/11 | **10/11** | 5/11 |
| ours + energy 1-vs-5 rule | 0.96 | 0.87 | 0.96 | 11/11 | 10/11 | **7/11** |
| ours + allin1 sections + energy | 0.96 | 0.87 | 0.96 | 11/11 | 10/11 | 7/11 (identical picks) |
| Beat This! final0 | 0.94 | 0.85 | 0.94 | 11/11 | 8/11 | 5/11 |
| final1 / final2 | 0.94 / 0.95 | 0.86 / 0.88 | | 11/11 | 8/11 | 5/11 |
| small0 / small1 / small2 | 0.94 / 0.89 / 0.94 | 0.86 / 0.81 / 0.84 | | 11/11 | 7 / 8 / 7 of 11 | 5 / 6 / 4 of 11 |
| any checkpoint + DBN (55–215) | 0.88–0.96 | 0.82–**0.94** (small0) | | 10–11/11 | 8/11 | 5–6/11 |
| any checkpoint + DBN 70–180 | same as DBN to 2 decimals | | | | | |
| madmom RNN+DBN (non-commercial) | 0.94 | 0.67 | 0.94 | 11/11 | 6/11 | 4/11 |
| allin1 (NATTEN shim, see below) | 0.85 | 0.67 | 0.69 | 8/11 (3 half-time) | 7/11 | 4/11 |
| allin1 + its sections pick 1 vs 5 | 0.85 | 0.67 | 0.69 | 8/11 | 7/11 | 6/11 |

Median beat offset vs the owner's grid: ours and final0 0–1 ms, final1/2
4–5 ms, small* 8–11 ms, madmom 5 ms, allin1 10 ms. That's partly circular:
the grid was fitted through final0's beats.

Per clip (tempo class; `1✓` right count 1, `5✗` right bar but the 5, `bar✗`
not on a downbeat; then downbeat F):

| model | solo-01 | solo-02 | group-synced-01 | solo-07 | bhangra | choreo-kinjaz | hoodie-followcam | mirror | mirror-cut-12s | tiktok-44s | lesson-b0d0 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ours | ok 1✓ 1.00 | ok 1✓ 1.00 | ok 1✓ 1.00 | ok bar✗ 0.00 | ok 5✗ 1.00 | ok 1✓ 1.00 | ok 5✗ 1.00 | ok 5✗ 1.00 | ok 1✓ 1.00 | ok 5✗ 0.54 | ok 5✗ 1.00 |
| ours+energy8 | ok 1✓ 1.00 | ok 1✓ 1.00 | ok 1✓ 1.00 | ok bar✗ 0.00 | ok 1✓ 1.00 | ok 5✗ 1.00 | ok 1✓ 1.00 | ok 5✗ 1.00 | ok 5✗ 1.00 | ok 1✓ 0.54 | ok 1✓ 1.00 |
| bt-final0 | ok 1✓ 1.00 | ok 1✓ 0.97 | ok 1✓ 0.97 | ok bar✗ 0.00 | ok bar✗ 0.95 | ok 1✓ 1.00 | ok 5✗ 1.00 | ok 5✗ 1.00 | ok 1✓ 1.00 | ok bar✗ 0.48 | ok 5✗ 1.00 |
| bt-small0-dbn | ok 1✓ 1.00 | ok 1✓ 1.00 | ok 1✓ 0.97 | ok 1✓ 0.92 | ok bar✗ 0.95 | ok 1✓ 1.00 | ok 5✗ 1.00 | ok 5✗ 1.00 | ok bar✗ 0.93 | ok bar✗ 0.61 | ok 5✗ 1.00 |
| bt-final2-dbn | ok 1✓ 1.00 | ok 1✓ 1.00 | ok 1✓ 0.97 | ok bar✗ 0.00 | ok 1✓ 1.00 | ok 1✓ 1.00 | ok 5✗ 1.00 | ok 5✗ 1.00 | ok bar✗ 0.93 | ok bar✗ 0.54 | ok 5✗ 1.00 |
| madmom-dbn | ok 1✓ 1.00 | ok 1✓ 1.00 | ok bar✗ 0.00 | ok bar✗ 0.92 | ok 5✗ 0.97 | ok 1✓ 1.00 | ok bar✗ 0.00 | ok bar✗ 0.00 | ok 1✓ 1.00 | ok bar✗ 0.50 | ok 5✗ 1.00 |
| allin1 | ok 5✗ 0.95 | ok 5✗ 0.97 | ok bar✗ 0.00 | ok bar✗ 0.83 | ok 1✓ 0.94 | ok 1✓ 1.00 | ok 5✗ 1.00 | half 1✓ 0.62 | half 1✓ 0.73 | half bar✗ 0.33 | ok bar✗ 0.00 |
| allin1+sections | ok 1✓ 0.95 | ok 1✓ 0.97 | ok bar✗ 0.00 | ok bar✗ 0.83 | ok 1✓ 0.94 | ok 5✗ 1.00 | ok 1✓ 1.00 | half 1✓ 0.62 | half 1✓ 0.73 | half bar✗ 0.33 | ok bar✗ 0.00 |

## Results: GTZAN (100 clips, held out)

| model | beat F | downbeat F | CMLt | AMLt | tempo Acc1 | Acc2 | first downbeat on a bar |
|---|---|---|---|---|---|---|---|
| ours | 0.82 | 0.67 | 0.77 | 0.86 | 0.82 | 0.93 | 0.65 |
| ours + energy / + allin1 sections | 0.82 | 0.67 | 0.77 | 0.86 | 0.82 | 0.93 | 0.69 / 0.70 |
| Beat This! final0 | **0.89** | 0.73 | 0.81 | 0.91 | 0.83 | 0.96 | 0.63 |
| final0 + DBN | 0.88 | 0.72 | 0.83 | 0.93 | 0.88 | 0.97 | 0.72 |
| final2 + DBN | **0.89** | **0.74** | **0.84** | **0.94** | **0.89** | **0.98** | 0.72 |
| small2 + DBN | 0.86 | **0.74** | 0.79 | 0.90 | 0.84 | 0.95 | **0.73** |
| any + DBN 70–180 | 0.83–0.85 | 0.66–0.71 | 0.71–0.74 | | 0.74–0.78 | | 0.66–0.71 |
| madmom RNN+DBN | 0.86 | 0.58 | 0.75 | 0.92 | 0.80 | 0.98 | 0.56 |
| allin1 | 0.78 | 0.62 | 0.67 | 0.82 | 0.76 | 0.90 | 0.64 |

The dance-like genres (disco, hiphop, pop, reggae; 40 clips) look much more
like our clips. There ours scores beat F 0.96, downbeat F 0.87, Acc1 0.93 and
bar 0.88. final0 scores 0.97 / 0.86 / 0.93 / 0.82, final2+DBN 0.96 / 0.88 /
0.93 / 0.88, small2+DBN 0.95 / 0.89 / 0.88 / 0.90, allin1 0.92 / 0.84 / 0.80 /
0.88, and madmom 0.90 / 0.67 / 0.72 / 0.62. All three of ours' tempo misses
there are double-time *references* (disco 230 BPM, reggae 207). A dancer
counts those at 115 and 103, which is what the models gave. Blues, classical
and jazz are where everything falls apart (downbeat F 0.3–0.6). They don't
matter for us.

## What it says

- **Tempo octave (98 vs 130, half/double).** On our 11 clips every model gets
  the tempo right except allin1 (half-time on the three ~150 BPM clips). On
  the unlabelled 98-vs-130 lesson (job 614b), every model and every DBN
  variant says ~97–98 BPM. **The DBN, with or without the 70–180 limit, does
  not change the tempo there.** So 98-vs-130 isn't a model-choice problem; we
  don't know which tempo is right until someone labels it. On GTZAN the 70–180
  limit *hurts* (Acc1 0.88 → 0.78), because it forces songs annotated below
  70 into double time. Don't ship it.
- **Bar downbeat.** `propose.py`'s grid plus averaged soft downbeat scores
  (10/11) beats every model's own "first downbeat" (6–8/11). The raw models
  lose clips at the start: on mirror-cut-12s and bhangra, downbeat F is
  0.93–0.95, yet the first downbeat is off the bar. On bhangra that's a
  3-beat pickup (downbeat-models.md). On mirror-cut-12s it's probably the same
  kind of thing, but not checked. The DBN on its own adds
  little on our clips. On GTZAN, final2/small2 + DBN have the best downbeat F
  (0.74 vs final0's 0.73) and bar 0.72–0.73 vs 0.63 without the DBN.
  **Cheap next step:** feed final2 + small2 (or all six checkpoints) into
  `_count_one`'s soft-score average instead of final0 + small0. It's the same
  code with more opinions, and needs no DBN, so no madmom in the image.
- **solo-07** (the known miss): only small0 (with or without DBN) gets its bar
  right. Every final checkpoint is half a bar off.
- **1 vs 5.** No model knows the eight. allin1's sections moved 1-vs-5 from
  4/11 to 6/11. Our energy rule moved it from 5/11 to 7/11, and adding allin1
  sections to it changed no pick (these clips are 12–48 s and have 0–2 section
  boundaries). By chance alone, 7/11 or better happens about 27% of the time.
  **This needs labels (the ~100 owner labels already planned) or the dancers'
  motion, not another beat model.**
- **Mid-song changes.** On tiktok-44s (two tempos) every model's downbeat F
  is about 0.5 against a one-tempo reference. On solo-07 (drift) final*
  scores 0.00 and small0+DBN 0.92. These are reference limits as much as
  model failures. Per-beat labels would separate the two.
- **allin1** is slowest: about 30–60 s per clip on CPU because of demucs. It
  needs NATTEN, which has no macOS build for its old API, so it ran through a
  pure-torch NATTEN shim written for this benchmark (scratch, not in the
  repo). Its weights licence is not stated. It's worse than Beat This! on
  every metric here.

## Honest limits

11 labelled clips: one clip changes a rate by 9 points. The 1-vs-5 results
are within chance. GTZAN is 10 clips per genre and older studio music, not
TikTok audio. The ours reference grid is final0-fitted, so beat F and offset
there slightly favour final0 and ours.
