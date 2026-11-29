# Long clips: foundations for 2–3 minute lessons

The cap is still 60 s. This records what branch `feat/long-clip-foundations`
changed so that raising it is a small, separate step, what it measured, and
what is left. Measured context came from a research pass on the 60 s pipeline
(recon 0.30 s a frame solo, 0.49 s at 2 dancers, 0.41–0.55 s at 3; detection
0.9 s per clip-second; post 0.2 s and export 0.5 s per dancer-second: a
180 s duet is about 30 minutes today).

## 1. Done in this branch

| | Before | After |
|---|---|---|
| Recon RAM | every person-frame kept `pred_vertices` (221 KB) until the npz write: 1.8 GB at 3 × 180 s | stripped as each frame is reconstructed (`process_clip._strip_person`); measured below |
| Export | one CPU container, dancers one after another, fixed 600 s timeout | one container per extra dancer (`export_track_glb`), the coordinator builds the first and writes everything; timeout `EXPORT_TIMEOUT_S` per started minute, recorded for api.py's watchdog |
| Lesson document | one `res.json()` of ~0.27 MB per dancer-second | above 60 s, a packed encoding (float32 rotations + a state byte per joint) the web unpacks; at or under 60 s unchanged |
| Upload | through the Worker, 100 MB edge cap | over 100 MB: presigned PUT to R2, then `POST /clips/finalize` (size, ffprobe duration, then the same ingest as `POST /clips`) |

### Measurements

**Lesson document, synthetic 3 dancers × 180 s** (2,700 samples × 127 joints
each; built by `motion_result.build_motion_result` from a synthetic npz,
headless WebKit 2388 via Playwright on an M-series Mac, fetched with
`Content-Encoding: gzip`, peak RSS of the WebContent process sampled every
50 ms):

| | gzip on the wire | raw | WebKit fetch + parse | WebKit RSS growth (peak) |
|---|---|---|---|---|
| plain MotionResult (`res.json()`) | 19.3 MB | 153.5 MB | 390–440 ms | 792–798 MB |
| packed (`res.json()` + `unpackMotionResult`) | 17.0 MB | 26.0 MB | 140–165 ms | 280–281 MB |

A desktop parse is fast either way; the RSS is the iPhone problem (a tab is
killed somewhere around 1–1.5 GB on recent iPhones, lower on old ones, and the
lesson page also holds the video, three GLBs and WebGL). The packed document
is lossless: Python `unpack(pack(doc)) == doc` on the synthetic document and
every fixture, and the WebKit walk over every joint gave the same checksum
(to float32). Server side, building the 3 × 180 s document took 3.6 s with
1.0 GB peak RSS, packing 0.3 s.

**GPU check** (group-synced-01, 2 dancers, ephemeral app, cleaned up): see §4.

### How the packed encoding stays compatible

- The MotionResult schema is untouched; packing is a delivery encoding in
  `packages/motion-contract` (`python/motion_contract/packed.py`,
  `src/ts/packed.ts`). `validate_motion_result` validates a packed document as
  the document it encodes.
- The envelope has no top-level `persons`, so a web client that predates it
  refuses the lesson (its shallow guard) instead of opening one with no
  samples. Only documents over 60 s are packed, and none exist until the cap
  rises, so no lesson made so far changes.
- The web keeps the MotionResult shape in memory: each joint's `rotation` is a
  4-float view into one Float32Array per dancer and the provenance objects are
  shared. Read-only; the viewer never mutates the document (tests clone it).
- `restandardize_bodies.py` still reads documents as plain JSON. It was a
  one-off for existing (short) lessons; on a packed one it fails loudly
  (`persons` missing), it cannot corrupt it.

### What the direct upload needs before it carries traffic

1. **A CORS rule on the R2 bucket** allowing `PUT` from the site origin(s)
   (`https://stepwise.sreshta-talluri.workers.dev` and any preview alias),
   header `content-type`. Without it the browser's PUT fails as a network
   error and the learner sees "The upload did not go through".
2. **A lifecycle rule** deleting `incoming/` objects after 1 day: an upload
   that is never finalized (tab closed mid-way) is otherwise kept.
3. Nothing else. Abuse is bounded in code: `POST /clips/direct` takes the
   file's byte count, refuses 0 or over 500 MB, and signs it into the PUT as
   Content-Length (R2 refuses any other length with 403: measured on the real
   bucket, a 10-byte URL refused 20 and 5 bytes and took 10). Minting a URL is
   charged as a dispatch (the same 20/hour, 50/day per IP and 200/day global
   caps), and finalize does not charge again, so a loop of mints parks at most
   50 × 500 MB per network per day, reaped by the lifecycle rule.
   With R2 not configured `POST /clips/direct` answers 404 and
   the web keeps the 100 MB limit. Files up to 100 MB use the old path either
   way; switching them over too is one condition in `lib/submit.ts` once the
   CORS rule has been seen working on phones.

## 2. Remaining steps to enable 180 s

### 2a. Split reconstruction across GPUs (the big one)

At 2 dancers × 180 s, pass 2 alone is 2,700 × 0.49 s ≈ 22 min on one L40S.
Recommended shape, which avoids a track-id join entirely:

1. **Pass 1 stays whole** on the first GPU container: frames, RTMO + ByteTrack,
   `clean_tracks`, `select_dancers`. That fixes every track id for the whole
   clip (180 s × 0.9 s ≈ 160 s; RTMO is cheap enough not to split).
2. **Pass 2 is sharded by frame range**: N `Reconstructor` containers each get
   (clip_id, frame range, the kept boxes + ids per frame) and return their
   slice of `per_frame` (stripped, ~10 KB a person-frame). Ids need no join,
   because pass 1 assigned them. Frames: each shard extracts its own range
   with ffmpeg `-ss/-t`, or the coordinator stores the JPEGs on a Volume.
3. **Post runs once on the joined `per_frame`**: bone constraint, crops,
   orientation repair, smoothing need the whole track (per-dancer medians,
   temporal filters). 0.2 s per dancer-second: 72 s at 2 × 180 s.

If ids ever do need joining (e.g. pass 1 itself is split), overlap shards by
~2 s and match tracks in the overlap by box IoU, the way `track_hygiene`
already stitches fragments.

Estimate: 2–3 days including a GPU check. Wall time at 2 dancers × 180 s with
4 shards: ~3 min pass 1 + ~6 min pass 2 + ~1.5 min post + export ≈ 11–12 min
(from ~30). GPU cost roughly unchanged in GPU-seconds (~$0.75 of L40S for pass
2) plus ~$0.02 per extra cold start and model load (~30 s each). The
`max_containers=10` ceiling then counts shards, not jobs: 4-shard jobs mean 2–3
concurrent long jobs, so raise it deliberately or give shards their own cap.

### 2b. The caps, one change each

All say 60 today and move together:

- `services/motion-api/ingest.py` `MAX_CLIP_SECONDS` (link refusal, and now
  `POST /clips/finalize`'s duration check)
- `services/motion-api/api.py` the link path's measured-duration refusal
  (`measured > ingest.MAX_CLIP_SECONDS + 0.5`) and its message
- `services/motion-api/modal_app.py` `Reconstructor.run` / `run_clip`
  `max_seconds: float = 60.0`
- `vendor/fast-sam-3d-body/tools/process_clip.py` `extract_frames` and
  `process_clip` `max_seconds=60.0` (`-t` passed to ffmpeg: a longer upload is
  silently trimmed there today)
- `apps/web/lib/submit.ts` `MAX_SECONDS`
- `apps/web/lib/copy.ts` the home facts ("Up to 60 seconds"), the upload
  rules line and `errors.tooLong`
- `apps/web/app/layout.tsx` the site description
- `apps/web/lib/copy.ts` `errors.tooLarge` wording when the direct path is the
  default ("over 100 MB" stops being the limit)

`motion_result.PACK_ABOVE_S` stays at 60: it is the line between the documents
old clients can read and the ones only new clients can, not a cap.

### 2c. Job page: "come back later"

A 10–12 minute job is past what anyone watches. The processing screen already
shows milestones (counts, dancers, frames built); it needs a plain line that
the lesson link works later and the job keeps running with the tab closed
(it does: nothing in the pipeline depends on the page), plus the copyable
link the job page already has. Half a day, web only.

### 2d. Open the lesson before the 3D is ready

Counts and the video exist minutes before reconstruction finishes
(`propose_counts` runs at dispatch; the video is on R2 at upload). A lesson
page that opens on video + counts (loop, slow, mirror, count strip) and adds
the 3D body when the MotionResult lands would make a long job usable within
a minute. Needs: a partial-lesson document (or the lesson page reading
`beats.json` + video before `/result` is 200), and the viewer tolerating
`doc === null` for the 3D panels. 2–3 days; mostly web.

### 2e. Smaller follow-ups

- **Reconstructor memory**: `memory=` is now explicit (§4); re-check
  `performance.json.peak_rss_mb` on the first real 180 s jobs.
- **Export timeout**: `export_timeout_s` is linear in clip length, which
  over-covers the now-parallel dancer stage. Tighten after measuring a 180 s
  export.
- **finalize re-uploads the video to R2** (`_publish_video` under `video/`)
  after downloading it from `incoming/`. A server-side `copy_object` would
  save the round trip; ~10–20 s on a 380 MB file.
- **RECON_BATCH=8** (0.11 s a solo frame, off pending the owner's comparison)
  is the cheapest further 2–3× on solo clips.

## 3. Cost per 180 s lesson (estimate, L40S at $1.95/h)

| | 2 dancers today (serial) | with 2a |
|---|---|---|
| GPU | ~30 min ≈ $1.00 | ~$0.85 (same work, + cold starts, − idle) |
| export CPU | 1 container × ~3 min | 2 containers × ~1.5 min |
| wall time | ~33 min | ~11–12 min |

## 4. GPU check of this branch

2026-11-28, `group-synced-01` (2 dancers, 33 s, 496 samples) copied to the
uploads Volume under a fresh id, run through this branch's
`Reconstructor().run` in an ephemeral app (not the deployed `stepwise-motion`),
then exported again from the same npz by `origin/main`'s `export_clip_gltf`
and once more by this branch's, standalone.

- **Identical lesson.** Both GLBs have the same sha256 (`…track1.aa8c3bbdb2e4`,
  `…track2.c294d0348d7a`), the manifests are equal and the MotionResults have
  zero differences, field by field (the `.json.gz` bytes differ only in
  gzip's header timestamp). 33 s is not packed, so this is also the plain
  document path unchanged.
- **Export in the job:** 41 s from `export_started` to `finished`, 2 dancers
  in parallel (second dancer on `export_track_glb`). The standalone re-exports
  took ~130 s wall each, main and branch alike: that is the ephemeral app's
  container starts, not export work, so it does not measure the speed-up.
  The serial-vs-parallel number to read is the research pass's 0.5 s per
  dancer-second: the dancer stage now takes one dancer's time.
- **Recon:** 371 s wall, 0.20 USD (L40S), peak VRAM 3.84 GB, `peak_rss_mb`
  11,199. That RSS is almost all models and CUDA host state, which is what
  `Reconstructor(memory=16384)` is sized from.
- `calls:` hand-off recorded `export_timeout: 600` (33 s rounds to one minute).
- Cleanup: `retention.delete_clip` + tombstone + hand-off key; afterwards
  `left on results: [] uploads: [] r2: []`, no ephemeral app left running.
- GPU spend: ~0.21 USD for the reconstruction plus a few CPU-minutes of export.
