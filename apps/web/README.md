# Stepwise web app

The app supports file and link imports, on-device practice, guided lessons
and synchronized 3D views built from the motion contract.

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

Start with `/lesson/side-to-side`. Development also serves synthetic contract
fixtures, including `/lesson/good-lesson` and `/lesson/two-dancers`.

## Sharing a lesson

Choose **Share** in the lesson header or next to a finished lesson in
**My lessons**. The browser opens its system share sheet when available or
offers a selectable link. **Lesson options → Copy lesson link** works as a
direct shortcut. On-device files stay in their tab and have no share link.

Shared links open the original cloud lesson. Anyone with a link can view it
and request removal. Timing corrections, edits and progress remain in the
learner's browser. Link previews use static Stepwise art, so a chat service
can cache the card without receiving a frame from a learner's video.

After `npm run build`, regenerate the cards with
`node --import tsx scripts/share-cards.mjs`. The script uses a locally installed
Chrome and the build's Latin display font. Set `CHROME` or `BRICOLAGE_WOFF2`
to override either path. Commit the generated cards with any design changes.

To verify previews and sharing analytics, run `npm run start -- -p 3036` after
the build, then `npm run test:sharing` in a second terminal with Playwright
Chromium installed. The test intercepts events in the browser. The general
browser suite covers touch, native cancellation and clipboard failure.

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
1 versus 5 live in `lib/devicePulse.ts`. Bump the revision in
`lib/deviceTiming.ts` when a different estimate should replace saved
suggestions. Keep human edits intact.

With permission to use the matching local recordings in `~/.stepwise-clips`,
compare tempo, bar and eight against the project's existing labels. This
requires ffmpeg and generated detector assets. The script prints aggregates.

```sh
node --import tsx scripts/measure-device-counts.mjs --cuts --excerpts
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

## Timing tools

In **Loop**, choose an eight and tap **1 → next 1** for a full eight.
Drag between numbers or move either handle. **From** plays and **Until**
marks the boundary where playback returns to **From**. A drag across the
main count buttons includes both touched counts. **Exact time** keeps the
A and B controls and 50 ms adjustments available.

After changing count 1 or the tempo, expand **Export this timing correction**
in **Counts and timing**. The [local review tool](../../evaluation/README.md#review-count-1-corrections)
compares the suggested and corrected grids.
