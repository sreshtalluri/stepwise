# Isolated practice trial

The [practice trial](https://stepwise-studio.sreshta-talluri.workers.dev) uses a
separate Worker, Modal staging environment, storage bucket, jobs and quota.
The [live app](https://stepwise.sreshta-talluri.workers.dev) accepts file
uploads within service quotas and requires an invite for cloud link imports. All trial cloud processing needs an invite. The
built-in sample and on-device practice need no cloud processing. Only upload
clips and music you have permission to use. Anyone with a lesson link can open
it or request removal.

## Trial behavior

- In a finished lesson, tap the step title below the video on a phone.
  Try **Moves** to repeat a short section or **Details** for smaller pieces.
  The small figures show the selected dancer at each step’s **Freeze pose**
  frame. A step with incomplete tracking keeps its text cue. **Mirror** flips
  the figures with the video.
- Try a move at **0.5×**, tap **Got it**, then reopen the step list and
  choose **Join previous**. Refresh the page to check the learned mark.
  Each device keeps its own progress.
- Clips can be up to 180 seconds. The detector groups dancers by routine.
  Up to six routine leads get an automatic 3D model. The other active dancers
  are selectable in the video. Missing-dancer recovery is opt in.
- Choosing a dancer preserves the playback position. A dancer who starts
  late may also have a **Jump to move** button. It pauses just before the
  estimated entry. Check the video if the entry is hidden or very brief.
- Choose **Practice on this device** to use a file without uploading it.
  Keep the tab open during practice. For supported files, **Refine counts on
  device** downloads a 25 MB model and runtime. You can keep practicing while
  it works. Reopening the same video with the same music and offset restores
  the refined timing when browser storage is available. **Counts and timing**
  lets you swap 1 and 5 or set 1 at the current frame. After changing the
  timing, expand **Export this timing correction** to download suggested and
  corrected numeric timing for local review. The file omits clips and IDs.
  Use a cloud lesson for dancer selection, motion cues and 3D. The sample also
  works without an invite.
- Open **Loop**, choose an eight, tap **1 → next 1** and press **Play loop**.
  Drag between numbers or move either handle. Playback returns to **From**
  when it reaches **Until**. **Exact time** lets you set A and B. Dragging
  across the main count strip includes both touched counts.
- To try a provider player without an invite, paste a public TikTok or YouTube link and
  choose the platform's player. This connects your browser to the provider.
  Tap play in the video, then tap at least three beats. Pause at a downbeat
  and choose **Set 1 here**. If the next bar feels like the start, choose
  **Swap 1 and 5**. Use **Set A** and **Set B** to loop. Timing is approximate.
  YouTube offers video-specific speeds. For TikTok slow motion, use a file.
  These players use manual counts. Automatic cloud analysis requires a full
  lesson with a supported import or a file.
- Temporary cloud access expires. Check `/api/health` for the current
  `preview_until` timestamp instead of relying on a date in this guide. Renew
  access before expiry if more cloud testing is needed. Expiry leaves existing
  uploads in storage. Remove trial lessons when finished. Renew expired storage
  access to ensure deletion includes the media objects, then verify the result.

## Build and deploy staging

Run these commands from the repository root. They deploy the API only to Modal
staging and the web app only to its isolated trial Worker. Use existing local
secret files with tracing disabled. Do not put secrets in this guide or build
environment.

```sh
set -a
source "$HOME/.stepwise-secrets/cloudflare.env"
set +a
python tools/renew_preview.py
(cd services/motion-api && MODAL_ENVIRONMENT=staging modal deploy --env=staging modal_app.py)
```

Check the returned expiry after deployment.

```sh
curl -fsS https://stepwise-studio.sreshta-talluri.workers.dev/api/health
```

If `preview_until` still shows the old date, a warm process may have retained
the previous environment. Check `modal container list --env=staging`. Allow
active work to finish. Only retire a confirmed old staging container for
`stepwise-motion` using `modal container stop --graceful` with its ID.
Verify the new timestamp before inviting testers.

Build the trial app with its public preview flag and URL, then inspect the
dry run before deploying the isolated Worker.

```sh
cd apps/web
NEXT_PUBLIC_STUDIO_PREVIEW=1 \
  NEXT_PUBLIC_SITE_URL=https://stepwise-studio.sreshta-talluri.workers.dev \
  NEXT_TELEMETRY_DISABLED=1 npm run cf:build
npx wrangler deploy --config wrangler.studio.jsonc --no-autoconfig --dry-run
npx wrangler deploy --config wrangler.studio.jsonc --no-autoconfig \
  --secrets-file "$HOME/.stepwise-secrets/studio-origin.env"
```

When rotating the preview origin key, provision `stepwise-origin` in Modal
staging and `STEPWISE_ORIGIN_KEY` on the `stepwise-studio` Worker. Keep
`stepwise-invite` in staging. Do not use production credentials or deploy
scripts.

## Compare

Follow the [comparison protocol](PLAN.md#comparison-protocol). Use the same
rights-cleared clip and device on both sites. Check time to usable controls and
time to finished 3D separately. Compare routine selection, count 1 and 5, the
final beat, pause, loop wrapping, speed changes, rotation and back view. Check
video and audio range responses, then test removal. See [validation notes](VALIDATION.md)
for recorded outcomes and limits.

To check a phone's timing, open the [sample with timing data](https://stepwise-studio.sreshta-talluri.workers.dev/lesson/side-to-side?sync=1)
or append `?sync=1` to a lesson URL. Choose **Lesson options** and **Copy sync
diagnostics**. The text includes the playback clock, measured offsets and
browser user agent. Pair it with a note about the device, speakers or
headphones and what you heard. Remove the query to hide the overlay.
