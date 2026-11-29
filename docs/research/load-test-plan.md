# Load-test plan (not yet run)

Goal: find out what breaks first when tens to hundreds of people use stepwise at
once, **without touching production** (no prod Modal app, no prod Neon branch,
no prod R2 bucket, no prod Worker, no real GPU spend). Written with the
capacity-hardening PR (`fix/capacity-hardening`); nothing here has been run.

## What we want to learn

1. Requests/s one `web` container serves for `GET /jobs/{id}` polls before p95
   passes 1 s, and how quickly Modal adds containers (`@modal.concurrent(max_inputs=100)`).
2. Whether uploads still stall polls now that the blocking work is off the
   event loop (the PR's fix 2). Uploads and polls at the same time.
3. Neon pooled-connection behaviour: `jobstore` pool is 4 per container with a
   10 s wait. At what VU count do requests queue for a connection?
4. The dispatch path end to end: rate limit (advisory lock, serialised across
   replicas), index lock, Volume writes, Modal spawn and hand-off.
5. What the learner sees when the GPU cap (`max_containers=10`) is the
   bottleneck: queue wait, the `stages.started` > 120 s Sentry warning firing.

## Isolation

| Piece | Production | Load test |
|---|---|---|
| Modal | default environment, app `stepwise-motion` | **separate environment `loadtest`** (`modal environment create loadtest`; deploy with `MODAL_ENVIRONMENT=loadtest modal deploy modal_app.py`). Own Volumes, Dicts and Secrets; nothing shared with prod by name. |
| Postgres | Neon main branch | **Neon branch `loadtest`** from main (copy-on-write, deletable). Its pooled URL goes in the `loadtest` env's `stepwise-db` Secret. Run `migrate.py` against it. |
| R2 | prod bucket | a **separate bucket `stepwise-loadtest`**, or leave R2 Secrets unset (assets then use the Volume proxy; fine for this test). |
| Worker / edge | prod Cloudflare Worker | a **separate Worker** (`wrangler deploy --env loadtest`) pointing at the loadtest `web` URL with its own `STEPWISE_ORIGIN_KEY`. Or hit the Modal URL directly with the key header to measure the origin alone first. |
| Sentry | prod project | `SENTRY_ENVIRONMENT=loadtest` in that env's obs Secret, so alerts can be told apart and muted. |
| PostHog | on | **unset `POSTHOG_KEY`** in the loadtest env. |

## No GPU: a test-only fake

Not built yet. The smallest version is one env flag, read only in
`modal_app.py`'s `Reconstructor.run` / `run_when_handed`:

    STEPWISE_FAKE_GPU=1   ->  sleep N s (default 60), write a `succeeded`
                              job-status and a fixture MotionResult/GLB copied
                              from packages/motion-contract fixtures, return.

Put it on a **CPU** class in the loadtest deploy (`gpu=None` when the flag is
set at deploy time) so the run costs CPU seconds, not L40S. It must be
impossible to turn on in prod: set it only in the `loadtest` environment's
Secret, and have `/health` report `"fake_gpu": true` so a prod smoke check
would catch it. Without it, cap the real test at the few uploads the
`loadtest` budget allows.

## Load shape

k6 (or a ~50-line httpx + asyncio script; no new repo dependency either way,
run from a laptop or a small VM, not CI). Three stages, each 10 minutes after
a 2-minute ramp:

| Stage | VUs | Mix per VU loop |
|---|---|---|
| A | 10 | open a lesson (status, result, 3 assets), poll status every 2 s for 60 s |
| B | 50 | as A, plus 1 in 10 VUs uploads a small clip (5-20 MB) every 5 minutes and polls it to the end |
| C | 200 | as B; plus `POST /events` beacons every 15 s per VU |

Use distinct `x-stepwise-client-ip` values per VU (allowed with the loadtest
origin key), otherwise every VU is one IP and the per-network limit stops
stage B. Raise `STEPWISE_LIMIT_GLOBAL_DAY` in the loadtest env only.

## Measure

- k6: p50/p95/p99 per endpoint, error rate by status (429/503/5xx separately).
- Modal dashboard (loadtest env): `web` container count over time, CPU/memory per
  container, `Reconstructor` (fake) container count and queue.
- Neon branch: active connections, query p95 (`list_slow_queries`).
- Sentry `loadtest`: any new issue, the queue-wait warning, the cap message.

Stop conditions: error rate > 2 % for 1 minute, or any 5xx that is not a
deliberate 503, or Neon connections at the branch limit.

## Cleanup

`modal app stop -e loadtest stepwise-motion`, delete the Neon `loadtest`
branch, delete the loadtest bucket and Worker. Nothing to undo in prod.

## Not in scope

Real GPU throughput (measured already: docs/research/pipeline-latency.md), and
TikTok link ingestion (third-party rate limits; test separately at low volume).
