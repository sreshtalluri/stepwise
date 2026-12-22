# Provenance

Vendored from <https://github.com/yangtiming/Fast-SAM-3D-Body>, commit
`808b53c` (2026-06-18), the HEAD of `main` at the time of vendoring and the
commit pinned in `docs/PRD.md` (no releases exist upstream, so a commit SHA is
the only stable reference). License: MIT (see `LICENSE`, retained verbatim per
its terms).

## Why vendored instead of forked

Forking to a new public GitHub repo was avoided for this pass (creating a
public surface needs explicit sign-off); the pinned commit is copied directly
into this repo instead, which gives the same "our own copy to modify" outcome.
If a real upstream fork is wanted later, this directory's diff against
`808b53c` is exactly the patch to carry over.

## What was excluded and why

Only the pieces this project's pipeline (RTMO detect+track -> SAM 3D Body ->
MHR, single clip, no robot teleop) actually touches were copied:

- `sam_3d_body/` -- the model package, unmodified except `tools/build_detector.py`.
- `tools/` -- detector/segmentor/FOV builders and vis utils.
- `checkpoints/sam-3d-body-dinov3/model_config.yaml` -- config referenced by the loader.
- `LICENSE`, `README.md`, `demo.py` -- reference/citation, kept for context.
- `setup_env.sh` -- kept for documentation, edited per `docs/PRD.md` G3 (see
  the file's own header comment); the real build is Modal's `cv_image` in
  `modal_app.py`, which does not execute this script.

Not vendored, all unrelated to a dance-video pipeline: `mhr2smpl/` (SMPL
conversion for humanoid robot teleop), `mocap/` and `record_realsense*.py`
(realtime RealSense camera streaming), `notebook/` (demo notebook), `data/`
(dataset prep scripts), `assets/` (README marketing images/PDF),
`convert_*_trt.py` and `build_tensorrt.sh` (TensorRT engine conversion --
skipped entirely per G4), `demo_human.py` and `profile_nsight.py` (this
project writes its own video pipeline instead of adapting the single-image
demo scripts).

## Modifications made here (beyond upstream `808b53c`)

- `tools/build_detector.py`: added an `"rtmo"` branch to `HumanDetector`,
  registering `tools/rtmo_detector.py`'s adapter alongside the existing
  `vitdet`/`yolo`/`yolo_pose` entries. No other line in this file changed.
- `tools/rtmo_detector.py`: new file, not upstream. RTMO + ByteTrack adapter
  (see its own docstring for the specific rtmlib bug it works around).
- `setup_env.sh`: removed `ultralytics`, `tensorrt-cu12*`, `smplx`/`chumpy`,
  MoGe, `pyzmq`/`pyrealsense2`; added `rtmlib`/`bytetracker`/`onnxruntime-gpu`.
- Nothing in `sam_3d_body/models/meta_arch/sam3d_body.py` was touched --
  `_get_hand_box_from_yolo_pose` (~line 3430) is pure numpy keyed to COCO-17
  wrist indices and needs no ultralytics-specific change.

## W8 (2026-09-18): real motion through export, multi-dancer cap

- `sam_3d_body/models/heads/mhr_head.py`: `_mhr_forward_core` now also returns
  `curr_skel_state` (additive 6th tuple element; already computed internally,
  just wasn't returned). Threaded through `_head_forward_core`,
  `_head_forward_core_slim` (ignores it), `mhr_forward` (new
  `return_skel_state` kwarg, both its compiled and non-compiled paths), and
  `forward()`'s output dict as `"skel_state"`. Closes the neutral-pose gap in
  `docs/GATE-REPORT.md` G6 -- this is the exact tensor
  `Character.save_gltf_from_skel_states` needs for real per-frame motion.
- `sam_3d_body/sam_3d_body_estimator.py`: `process_one_image`'s per-person
  output dict now includes `"skel_state"` (the estimator's raw (127, 8) array
  for that person), sourced from the above.
- `tools/process_clip.py`: two-pass structure (detect-only pass to pick the
  active dancers, then a reconstruction pass for routine leads, up to
  `dancer_select.MAX_MESHES = 6`) and an
  `on_progress` callback for job-status wiring (see `test_process_clip.py`).
- `tools/dancer_select.py`: new file, not upstream. Which of track_hygiene's
  bodies are the main dancers (presence, size, box-relative motion,
  centrality); the rest are extras. Pure numpy; `test_dancer_select.py`.
- `tools/choreography.py` compares pose and motion across time before
  choosing representatives. Covered by `test_choreography.py`.
- `tools/track_hygiene.py`: new file, not upstream. Decides which ByteTrack ids
  are dancers after the detect-only pass (stitches one body's fragments and
  duplicate boxes into one id, drops blips and reflections); replaced the old
  `select_confident_tracks` frame-count threshold. Pure numpy;
  `test_track_hygiene.py` is its self-check.

## Bone constraints (branch `bone-constraints`)

- `tools/skeleton_constraints.py`: new file, not upstream. Per-frame anatomical
  bone-length constraint over MHR's 127-joint hierarchy, plus the per-joint
  confidence signal the suppression stage consumes. Pure numpy, no torch/CV
  dependency; `test_skeleton_constraints.py` is its self-check.
- `tools/process_clip.py`: one marked block at the end of `process_clip`
  calling `constrain_clip` over the finished `per_frame` data, and one import.
  Nothing else in the file changed.

## Hands / crop rects (branch `hands`)

- `tools/hand_crops.py`: new file, not upstream. Hand and foot video-crop
  rectangles (normalized to the frozen `MotionResult` `CropRect` shape) plus a
  per-hand confidence for the 3D finger pose. Pure numpy, no torch/CV
  dependency; `test_hand_crops.py` is its self-check. Its module docstring
  carries the measurements that decided against adding a hand model.
- `tools/process_clip.py`: one marked block at the end of `process_clip`
  calling `annotate_clip`, and one import. Nothing else in the file changed.
- **Not changed, but worth knowing:** `sam_3d_body/metadata/mhr70.py`'s two
  WRIST entries are swapped relative to the rest of that name list. Verified on
  solo-01 and solo-07: its `left-wrist` sits 0.11 m from the 127-joint
  skeleton's `r_wrist` and 0.56 m from `l_wrist`, while every elbow and all 40
  finger names are correctly sided. Nothing in this pipeline reads those two
  entries, so the vendored file is left untouched rather than forked further.
