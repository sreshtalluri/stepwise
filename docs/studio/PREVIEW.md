# Isolated practice preview

The [test site](https://stepwise-studio.sreshta-talluri.workers.dev) has a different Worker, Worker secret, Modal environment, storage bucket, jobs, quota and deployment from the live site. The regular app remains available for comparison. Local practice and the built-in sample need no cloud processing. For cloud tests, use your existing invite code. Only send clips and music you have permission to use. Links to processed lessons are private by possession. Anyone with the URL can open the lesson or request removal.

## Boundaries

- The Worker uses `wrangler.studio.jsonc`. Do not use the production deploy script for a preview. The preview build sets `NEXT_PUBLIC_STUDIO_PREVIEW=1` and omits production error reporting and analytics credentials.
- The API uses the Modal environment `staging`. It mounts **only the model weights** from main, read-only. Uploads, evaluation clips, job status, handoffs, results, quarantine and secrets stay in staging. Jobs use the Volume backend. A Modal dictionary reserves up to 12 new dispatches per UTC day across replicas. One L40S at most, scale to zero. Single-dancer frames are batched in eights in this trial.
- The dedicated private R2 bucket is `stepwise-studio`. Its [CORS rules](preview-cors.json) allow the preview and the local test port. Incoming uploads expire after one day. A [Cloudflare temporary credential](https://developers.cloudflare.com/r2/api/s3/temporary-credentials/) grants object access to this bucket alone. The key used to sign it remains on the deploy machine. The [maximum duration](https://developers.cloudflare.com/api/r2/temporary-credentials/methods/create/) is seven days. The API stops new jobs an hour earlier. Its public `/api/health` response gives the exact `preview_until` Unix timestamp. To test for longer, renew before expiry. The sample and local practice remain available independently.
- There is no scheduled sweeper in the preview. Remove trial lessons when finished. Access expiry by itself does **not** delete uploaded media. Renew if necessary to perform removal. When retiring a preview, verify removal including the R2 copies, then stop staging and remove the separate Worker. Preserve any required quarantine through the project's existing process.

## Renew and deploy staging

These are manual commands from the repository root. Use the existing local secret files with tracing disabled. The two dedicated origin secrets must match. The operator's Cloudflare credentials stay out of Modal and the web build.

```sh
set -a
source "$HOME/.stepwise-secrets/cloudflare.env"
set +a
python tools/renew_preview.py
(cd services/motion-api && MODAL_ENVIRONMENT=staging modal deploy --env=staging modal_app.py)
```

Check that the reported staging web endpoint matches the preview config including any regional suffix. A static build needs the public preview flag and URL.

```sh
cd apps/web
NEXT_PUBLIC_STUDIO_PREVIEW=1 \
  NEXT_PUBLIC_SITE_URL=https://stepwise-studio.sreshta-talluri.workers.dev npm run cf:build
npx wrangler deploy --config wrangler.studio.jsonc
```

When rotating the preview origin key, provision `stepwise-origin` in **staging** and `STEPWISE_ORIGIN_KEY` on the **stepwise-studio** Worker. Keep `stepwise-invite` in staging. No production database, Sentry, owner, analytics or downloader credentials are needed.

## Compare

Use [the comparison protocol](PLAN.md#comparison-protocol). Check the video and audio range responses, selected routine, musical 1 and 5, the final beat, pause, loop wrapping, speed changes, rotation and back view separately. Test removal last. See the [model adapter guide](../../packages/beat-detect/README.md) for evaluating a different count model.
