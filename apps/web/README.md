# apps/web — lesson viewer (W5)

The 3D lesson viewer. Reads `MotionResult v1` from `packages/motion-contract` and
renders it beside the source video.

## Running it

```bash
npm install
npm run assets   # REQUIRED FIRST — builds the dev GLB/video/JSON into public/fixtures
npm run assets:counts  # optional, enables on-device refinement before starting Next
npm run dev      # http://localhost:3000
npm test         # pure-logic checks in lib/
```

`public/fixtures/` is gitignored: everything in it is derived from the frozen
contract fixtures by `scripts/build-fixture-assets.mjs`. That script needs `ffmpeg`
for the stand-in videos; without it the 3D still works and the videos are skipped.

Three lessons are wired up: `/lesson/good-lesson`, `/lesson/failure-lesson`,
`/lesson/two-dancers`.

## On-device counts

The local player starts with `lib/quickPulse.ts`. **Refine counts on device**
loads an optional Web Worker from the site's own origin. The model and WASM
runtime total about 25 MB. Audio stays in the browser. Reopening the same file
with the same music and offset reuses the numeric grid. Manual edits win over
either estimate. The full cloud pipeline uses the [Python detector](../../packages/beat-detect/README.md).

`npm run cf:build` includes the optional assets. For development, rerun
`npm run assets:counts` after changing worker sources. Restart Next if the
worker became available after startup. The build verifies pinned downloads
and puts the model and license notices in the ignored `public/device-counts/`
directory. A plain build without those assets still offers quick counts.

To replace the model, adapt `lib/deviceModel.ts` to return two 50 Hz logit
tracks and change the pinned asset in `scripts/build-device-counts.mjs`
and its URL in `lib/deviceDetector.worker.ts`. If the model needs different
features, update `lib/deviceMel.ts`. The grid fitter and the choice of
1 versus 5 live in `lib/devicePulse.ts`. Bump the timing cache version in
`lib/deviceTiming.ts` and its cleanup entry in `lib/myLessons.ts` when a
different estimate should replace saved suggestions. Keep human edits intact.

With permission to use the matching local recordings in `~/.stepwise-clips`,
compare tempo, bar and eight against the project's existing labels. This
requires ffmpeg and generated detector assets. The script prints aggregates.

```sh
node --import tsx scripts/measure-device-counts.mjs --cuts
STUDIO_DEVICE_COUNTS=1 STUDIO_PROFILES=desktop,phone,android npm run test:browser
```

## The parts worth knowing

- **The video is the clock.** `requestVideoFrameCallback` → `mixer.setTime(mediaTime)`
  (`components/LessonViewer.tsx`). Nothing is driven by a wall-clock timer.
- **Seeking is a lookup in `sample_times_s`**, never `index / fps_nominal`
  (`lib/motion.ts` `sampleIndexAt`).
- **The body is split into region meshes** sharing one skeleton (`lib/regions.ts`),
  because hiding a bone does not hide a skinned surface. The real MHR export has to
  keep this split — see OPEN-DECISIONS E3.
- **The contact shadow is a real shadow from a world-fixed light**, so it swings as
  you orbit. That is the signature affordance (DESIGN.md §9), not decoration.

## Removal ("Report or remove this video") — mounting it on the lesson page

`components/RemoveLessonDialog.tsx` is standalone; the lesson page mounts it.

```tsx
import { RemoveLessonMenuItem } from "./RemoveLessonDialog";

<RemoveLessonMenuItem jobId={lessonId} />            // underlined text button + dialog
<RemoveLessonMenuItem jobId={lessonId} className="…" onRemoved={() => …} />
```

- `jobId` is the `/lesson/{id}` param. It renders nothing for the built-in
  fixtures (`lib/lessons.ts` `LESSONS`), which have no server lesson.
- It POSTs `/api/jobs/{jobId}/removal` with `{relationship, reason}`. On success
  it drops the lesson from "My lessons" and, when the dialog is closed, calls
  `onRemoved` — default `location.reload()`, which lands on `LessonLoader`'s
  410 "removed" state.
- A native `<dialog>` with `showModal()`: inert background (focus trap), Esc,
  focus returned to the trigger. Put the trigger anywhere reachable on every
  lesson — /privacy tells people it is there.
- `RemoveLessonDialog` (default export) takes `open`/`onClose` if a menu wants
  to own the trigger itself.

"My lessons" (`lib/myLessons.ts`) is recorded by `components/LessonLoader.tsx`;
nothing on the lesson page needs to call it.

## Not in this package

The count strip, parts list, part editing and count anchoring are W6. The marketing
site, upload, processing screen and reveal orbit are W7. The A-B loop here is
time-based; snapping its edges to count boundaries belongs with the count strip.
