# Studio trial results

The [practice preview](https://stepwise-studio.sreshta-talluri.workers.dev) is ready for a side-by-side trial against the live site. Start with the [original lesson](https://stepwise-studio.sreshta-talluri.workers.dev/lesson/side-to-side). No test recording is included in this repository or the public example.

Keep the live site in place until people have tried unfamiliar dances on their own phones and speakers. The most useful evidence is how quickly they can find the right person, hear the correct 1, get a difficult step right and return to it later. The four available owner-labelled clips are too few to give a population accuracy estimate.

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

### Independent timing check

[BabySlakh by Manilow et al.](https://zenodo.org/records/4603844) provides audio and MIDI under CC BY 4.0. Eight mixes had constant tempo and explicit 4/4 starting at zero. For each mix, test three 24-second excerpts, then repeat with a controlled tempo change. One-to-one matches within 70 ms give the following pooled F1 scores. MIDI supplies bar positions but does not label a choreographer's eight.

| Excerpts | Version | Tempo | Beat F1 | Bar F1 |
|---|---|---:|---:|---:|
| Steady | Main | 19/24 | 0.795 | 0.790 |
| Steady | Studio | 24/24 | 0.877 | 0.863 |
| Ramped | Main | 18/24 | 0.434 | 0.388 |
| Ramped | Studio | 21/24 | 0.758 | 0.719 |

Reproduce the current measurements with [measure_pulse.py](../../evaluation/measure_pulse.py) and the [labelled evaluation](../../packages/beat-detect/python/beat_detect/evaluate.py). Changing the bar model or its training data warrants a fresh comparison on unseen songs.

## Isolated cloud lessons

These runs used a separate Cloudflare Worker, bucket and Modal staging environment. One L40S can run at a time. Times are seconds from requesting a lesson, including upload or link acquisition and polling. They describe individual runs. Upload bandwidth, cold starts, pose complexity and length all matter.

| Input | Playable | Counts available | 3D complete | Result |
|---|---:|---:|---:|---|
| 32.5 s HEVC with a generated song delayed 300 ms | 14.8 | 36.8 | 166.7 | 99.98 BPM, first 1 at 0.299 s |
| TikTok link opened with phone WebKit | 19.7 | 29.2 | 139.3 | 141.01 BPM, first 1 at 1.270 s, reference 1.268 s |
| 180 s group clip, over 110 MiB, song advanced 4.35 s | 82.2 | 131.6 | 815.7 | 100 BPM, first 1 at 0.460 s, expected 0.450 s |

- The replacement song was measured in both the prepared video and the standalone lesson audio. Both started at the requested offset. The uploaded three-minute clip used the direct upload path. Its full duration survived processing.
- A solo and a real synchronized pair produced one routine each. A controlled composite of two different routines plus a mostly stationary bystander produced two dancers and two models. The first three-minute test split a dancer across hard cuts. The retest after reconnecting tracks had two dancers in one routine, with 2,700 and 2,695 observations.
- A separate test kept an almost stationary second person out of the initial lesson. Requesting that person without an invite returned 403. A single authorized request added a second model in about 71 seconds. The current playback point and half speed survived. The chosen dancer persisted after reload.
- Automatic 3D is capped at six different routine leads. Additional active performers can be selected in the video. Occlusion, scene changes, background movement and very similar choreography can still confuse tracking. **Someone missing?** can recover a detected candidate while the analysis data is available.
- Full processing accepts clips up to three minutes and 500 MiB, with optional music up to 32 MiB. A browser must be able to decode a file to play it on-device. On-device practice uses a lighter timing estimate and editable steps. 3D and dancer separation require cloud processing.
- A TikTok import was exercised end to end. YouTube embeds use the playback rates permitted by the player. The automated Shorts check substitutes the player API. Live server imports from YouTube and Instagram Reels remain unconfirmed. If a host refuses a link, choose a permitted file instead.

## Crowd checks

[The CPU evaluation](../../evaluation/README.md#crowd-regression) runs RTMO, ByteTrack, track cleanup, dancer selection and grouping before the mesh limit. These are controlled composites of local project clips. The test compared **who** was grouped together, as well as total group size. Each case passed.

| Scene | Tracked people | Active dancers | Routine sizes |
|---|---:|---:|---|
| Shared movement and one static figure | 9 | 8 | 8 |
| Two different movements and one static figure | 9 | 8 | 4 and 4 |
| Four copies of a real duet | 8 | 8 | 8 |
| Nine static figures | 9 | 0 | None |

## Playback and saved work

The hosted tests at `d981659` used a generated 100 BPM song and the app's metronome in two independent [AudioWorklet probes](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process). For each speed, play a two-count loop ten times and check 21 attacks, including the first one and the return after the tenth pass. The table shows the largest difference between the song and click as each reached half its local peak. A silent output stage follows the measurement taps.

| Browser | 0.25× | 0.5× | 1× | 2× |
|---|---:|---:|---:|---:|
| Chromium | 8.7 ms | 2.9 ms | 2.9 ms | 2.9 ms |
| WebKit | 11.6 ms | 2.9 ms | 2.9 ms | 2.9 ms |

- The first version could skip the click at zero and soften the first note. At quarter speed faint sound could start around 143 ms early. Shortening the [stretch analysis window](https://github.com/Signalsmith-Audio/signalsmith-stretch#latency) at that speed reduced the median early onset at 10% of peak to about 49–52 ms. Some pre-echo remains.
- A longer test also exposed a startup ordering problem. A timer between calling play and receiving the browser's play event could put the click about 96 ms ahead. The metronome now waits for the song clock. The suite forces that event order in Chromium. All 11 audio test entries passed.
- A separate local check ran an unlooped clip at half speed for two minutes of wall time. The clock booked 100 clicks with no corrective seeks. The last ten seconds had median picture offsets of +4 ms in Chromium and −17 ms in WebKit by browser timestamps. Physical display, speaker and headphone latency still need device tests.
- The browser suite exercises timing edits, moving a cut, splitting steps, joining movements, marking steps learned and switching dancers. One case names a step while a job finishes. The interval must stay fixed even if the suggested cuts change. Another simulates a full browser store. A short screen previously hid the save warning. The updated view keeps that warning visible and edits usable in memory.
- New named or learned intervals are kept per dancer and level of detail. Notes made before this change use the original interval keys. A browser cannot recover work if its local site data is cleared. A shared lesson URL does not carry the learner's private edits.

## Coverage and isolation

- All 39 hosted journeys passed across desktop Chromium, WebKit emulating a 375 × 667 touch screen and Chromium emulating a Pixel 7. They cover the original lesson, uploads on-device, loops, grouped roles, late data, recovery, a visible 3D frame and rotation. Layout checks include 320 × 568, 667 × 320 and 1920 × 1080. Automated axe checks sample the main pages and dialogs.
- A separate Firefox 162 release build passed a paused seek, two half-speed loop wraps, Mirror and Back. Earlier in the trial, Safari in the iOS 26.5 Simulator passed practice checks on iPhone SE, iPhone 17 Pro and iPad mini profiles. These are software checks. They do not establish support for every browser, phone or headset.
- The local suites passed 208 web tests, 28 navigation tests, 23 TypeScript and 28 Python contract tests, 52 beat tests, 74 motion pipeline tests and 383 API tests. The API run included a local Postgres instance and a real three-minute analysis file. It skipped the three opt-in live network tests, which passed separately. The web typecheck and Cloudflare build passed.
- The Worker serves the sample video with byte ranges. A request for bytes 200–349 returned exactly 150 bytes with status 206. A direct cloud request without an invite returned 403. The preview has a separate processing allowance of 12 dispatches per UTC day.
- Modal staging usage was about $1.59 through the December 15 validation. Eight trial lessons and one additional dancer request ran. All eight uploads were removed, one using the mobile removal dialog. Across 59 lesson and asset endpoints the API returned 410. All 35 previously working signed links returned 404. Object listings for those clips were empty and the staging volumes held only their eight deletion records.

### Repeat the browser checks

Run from `apps/web` after installing the web dependencies and generating the sample assets. These tests use the public sample, generated audio and simulated job responses. They do not create paid jobs. Change `STUDIO_URL` to test another preview.

```sh
npx playwright install chromium webkit
export STUDIO_URL=https://stepwise-studio.sreshta-talluri.workers.dev
STUDIO_PROFILES=desktop,phone,android npm run test:browser
STUDIO_AUDIO_LAPS=10 npm run test:audio
```

### Decision checklist

1. Use the [same clip on both sites](PLAN.md#comparison-protocol). Have someone mark the intended 1 before seeing the proposed grid. Record both the first usable moment and the first usable 3D view.
2. On a phone and a laptop, learn a short step, repeat it at two speeds, change to the back view, join the previous step, pause and reopen. Check whether the feet, click and count line up on the first and last passes. Repeat on the phone speaker and with the headphones people use.
3. Try an unfamiliar group with real entrances, occlusion and a moving camera. Check for missing dancers, repeated choices for one routine and any incorrectly combined parts. Record the number of corrections before practice can start.
4. Check a link from each intended source with permission to import it. Record a successful import and a successful file fallback separately. Remove the trial lessons when finished.
5. Decide whether the experience improves for a learner. Production deployment and any backfill remain separate decisions. The [preview guide](PREVIEW.md) describes how to keep the environments isolated.
