# Practice studio trial evidence

These measurements were taken in the [isolated trial](PREVIEW.md).
Start with the [original lesson](https://stepwise-studio.sreshta-talluri.workers.dev/lesson/side-to-side).
No test recording is included in the repository or public example.

The most useful comparison evidence is how quickly learners can find the right person, hear the correct 1, get a difficult step right and return to it later. The four available owner-labelled clips are too few to give a population accuracy estimate.

## Count 1

The comparison uses the same decoded samples on main at `2fa0f1b` and this branch. An eight in 4/4 has two bar starts. Finding either bar earns credit under “bar”. Only the dancer's labelled 1 earns credit under “eight”. The tolerance is 70 ms on the playback grid and 4% for tempo. Compare the grids people actually hear, including any tempo changes.

| Audio | Method | Tempo | Bar | Eight |
|---|---|---:|---:|---:|
| Four complete clips | Main | 4/4 | 3/4 | 3/4 |
| Same clips | Studio | 4/4 | 4/4 | 4/4 |
| 32 different starts cut from those clips | Main | 32/32 | 25/32 | 13/32 |
| Same starts | Studio | 32/32 | 30/32 | 26/32 |
| Same starts | Studio with alternate bar checkpoints | 32/32 | 25/32 | 24/32 |

The 32 starts are **related samples from four recordings**. Three labels were option selections and one was a tap. The reference grid can favor an earlier detector. Only locally available media with original labels were included. No private production jobs were imported. The [earlier 11-clip results](../research/downbeat-bench.md) have a different denominator.

The second pass looks for evidence that a bar begins a pair, following the idea in [Beyond the Beats](https://zenodo.org/records/17502539). It improved agreement from 22 to 26 eights on the 32 starts. Keep the default final0 and small0 combination for this trial. To compare a replacement, follow the [detector integration guide](../../packages/beat-detect/README.md). The adapter accepts new pulse, downbeat and phrase evidence. Saving a learner's correction takes priority. Use **Counts and timing** to swap 1 and 5, tap a tempo or select an exact start.

### On-device practice

The first estimate is available without a model download. **Refine counts on device** requests about 25 MB of code and weights from the trial site. It runs [Beat This!](https://github.com/CPJKU/beat_this) small0 in a worker. A separate pass compares alternating bars. When evidence is weak, consistent preferences and repeated bright accents can guide the initial choice while **Check 1** stays visible. The learner can swap 1 and 5. Manual edits take priority even if a result arrives during editing.

| Local audio | Estimate | Tempo | Bar | Eight |
|---|---|---:|---:|---:|
| Four complete clips | Quick | 4/4 | 1/4 | 1/4 |
| Same clips | Refined | 4/4 | 4/4 | 4/4 |
| 32 starts relative to the labelled eight | Quick | 32/32 | 8/32 | 4/32 |
| Same starts | Refined | 32/32 | 32/32 | 31/32 |
| 24 excerpts at fixed times, up to 16 s | Quick | 24/24 | 7/24 | 4/24 |
| Same excerpts | Refined | 24/24 | 21/24 | 20/24 |

These are development checks from the **same four recordings**. The labelled starts helped inform the changes. Six additional start times were applied to every recording without using the grid. The one miss among the 32 label-relative starts was four beats off. Do not rank this model against the cloud pipeline from these numbers. The local comparison uses the first channel at 44.1 kHz, a different input and fitter. Reproduce with [the local benchmark](../../apps/web/README.md#on-device-counts).

On `8c95629`, I chose the original duet from Files in Safari on an iPhone 17 Pro simulator. It returned 120.1 BPM and 1.12 s after refinement. The WebKit touch profile and Chromium on an H.264 copy also returned 1.12 s. Browser traces showed no media upload. Model requests began only after tapping the option. Reopening the file reused the timing without downloading the model. A separate three-minute loop of the example completed refinement on the two phone profiles in about 12 seconds on the development Mac. Physical phone speeds will vary.

The correction for local HE-AAC is restricted to observed packet tables, edits and decoded lengths. The iOS simulator placed the original duet's audio 43.5 ms late. Desktop WebKit placed it 117.6 ms early. After correction, cross-correlation against ffmpeg was within a single sample on four original files and an AAC-LC control, in both WebKit environments and Chromium at 44.1 and 48 kHz. The Chromium and control clocks were unchanged. Where feasible, a second decode recovers a missing attack from a temporary copy. If recovery fails or would exceed the memory limit, playback uses the first decode and pads any measured gap with silence. The correction only touches local media. Cloud lessons keep using their own audio.

### Independent timing check

[BabySlakh by Manilow et al.](https://zenodo.org/records/4603844) provides audio and MIDI under CC BY 4.0. Eight mixes had constant tempo and explicit 4/4 starting at zero. For each mix, test three 24-second excerpts, then repeat with a controlled tempo change. One-to-one matches within 70 ms give the following pooled F1 scores. MIDI supplies bar positions but does not label a choreographer's eight.

| Excerpts | Version | Tempo | Beat F1 | Bar F1 |
|---|---|---:|---:|---:|
| Steady | Main | 19/24 | 0.795 | 0.790 |
| Steady | Studio | 24/24 | 0.877 | 0.863 |
| Ramped | Main | 18/24 | 0.434 | 0.388 |
| Ramped | Studio | 21/24 | 0.758 | 0.719 |

Reproduce the current measurements with [measure_pulse.py](../../evaluation/measure_pulse.py) and the [labelled evaluation](../../packages/beat-detect/python/beat_detect/evaluate.py). Changing the bar model or its training data warrants a fresh comparison on unseen songs.

### Electronic drum performances

[Google's Groove MIDI Dataset](https://magenta.withgoogle.com/datasets/groove) pairs human performances on electronic drums with a reference MIDI clock. Main and Studio tied on both sets. Each test used one excerpt per recording. The [evaluation README](../../evaluation/README.md#independent-timing-check) gives the method, attribution and commands.

| Recordings | Tempo within 4% | Beat matches / estimates | Bar matches / estimates | Median distance to a beat |
|---|---:|---:|---:|---:|
| 10 patterns played by 4 drummers | 40/40 | 1,560/1,560 | 404/404 | 8.7 ms |
| Other eligible test performances | 25/25 | 1,042/1,045 | 262/265 | 9.7 ms |

Both builds matched every reference beat and bar here. The second set had three extra beat and bar predictions. These recordings test meter. They carry no labels for the first bar in a dancer's eight. Overlap with detector training data is unknown.

## Isolated cloud lessons

These runs used a separate Cloudflare Worker, bucket and Modal staging environment. One L40S can run at a time. Times are seconds from requesting a lesson, including upload or link acquisition and polling. They describe individual runs. Upload bandwidth, cold starts, pose complexity and length all matter.

| Input | Playable | Counts available | 3D complete | Result |
|---|---:|---:|---:|---|
| 32.5 s HEVC with a generated song delayed 300 ms | 14.8 | 36.8 | 166.7 | 99.98 BPM, first 1 at 0.299 s |
| TikTok link opened with phone WebKit | 19.7 | 29.2 | 139.3 | 141.01 BPM, first 1 at 1.270 s, reference 1.268 s |
| 34 s composite with delayed 4 s solo and a 0.6 s gesture | 15.2 | 49.3 | 282.6 | Two routines, two models, 99.99 BPM, first 1 at 0.299 s |
| 180 s group clip, over 110 MiB, song advanced 4.35 s | 82.2 | 131.6 | 815.7 | 100 BPM, first 1 at 0.460 s, expected 0.450 s |

- The replacement song was measured in both the prepared video and the standalone lesson audio. Both started at the requested offset. The uploaded three-minute clip used the direct upload path. Its full duration survived processing.
- A solo and a real synchronized pair produced one routine each. A controlled composite of two different routines plus a mostly stationary bystander produced two dancers and two models. The first three-minute test split a dancer across hard cuts. The retest after reconnecting tracks had two dancers in one routine, with 2,700 and 2,695 observations.
- A separate test kept an almost stationary second person out of the initial lesson. Requesting that person without an invite returned 403. A single authorized request added a second model in about 71 seconds. The current playback point and half speed survived. The chosen dancer persisted after reload.
- Automatic 3D is capped at six different routine leads. Additional active performers can be selected in the video. Occlusion, scene changes, background movement and very similar choreography can still confuse tracking. **Someone missing?** can recover a detected candidate while the analysis data is available.
- Full processing accepts clips up to three minutes and 500 MiB, with optional music up to 32 MiB. A browser must be able to decode a file to play it on-device. Local video over 64 MiB without replacement music streams through the native player and uses manual counts. Smaller files with readable audio can use automatic timing and editable steps. 3D and dancer separation require cloud processing.
- A TikTok import was exercised end to end. YouTube embeds use the playback rates permitted by the player. The automated Shorts check substitutes the player API. Live server imports from YouTube and Instagram Reels remain unconfirmed. If a host refuses a link, choose a permitted file instead.

## Crowd checks

[The CPU evaluation](../../evaluation/README.md#crowd-regression) runs RTMO, ByteTrack, track cleanup, dancer selection and grouping before the mesh limit. These are controlled composites of local project clips. The test compared **who** was grouped together, as well as total group size. Each case passed.

| Scene | Tracked people | Active dancers | Routine sizes |
|---|---:|---:|---|
| Shared movement and one static figure | 9 | 8 | 8 |
| Two different movements and one static figure | 9 | 8 | 4 and 4 |
| Four copies of a real duet | 8 | 8 | 8 |
| Nine static figures | 9 | 0 | None |
| Continuous lead, four-second solo and short gesture | 3 | 2 | 1 and 1 |
| Same scene with the solo held still | 3 | 1 | 1 |

The long controls extend ten seconds of measured poses in memory. I also encoded all 510 frames of a 34-second scene and ran the full detector. With the earlier classifier, a dancer who waited 15 seconds before moving was left out. The updated classifier kept the soloist and still excluded the person who moved for only 0.6 seconds. A separate staging upload of the encoded scene returned the same two choices after 54.8 seconds.

In the hosted lesson, ordinary selection preserved the playback position. **Jump to move** appeared only for the soloist. It paused at 14.983 seconds, just before the solo at 15 seconds. The back view, next beat and saved dancer after reload worked on desktop Chromium, phone WebKit and a Pixel 7 browser profile. Cross-correlation with the replacement music measured a 300 ms offset in both the prepared video and separate audio.

A follow-up used the same hosted lesson with timing diagnostics visible. The old readout intercepted a Focus tap on a 375 × 667 screen. In `90565cd`, taps pass through and the copy action lives in Lesson options. After verifying the deployed change on each profile, I opened the back view, looped two counts at 0.5×, changed to 2× during playback and paused inside the range after at least seven wraps. All three profiles completed the sequence.

## Playback and saved work

### Current hosted suite and source checks

On `eccbaec`, a fresh phone WebKit session uploaded a 33.077 s portrait duet with its original music. The first playable frame appeared after 12.5 s, counts after 42.2 s, two dancers after 47.6 s and the shared routine’s 3D model after about 156 s. The estimated tempo was 120.01 BPM. Count 1 landed at 1.1005 s, close to the existing 1.101 s label. The recording has a pickup on counts 7–8. This check reused a labelled recording.

With `248cc31`, the same lesson opened without an invite in desktop Chromium, phone WebKit and the Pixel 7 browser profile. In the lead dancer’s **Moves** list, 34 of 35 steps had enough observed points to draw a key pose. Step 2 looped from 1.10 to 2.10 s at half speed. **Freeze pose** showed both hands raised at 1.20 s. All three profiles switched dancers, zoomed in, displayed Back, joined two moves and kept a learned mark after reloading. The iPhone 17 Pro simulator also exercised the step list, dancer picker, mirror, beat stepping, Back and rotation in Safari. The runs were silent. A listener still needs to check perceived timing on hardware.

The automated link tests use stand-ins for the third-party player APIs, including blocked, late and failed responses. One case held ten JavaScript files until after a link was pasted, then verified the form accepted the paste.

Separate silent runs used the providers' actual players without creating cloud jobs. A TikTok short link opened in the app, followed by a tap in the native player, setting 1, stepping a beat and marking a loop. Chromium completed three restarts and WebKit four. On both phone profiles the [YouTube API example](https://developers.google.com/youtube/iframe_api_reference) played at half speed. A paused beat step on a 120 BPM grid advanced 0.5 seconds of media, and the full eight-count loop repeated.

### Playback timing

All 11 audio checks passed at `8c95629`. The hosted tests used a generated 100 BPM song and the app's metronome in two independent [AudioWorklet probes](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process). For each speed, play a two-count loop ten times and check 21 attacks, including the first one and the return after the tenth pass. The table shows the largest difference between the song and click as each reached half its local peak. A silent output stage follows the measurement taps.

| Browser | 0.25× | 0.5× | 1× | 2× |
|---|---:|---:|---:|---:|
| Chromium | 11.6 ms | 2.9 ms | 2.9 ms | 2.9 ms |
| WebKit | 11.6 ms | 2.9 ms | 2.9 ms | 2.9 ms |

- The first version could skip the click at zero and soften the first note. At quarter speed faint sound could start around 143 ms early. Shortening the [stretch analysis window](https://github.com/Signalsmith-Audio/signalsmith-stretch#latency) at that speed reduced the median early onset at 10% of peak to about 46–55 ms in this run. Some pre-echo remains.
- A longer test also exposed a startup ordering problem. A timer between calling play and receiving the browser's play event could put the click about 96 ms ahead. The metronome now waits for the song clock. The suite forces that event order in Chromium. All 11 audio test entries passed.
- A separate local check ran an unlooped clip at half speed for two minutes of wall time. The clock booked 100 clicks with no corrective seeks. The last ten seconds had median picture offsets of +4 ms in Chromium and −17 ms in WebKit by browser timestamps. Physical display, speaker and headphone latency still need device tests.
- The browser suite exercises timing edits, moving a cut, splitting steps, joining movements, marking steps learned and switching dancers. One case names a step while a job finishes. The interval must stay fixed even if the suggested cuts change. Another simulates a full browser store. A short screen previously hid the save warning. The updated view keeps that warning visible and edits usable in memory.
- New named or learned intervals are kept per dancer and level of detail. Notes made before this change use the original interval keys. A browser cannot recover work if its local site data is cleared. A shared lesson URL does not carry the learner's private edits.

### Release checks for the beat editor

The shared-routine duet starts with a pickup. In mobile WebKit, **Loop** offered the first complete eight from 1.1005 to 5.1003 seconds. **Next eight** selected 5.1003 to 9.1001. Moving the start one beat later chose 5.6003. **1 → next 1** restored the full eight. Safari in the iPhone simulator also exercised a drag across the numbered ruler and both handles.

Repeated 2× starts exposed a short first note that could be nearly silent, depending on when the first audio block arrived. At normal speed or faster, the player now renders 25 ms of muted audio before the chosen count. The browser checks place a loud signal just before the second eight, check for silence before the cut, and compare the first note and both wraps to the metronome. A separate slow-load check holds the app scripts back, checks the sample and upload controls, then releases them and seeks straight to count 4.

## Coverage and isolation

- At `8c95629`, all 63 hosted journeys passed, 21 each on desktop Chromium, WebKit emulating a 375 × 667 touch screen and Chromium emulating a Pixel 7. Layout checks include 320 × 568, 667 × 320 and 1920 × 1080. Automated axe checks sample the main pages and dialogs. The link field showed one outline with the iOS keyboard visible. Tabbing to the submit button moved the outline to the button.
- The latest run used the duet again on all three profiles. All three preserved the shared routine, 35 moves, 34 pose sketches, half-speed loop, freeze frame, Back, combined step and learned mark after reload. Safari in the simulator showed the actual step list and rendered the back view on step 2. Local checks also covered detaching a playing preview and replacement song, changing an unsupported file, cancellation, retry, timing edits during refinement and recognizing a different soundtrack.
- A separate Firefox 162 release build passed a paused seek, two half-speed loop wraps, Mirror and Back. Earlier in the trial, Safari in the iOS 26.5 Simulator passed practice checks on iPhone SE, iPhone 17 Pro and iPad mini profiles. These are software checks. They do not establish support for every browser, phone or headset.
- The trial passed 247 web unit tests, 28 navigation tests, 23 TypeScript contract tests, 28 Python contract tests, 52 beat tests, 80 motion pipeline tests and 383 API tests. The final player build and web typecheck passed. The API run included a local Postgres instance and a real three-minute analysis file. It skipped the three opt-in live network tests, which passed separately.
- The Worker serves the sample video with byte ranges. A request for bytes 200–349 returned exactly 150 bytes with status 206. A direct cloud request without an invite returned 403. The trial has a separate processing allowance of 12 dispatches per UTC day.
- On December 22 the Modal staging report still showed about $1.76 in usage for December 11 through 21 UTC. It did not yet include the latest duet. The initial trial used nine lesson uploads and one additional dancer request. The December 21 composite accounted for about $0.17 of staging usage including the access checks.
- All nine initial uploads were removed, including one through the mobile removal dialog. The API returned 410 across 67 lesson and asset endpoints and 40 previously working signed media links returned 404. For the last job, five previously saved links also returned 404. At that point the isolated bucket was empty, no trial media remained in the upload or results volumes, and nine deletion records remained. The subsequent unlisted duet was kept for the owner's phone trial. Remove it after testing using **Lesson options → Report or remove video**.

### Repeat the browser checks

Run from `apps/web` after installing the web dependencies and generating the sample assets. These tests use the public sample, generated audio and simulated job responses. They do not create paid jobs. Change `STUDIO_URL` to test another trial site.

```sh
npx playwright install chromium webkit
export STUDIO_URL=https://stepwise-studio.sreshta-talluri.workers.dev
STUDIO_DEVICE_COUNTS=1 STUDIO_PROFILES=desktop,phone,android npm run test:browser
STUDIO_AUDIO_LAPS=10 npm run test:audio
```

### Decision checklist

1. Use the [same clip on both sites](PLAN.md#comparison-protocol). Have someone mark the intended 1 before seeing the proposed grid. Record both the first usable moment and the first usable 3D view.
2. On a phone and a laptop, learn a short step, repeat it at two speeds, change to the back view, join the previous step, pause and reopen. Check whether the feet, click and count line up on the first and last passes. Repeat on the phone speaker and with the headphones people use.
3. Try an unfamiliar group with real entrances, occlusion and a moving camera. Check for missing dancers, repeated choices for one routine and any incorrectly combined parts. Record the number of corrections before practice can start.
4. Check a link from each intended source with permission to import it. Record a successful import and a successful file fallback separately. Remove the trial lessons when finished.
5. Review the measured results and limits before each release. The [trial guide](PREVIEW.md) describes how to keep the environments isolated.
