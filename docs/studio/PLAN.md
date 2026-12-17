# Stepwise practice studio

This branch starts at `20a7df8`. Main stays live for comparison. A replacement decision comes after testing the preview.

The six implementation stages below are available in the [isolated preview](PREVIEW.md).
The branch also incorporates main through `2fa0f1b`, including recovery for missed dancers.
Review the [measurements, known limits and comparison checklist](VALIDATION.md) before deciding on a release.

## What works already

The deployed architecture separates an OpenNext Worker from an origin-keyed FastAPI job service, RTMO and ByteTrack, SAM 3D Body, CPU beat inference and GLB export. The viewer uses one Web Audio clock, a muted video follower, synchronized camera views, crops and a count grid with local edits. Preserve those strengths, the ability to practise without an account, source credits, takedown checks, and older lessons.

I checked the current code, earlier learner feedback, the local worklog, the guided-practice prototype, the downbeat benchmark on the separate research branch and a running desktop and phone baseline. The web baseline passed 172 tests. Current gaps include a six-person selection before choreography is considered, an always-kept best track, a 60-second client limit with silent server truncation on ordinary uploads, similar-looking pickers, a false choice between a long wait and basic playback, and view controls falling off the phone screen. Count 1 of an eight is a separate problem from finding beats or bar downbeats.

## Research that changes the implementation

- [Blanchet et al., CHI 2025](https://doi.org/10.1145/3706598.3714062) evaluated practice plans built from short dances. Use an optional sequence of learning, joining and repeating movements. Keep one next action in sight. Preserve free practice.
- [Versace et al., PLOS One](https://doi.org/10.1371/journal.pone.0355860) found an advantage for the back view with a sample of 32 dancers. Put Back in immediate reach alongside Mirror. The study used filmed instruction. A reconstructed viewpoint still needs an estimate label.
- [Automatic Dance Video Segmentation](https://arxiv.org/abs/2405.19727) combines motion and music, with beat and half-beat candidates. [M2Beats](https://ijcai.org/proceedings/2024/0102.pdf) discusses changes of direction and pauses. Use measured motion at musical subdivisions and let the learner adjust cuts. These are suggestions without teacher labels.
- [SyncUp](https://arxiv.org/abs/2107.13847) separates pose similarity and timing. Compare joint trajectories relative to the body, allow small timing differences, and require support across the clip before collapsing two routines. A similar tempo alone is weak evidence. A learner should be able to inspect individual dancers.
- [Beat This!](https://github.com/CPJKU/beat_this) supplies beat and downbeat evidence. The project's earlier 11-clip comparison got 10 bar starts right and only 5 exact eights. Isolate model inference, bar scoring and phrase selection so a future model can replace just one. Compare against the recorded baseline. Keep human edits authoritative.
- [Video frame callbacks](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) and [audio output timestamps](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/getOutputTimestamp) refer to different presentation clocks. Keep the existing audio transport in charge of loops and the metronome. Measure repeated seeks and speed changes in multiple engines.
- The [YouTube player API](https://developers.google.com/youtube/iframe_api_reference) exposes seeking and video-specific rates. [TikTok's player](https://developers.tiktok.com/doc/embed-player) reports time and accepts play, pause and seek messages. Its documented controls omit speed. For short links, ask [TikTok oEmbed](https://developers.tiktok.com/doc/embed-videos/) for the post ID only after the learner chooses the player. Never insert returned HTML. Neither player supplies pose frames. Offer a file path and keep cloud link imports invite-only during testing.

## Build order and acceptance checks

1. **Beat and phrase inference.** Define an injectable, versioned input and a replay evaluation for both bar and eight. Exercise disagreement, empty audio, pickups, tempo changes, half-time and manual overrides. Avoid fitting thresholds to clip identities.
2. **Dancer selection and lesson data.** Run motion and choreography tests before expensive reconstruction. Measure on real solos and the duet and on generated multi-routine, crossing, stationary, staggered and crowded cases. Avoid charging for a mesh per copy of a routine. Preserve video practice where 3D is unavailable.
3. **Input and wait time.** Check duration server-side on every path, handle three-minute videos, Reels, Shorts, TikTok, local files and music. Let people work before 3D finishes and recover from a failed import. Keep storage limits visible and distinguish between starting, waiting, complete and removed.
4. **The lesson.** Implement guided movement-sized steps, adjustable detail, replay, combining steps, a speed ramp, saving and resuming, beat stepping and arbitrary loops. Offer a legible dancer choice, stable video and a visible 3D back view. Test touch, keyboard, rotation, small heights, reduced motion, missing audio and missing WebGL.
5. **First use.** Make the free entry path obvious. Provide an original, interactive sample with music that exercises the same player as an upload. Never publish evaluation footage.
6. **Release rehearsal.** Run all repository suites, typecheck, Worker build, browser journeys, accessibility and layout checks, and isolated production-shaped jobs. Use a separate Cloudflare Worker and Modal staging. Keep test spend below $10. Verify removal, invalid inputs, job progress, repeat opens and rollback boundaries. Record results and limits in this directory.

## Comparison protocol

Use the same rights-cleared file on both sites, the same headphones or speakers, the same orientation and a fresh browser profile for first-open tests. Measure time to first usable controls separately from time to final 3D. Check the first and last count of three sections, then ten passes of a custom loop at two speeds. Compare the dancer choices and back-view alignment at the same paused frames. Score beat timing, bar phase, dancer's count 1 and human effort to correct independently. A simulation cannot establish physical speaker latency. Keep the current app until device checks and user comparison support a switch.
