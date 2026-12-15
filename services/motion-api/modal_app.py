"""Modal infrastructure for the stepwise motion pipeline.

Staged deliberately. Each stage runs on its own so a failure tells you *which*
thing broke instead of dumping a wall of pip output:

    modal run modal_app.py::verify_gpu        # stage 1: does CUDA work at all
    modal run modal_app.py::download_weights  # stage 2: gated access + cache (CPU, cents)
    modal run modal_app.py::inspect_weights   # stage 3: what did we actually get

Stage 2 needs no GPU. Run it first: it proves the HuggingFace gate was granted
and caches the weights into a Volume so later GPU runs start warm.

Environment pins come from docs/PRD.md (G3) and are not arbitrary.
Fast-SAM-3D-Body's setup script requires Python 3.11 / Torch 2.5.1 / cu124
because Detectron2 compiles against that CUDA toolkit. pymomentum is
deliberately NOT installed here: its wheels target Python 3.12/3.13 with Torch
2.8, which is incompatible with this image. glTF export gets its own image.
"""

import os

import modal

APP_NAME = "stepwise-motion"
# Modal sets MODAL_ENVIRONMENT inside each container. The preview deploy
# command sets it locally too. Never mount a main upload or results Volume.
PREVIEW = os.getenv("MODAL_ENVIRONMENT") == "staging" or modal.config.config.get("environment") == "staging"

# Modal validates every function's GPU request when the app loads, so a GPU spec
# anywhere blocks even CPU-only functions if the account has no payment method.
# Override to run the CPU stages (download_weights, inspect_weights) before
# billing is configured:  STEPWISE_GPU= modal run modal_app.py::download_weights
GPU_TIER = os.environ.get("STEPWISE_GPU", "L40S") or None

# Gated. Access must be granted at huggingface.co/facebook/sam-3d-body-dinov3
# to the same account the HF_TOKEN belongs to.
SAM3D_REPO = "facebook/sam-3d-body-dinov3"
SAM3D_FALLBACK = "facebook/sam-3d-body-vith"

app = modal.App(APP_NAME)

# Persists between runs, so multi-GB weights download exactly once.
weights = (modal.Volume.from_name("stepwise-weights", environment_name="main")
           .with_mount_options(read_only=True) if PREVIEW
           else modal.Volume.from_name("stepwise-weights", create_if_missing=True))
WEIGHTS_DIR = "/weights"

# evaluation/clips.yaml is the manifest (versioned); the actual video bytes
# live only here, fetched by evaluation/fetch.py. See evaluation/README.md.
eval_clips = modal.Volume.from_name("stepwise-eval", create_if_missing=True)
CLIPS_DIR = "/clips"

# Pipeline output (npz per clip) -- separate from weights/eval so a results
# wipe never risks the multi-GB downloads.
results = modal.Volume.from_name("stepwise-results", create_if_missing=True)
RESULTS_DIR = "/results"

# W4: real user uploads, separate from the versioned eval-clip manifest above --
# api.py writes here directly (Volume access works from any process with a
# Modal token, not just inside a container). run_clip checks this volume
# first, falling back to eval_clips, so evaluation/*.py's existing clip_id-only
# calls (no upload involved) keep working unchanged.
uploads = modal.Volume.from_name("stepwise-uploads", create_if_missing=True)
UPLOADS_DIR = "/uploads"

# Modal resolves every Secret referenced anywhere in the app at load time, so a
# missing 'huggingface' secret would block even functions that never touch it
# (verify_gpu, for one). Degrade gracefully: stage 1 stays runnable before the
# token exists, and download_weights raises its own clear error if it is absent.
try:
    HF_SECRET = [] if PREVIEW else [modal.Secret.from_name("huggingface")]
except Exception:  # noqa: BLE001 -- any lookup failure means "not configured yet"
    HF_SECRET = []


def optional_secret(name: str) -> list:
    """`[Secret]` if it exists in this Environment, `[]` if it does not.

    `modal.Secret.from_name` is lazy -- it returns a handle and only fails when
    the deploy resolves it -- so the try/except around HF_SECRET above catches
    nothing, and a missing Secret takes down the whole `modal deploy` including
    every function that never referenced it. `.hydrate()` forces the lookup
    here, where it can be answered with "not configured yet" instead of a
    traceback. This is the difference between "the API cannot be deployed until
    Neon exists" and "the API is deployed and says in /health that Neon does
    not exist yet".
    """
    if PREVIEW:
        # Required dependencies for an isolated trial. A missing secret
        # must stop a deploy instead of accidentally opening the origin.
        if name in {"stepwise-r2", "stepwise-origin", "stepwise-invite"}:
            return [modal.Secret.from_name(name, environment_name="staging")]
        return []
    try:
        s = modal.Secret.from_name(name)
        s.hydrate()
        return [s]
    except Exception:  # noqa: BLE001 -- any lookup failure means "not configured yet"
        print(f"[modal_app] Secret {name!r} not found; continuing without it.")
        return []


# Sentry (observability.py). `SENTRY_DSN_BACKEND` from ~/.stepwise-secrets/sentry.env.
# Absent -> observability.init() is a no-op and errors stay in Modal's one-day
# logs, exactly as before this existed.
SENTRY_SECRET = optional_secret("stepwise-sentry")


def _deployed_sha() -> str | None:
    """The commit being deployed, read from git on the DEPLOYING machine.

    Only meaningful locally: inside a container there is no .git, and the value
    that matters is the one baked into the function spec at `modal deploy`.
    `-dirty` is appended when the tree has uncommitted changes, because a
    release name that claims a commit the code does not match is worse than
    none -- it sends whoever reads the Sentry event to the wrong diff.
    """
    if not modal.is_local():
        return None
    import subprocess
    here = os.path.dirname(os.path.abspath(__file__))
    try:
        sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=here, text=True,
                                      stderr=subprocess.DEVNULL).strip()
        dirty = subprocess.check_output(["git", "status", "--porcelain"], cwd=here, text=True,
                                        stderr=subprocess.DEVNULL).strip()
    except Exception:  # noqa: BLE001 -- no git, not a checkout: deploy without a release
        return None
    return f"{sha}-dirty" if dirty else sha


# A per-function env var, not an image layer: an `.env()` on the image would
# rebuild a layer on every commit, and a Secret is attached to the function
# spec at deploy with no build at all. It is also how DEPLOYMENT.md §7.1's
# warm-container trap shows up in Sentry: an error whose release is the
# PREVIOUS sha, after a deploy, came from a container that outlived it.
#
# ALWAYS attached, even with no sha: the container re-imports this file, gets
# None from _deployed_sha(), and must still declare the same number of
# dependencies as the deploy did, or every function dies at startup with
# "Function has N dependencies but container got N+1 object ids". Its value
# inside the container is irrelevant -- the object is bound by id at deploy.
_SHA = _deployed_sha()
OBS_SECRETS = SENTRY_SECRET + [modal.Secret.from_dict({"STEPWISE_GIT_SHA": _SHA or ""})]
OBSERVABILITY_PY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "observability.py")

# Light image for stages 1-3: just enough to prove CUDA and pull weights.
# The heavy CV stack lands in a separate image once this much is known good.
base_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install(
        "huggingface_hub[hf_transfer]==0.35.3",
        "torch==2.5.1",
        "numpy<2",
    )
    # hf_transfer does multipart downloads; meaningful for multi-GB checkpoints.
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": WEIGHTS_DIR + "/hf"})
)


VENDOR_DIR = os.path.join(os.path.dirname(__file__), "vendor", "fast-sam-3d-body")

# Baked into cv_image (see the run_commands there). facebookresearch/dinov3
# `main` as of 2026-07-15 -- the code the runtime zipball fetch was getting.
DINOV3_SHA = "6876159a11b4df116f30f667f8c9888617df0751"
DINOV3_HUB_DIR = "/root/.cache/torch/hub/facebookresearch_dinov3_main"
RTMO_URL = ("https://download.openmmlab.com/mmpose/v1/projects/rtmo/onnx_sdk/"
            "rtmo-m_16xb16-600e_body7-640x640-39e78cc4_20231211.zip")
RTMO_ONNX_PATH = ("/root/.cache/rtmlib/hub/checkpoints/"
                  "rtmo-m_16xb16-600e_body7-640x640-39e78cc4_20231211.onnx")
RTMO_ONNX_SHA256 = "750d872151ff4652f02c738efc3a547e112ce9b688fe920bc17f948e8c3afdac"

# Real CV image (stage 4+). CUDA *devel* base, not debian_slim: Detectron2
# compiles a CUDA extension at install time and needs nvcc + CUDA_HOME, which
# a runtime-only base image does not have. TORCH_CUDA_ARCH_LIST is set
# explicitly (L40S = compute capability 8.9) so the compile does not need a
# GPU attached to the build step -- it would otherwise call
# torch.cuda.get_device_capability(), which fails with no GPU visible.
#
# Pins from docs/PRD.md G3: Python 3.11, torch 2.5.1+cu124 -- Detectron2's
# pinned commit compiles against exactly that CUDA toolkit version. Do NOT
# install pymomentum here (needs Python 3.12/3.13 + torch 2.8); glTF export
# is a separate image (see gltf_image).
cv_image = (
    modal.Image.from_registry("nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install("git", "wget", "ffmpeg", "libgl1", "libglib2.0-0", "build-essential", "ninja-build")
    .env({"CUDA_HOME": "/usr/local/cuda", "TORCH_CUDA_ARCH_LIST": "8.9"})
    .pip_install("setuptools", "wheel")  # needed for --no-build-isolation installs below
    .pip_install(
        "torch==2.5.1+cu124",
        "torchvision==0.20.1+cu124",
        extra_index_url="https://download.pytorch.org/whl/cu124",
    )
    .run_commands(
        # onnxruntime-gpu doesn't vendor cuDNN/cuBLAS itself -- it dlopens
        # them at CUDA-session-creation time, and silently drops
        # CUDAExecutionProvider from get_available_providers() if it can't
        # find them (no error; verify_cv_stack's own assertion is what caught
        # this). torch's pip install above already pulled in nvidia-cudnn-cu12
        # etc. as its own dependencies, but pip doesn't put them on the
        # system linker path -- register every nvidia-*-cu12 package's lib/
        # dir with ldconfig so any process can find them, not just torch.
        "python3 -c \"import glob; print('\\n'.join(glob.glob('/usr/local/lib/python3.11/site-packages/nvidia/*/lib')))\" "
        "> /etc/ld.so.conf.d/nvidia-pip.conf && ldconfig",
    )
    .pip_install(
        # From setup_env.sh's Step 4, minus smplx/chumpy (unused -- no SMPL-X
        # path in this pipeline) and pyzmq/pyrealsense2 (realtime RealSense
        # streaming, unused for a batch clip pipeline). See PROVENANCE.md.
        "pytorch-lightning",
        "pyrender",
        "opencv-python-headless",
        "yacs",
        "scikit-image",
        "einops",
        "timm",
        "dill",
        "pandas",
        "rich",
        # W9: the temporal smoothing chain (tools/smoothing.py). PRD section 4
        # says use FilterPy rather than hand-rolling the Kalman filter; it
        # pulls scipy, which the same module uses for quaternion algebra.
        "filterpy",
        "hydra-core",
        "hydra-submitit-launcher",
        "hydra-colorlog",
        "pyrootutils",
        "webdataset",
        "chump",
        "networkx==3.2.1",
        "roma",
        "joblib",
        "seaborn",
        "wandb",
        "appdirs",
        "cython",
        "jsonlines",
        "pytest",
        "xtcocotools",
        "loguru",
        "optree",
        "fvcore",
        "black",
        "pycocotools",
        "tensorboard",
        "huggingface_hub",
    )
    .pip_install(
        # RTMO detection stack (replaces ultralytics -- see G2). No
        # tensorrt-cu12*: rtmlib has no TensorRT branch and G4 skips
        # TensorRT in the gate entirely.
        "onnx",
        # Pinned: unpinned (1.30.0 as of 2026-09) requires cuDNN 9 + CUDA 13.
        # This image is pinned to CUDA 12.4 (G3 -- Detectron2 compiles
        # against exactly that toolkit), so the newest onnxruntime-gpu fails
        # at CUDA-session-creation time with "Require cuDNN 9.* and CUDA
        # 13.*" and silently falls back to CPU. 1.20.2 is the last release
        # in the CUDA-12 era.
        "onnxruntime-gpu==1.20.2",
    )
    .pip_install(
        # --no-deps: rtmlib's own requires_dist lists plain "onnxruntime"
        # (CPU), not onnxruntime-gpu. pip installs both into the same
        # onnxruntime/ site-packages directory since they share an import
        # name, and the CPU package's files silently clobber the GPU
        # package's -- CUDAExecutionProvider vanishes from
        # get_available_providers() with no error, only a build-log warning
        # ("multiple onnxruntime packages installed to the same location").
        # numpy/opencv/tqdm are already installed above; nothing else in
        # rtmlib's requires_dist is needed.
        "rtmlib",
        extra_options="--no-deps",
    )
    .pip_install(
        # The published PyPI release of bytetracker (0.3.2) pins lap==0.4.0,
        # whose C extension does not build on Python 3.11 (uses removed
        # CPython internals -- longintrepr.h) or against this image's numpy
        # (AVX-512 FP16 intrinsics gcc here doesn't support). Current
        # upstream `main` already fixed this by switching to lapx (a
        # maintained, prebuilt-wheel drop-in for lap, still MIT) -- install
        # from source instead of the stale PyPI release.
        "git+https://github.com/kadirnar/bytetrack-pip.git",
    )
    .run_commands(
        # --no-build-isolation: needs torch already installed to compile
        # against. --no-deps: its own requirements.txt pulls in stale pins
        # that fight the ones above. CC/CXX: same clang-autodetection issue
        # as lap above -- this image only has gcc/g++.
        "CC=gcc CXX=g++ pip install "
        "'git+https://github.com/facebookresearch/detectron2.git@a1ce2f9' "
        "--no-build-isolation --no-deps",
    )
    # Last build step on purpose: a new layer here rebuilds nothing above it.
    .pip_install("sentry-sdk>=2.35,<3")
    # The two things every cold start used to download (docs/research/
    # pipeline-latency.md #2), fetched once here instead, pinned, and put
    # exactly where the runtime code already looks first -- so no job ever
    # touches github.com or download.openmmlab.com, and neither being down can
    # fail one.
    #   * dinov3's hub code: sam_3d_body/models/backbones/dinov3.py loads
    #     ~/.cache/torch/hub/facebookresearch_dinov3_main with source="local"
    #     when it exists (it used to fetch the `main` zipball). Weights are not
    #     in it -- pretrained=False; they come from the SAM 3D Body checkpoint.
    #   * RTMO-m/body7: rtmlib's download_checkpoint returns the cached .onnx
    #     without a network call when it is present. Same URL as
    #     tools/rtmo_detector.py's RTMO_M_BODY7_URL; the hash is of the onnx
    #     that zip held on 2026-09-24.
    .run_commands(
        f"mkdir -p {DINOV3_HUB_DIR} && cd {DINOV3_HUB_DIR} && git init -q"
        f" && git fetch -q --depth 1 https://github.com/facebookresearch/dinov3 {DINOV3_SHA}"
        " && git checkout -q FETCH_HEAD",
        "python3 -c \"from rtmlib.tools.file import download_checkpoint; "
        f"print(download_checkpoint('{RTMO_URL}'))\"",
        f"echo '{RTMO_ONNX_SHA256}  {RTMO_ONNX_PATH}' | sha256sum -c -",
    )
    # Mounted at container start, not baked into the image layer -- editing
    # the adapter doesn't force a rebuild of everything above it.
    .add_local_dir(VENDOR_DIR, remote_path="/app/fast-sam-3d-body")
    .add_local_file(OBSERVABILITY_PY, remote_path="/app/observability.py")
    # The processing screen's early results (detections sidecar, counts milestone).
    .add_local_file(os.path.join(os.path.dirname(__file__), "milestones.py"),
                    remote_path="/app/milestones.py")
    # The tombstone check every writer makes (retention.ensure_not_removed).
    .add_local_file(os.path.join(os.path.dirname(__file__), "retention.py"),
                    remote_path="/app/retention.py")
    # W9: the static MHR skeleton (parent indices + joint names) that
    # tools/smoothing.py needs to work in parent-local space. Same file api.py
    # reads; generated once by dump_joint_hierarchy below.
    .add_local_file(
        os.path.join(os.path.dirname(__file__), "mhr_joint_hierarchy.json"),
        remote_path="/app/mhr_joint_hierarchy.json",
    )
)


@app.function(image=cv_image, gpu=GPU_TIER, volumes={WEIGHTS_DIR: weights}, timeout=1800)
def verify_cv_stack():
    """Stage 4: does the real CV image actually work end to end?

    Cheaper and more diagnostic than jumping straight to a full clip: proves
    Detectron2 imports (compiled correctly against CUDA_HOME), RTMO actually
    runs on CUDAExecutionProvider (not silently on CPU), and ByteTrack tracks
    across a couple of synthetic frames -- before spending GPU time on a real
    clip.
    """
    import os
    import time

    import cv2
    import numpy as np
    import onnxruntime as ort
    import torch

    print(f"torch {torch.__version__}, cuda available: {torch.cuda.is_available()}")
    assert torch.cuda.is_available(), "CUDA not available in cv_image"

    print("\n--- detectron2 ---")
    import detectron2

    print(f"detectron2 {detectron2.__version__}, compiled ok (import succeeded)")

    print("\n--- onnxruntime providers ---")
    print(f"onnxruntime {ort.__version__}")
    # rtmlib's BaseTool never calls this, so it also happens at import time in
    # tools/rtmo_detector.py -- called again here so this check is accurate
    # even if that import hasn't happened yet in this process. Guarded: pinned
    # onnxruntime-gpu==1.20.2 predates preload_dlls (added in 1.21).
    if hasattr(ort, "preload_dlls"):
        ort.preload_dlls()
    print(ort.get_available_providers())
    assert "CUDAExecutionProvider" in ort.get_available_providers(), (
        "onnxruntime-gpu did not register CUDAExecutionProvider -- would silently "
        "fall back to CPU"
    )

    print("\n--- RTMO + ByteTrack on a synthetic frame ---")
    import sys

    sys.path.insert(0, "/app/fast-sam-3d-body")
    from tools.rtmo_detector import RTMODetector

    detector = RTMODetector(device="cuda:0")  # default onnx_model is RTMO-m/body7@640x640
    # Verify the ONNXRuntime session it built is actually on CUDA, not CPU.
    providers = detector.rtmo.session.get_providers()
    print(f"RTMO session providers: {providers}")
    assert providers[0] == "CUDAExecutionProvider", f"RTMO fell back to {providers}"

    frame = (np.random.rand(480, 640, 3) * 255).astype(np.uint8)
    t0 = time.time()
    result = detector.run_human_detection(frame)
    dt = time.time() - t0
    print(f"one frame: {dt * 1000:.1f}ms, boxes={result['boxes'].shape}, "
          f"keypoints={result['keypoints'].shape}")
    assert result["boxes"].shape[1] == 4
    assert result["keypoints"].shape[1:] == (17, 3)

    return {
        "torch": torch.__version__,
        "cuda": torch.version.cuda,
        "ort_providers": ort.get_available_providers(),
        "one_frame_ms": round(dt * 1000, 1),
    }


# Modal's published on-demand rates as of 2026-09 (docs/PRD.md G7: measure,
# don't trust published FPS/cost figures -- this is our own input to that
# math, not a vendor claim about the pipeline itself).
GPU_HOURLY_USD = {"L40S": 1.95, "A10G": 1.10, "T4": 0.59}


# The pre-warmed GPU container's inbox, one key per ingest request (see
# Reconstructor.run_when_handed and api.py _prewarm_gpu). Resolved by name at
# runtime on both sides; no function declares it, so no dependency count moves.
gpu_handoff = modal.Dict.from_name("stepwise-gpu-handoff", create_if_missing=True)
# How long a pre-warmed container waits for its job: past the slowest link
# fetch measured (43 s), with room for a slow upload. Missing it costs a cold
# start, never the job -- api.py then spawns run() itself.
HANDOFF_WAIT_S = 180

SAM3D_CKPT = f"{WEIGHTS_DIR}/facebook__sam-3d-body-dinov3/model.ckpt"
SAM3D_MHR = f"{WEIGHTS_DIR}/facebook__sam-3d-body-dinov3/assets/mhr_model.pt"


@app.cls(
    image=cv_image,
    gpu=GPU_TIER,
    volumes={WEIGHTS_DIR: weights, CLIPS_DIR: eval_clips, UPLOADS_DIR: uploads, RESULTS_DIR: results},
    secrets=OBS_SECRETS + [modal.Secret.from_dict({"RECON_BATCH": "8" if PREVIEW else "1"})],
    timeout=3600,
    # Without a reservation the container got Modal's small default share, and
    # the per-frame loop (JPEG decode, numpy, launching CUDA kernels one frame
    # at a time) is CPU-bound: identical runs measured 0.34-0.6 s/frame
    # (docs/research/pipeline-latency.md #5). ~$0.01 a job at 4 cores.
    cpu=4.0,
    # Explicit, so a long clip cannot be squeezed by Modal's default request:
    # 11.2 GB peak RSS measured on a 2-dancer 33 s clip, almost all of it the
    # models and CUDA host state. Without pred_vertices, per_frame's kept
    # arrays come to ~10 KB a person-frame (estimated): ~0.2 GB at 6 dancers
    # x 180 s. 16 GiB holds that with headroom (docs/research/long-clips.md).
    memory=16384,
    # The isolated preview exercises single-person batches of eight. The
    # production default stays at one until a side-by-side comparison.
    min_containers=0,
    # The spend ceiling in GPUs: at most 10 L40S at once (~$20/hour), the
    # Modal Starter plan's GPU concurrency today. Explicit so a plan upgrade
    # cannot silently multiply it; jobs past it queue (stages.started, the
    # analytics queue-wait alert). Raise deliberately, with the global cap.
    max_containers=1 if PREVIEW else 10,
    scaledown_window=15 if PREVIEW else 60,
)
class Reconstructor:
    """The GPU stage, with its models loaded once per container instead of
    once per job (docs/research/pipeline-latency.md #2: 20-25 s every job).

    api.py spawns `run_when_handed()` the moment an upload/link request
    arrives, so the cold start and model load overlap ingest, and hands the
    job over once the clip is stored. `run()` is run_clip below, unchanged in
    contract, for everything else (retries, evaluation, a missed hand-off).

        modal run modal_app.py::Reconstructor.run --clip-id solo-01
    """

    @modal.enter()
    def load(self):
        import sys
        from concurrent.futures import ThreadPoolExecutor

        sys.path.insert(0, "/app/fast-sam-3d-body")
        from tools.process_clip import load_detector, load_model

        self._load_model = lambda: load_model(SAM3D_CKPT, SAM3D_MHR)
        self._pool = ThreadPoolExecutor(1)
        # In the background: the first clip's ffmpeg + detection pass (13-41 s)
        # runs while this loads, and process_clip only waits on it before pass 2.
        self.model = self._pool.submit(self._load_model)
        self.detector = load_detector()

    @modal.method()
    def run(self, clip_id: str, fps: float = 15.0, max_seconds: float = 180.1, bbox_thr: float = 0.1,
            job_id: str | None = None, retry_count: int = 0, beats_call_id: str | None = None):
        return self._run(clip_id=clip_id, fps=fps, max_seconds=max_seconds, bbox_thr=bbox_thr,
                         job_id=job_id, retry_count=retry_count, beats_call_id=beats_call_id)

    @modal.method()
    def add_extra_track(self, clip_id: str, job_id: str, track_id: int):
        """Share the regular reconstruction queue, weights and GPU cap."""
        if self.model.done() and self.model.exception() is not None:
            self.model = self._pool.submit(self._load_model)
        return _recover_and_report(clip_id, job_id, track_id, self.detector, self.model)

    @modal.method()
    def run_when_handed(self, token: str):
        """Pre-warm, then run the job api.py hands over under `token`.

        ONE input per job, on purpose. A no-op warm() spawned beside a later
        run() was tried first and measured: whenever run() queued while the
        warm container was still booting, Modal started a second GPU container
        for it (2 of 3 cold runs, ~$0.04 each). Here the job reaches the
        container that is already starting, through gpu_handoff.

        Every write is first-wins (skip_if_exists), so giving up is race-free:
        either this claims the key with "closed" and api.py's later put fails
        (it then spawns run() itself), or api.py's job is already there.
        """
        import time

        deadline = time.time() + HANDOFF_WAIT_S
        while True:
            msg = gpu_handoff.get(token)
            if msg is None:
                if time.time() > deadline and gpu_handoff.put(token, {"closed": True}, skip_if_exists=True):
                    print(f"[handoff] nothing handed over in {HANDOFF_WAIT_S}s")
                    return None
                time.sleep(0.25)
                continue
            gpu_handoff.pop(token, None)
            if "job" not in msg:
                return None  # the request ended without a job: refused, deduped or failed
            return self._run(**msg["job"])

    def _run(self, clip_id: str, **kwargs):
        import sys
        sys.path.insert(0, "/app")
        import retention

        try:
            # Before any GPU time is spent: a lesson removed while this job
            # queued, or while a container warmed up for it, is never started.
            # reload() so this container's mount also stops showing a stale
            # snapshot of the Volume (the upload, a previous run's npz).
            retention.ensure_not_removed(results, clip_id, reload=True)
            if self.model.done() and self.model.exception() is not None:
                # A failed load must not poison a warm container for every later job.
                self.model = self._pool.submit(self._load_model)
            return run_clip(clip_id, **kwargs, detector=self.detector, model=self.model)
        except retention.Removed:
            # No `failed` status: the tombstone is the only record. Whatever
            # was written after the removal (by this run, or the dispatch that
            # raced it) is taken back here.
            return retention.stop_and_sweep(uploads, results, clip_id,
                                            kwargs.get("job_id") or f"job_{clip_id}",
                                            {RESULTS_DIR: results, UPLOADS_DIR: uploads})


def run_clip(clip_id: str, fps: float = 15.0, max_seconds: float = 180.1, bbox_thr: float = 0.1,
             job_id: str | None = None, retry_count: int = 0, beats_call_id: str | None = None,
             detector=None, model=None):
    """Stage 5: the week-one deliverable. One real clip -- a real user upload
    (services/motion-api/api.py writes it to the `stepwise-uploads` Volume) or
    an evaluation/clips.yaml clip (the `stepwise-eval` Volume, checked as a
    fallback so evaluation/*.py's existing calls are unaffected) -- through
    RTMO+ByteTrack -> SAM3DBodyEstimator, every main dancer, up to 6; everyone
    else in frame is an extra (tools/dancer_select.py), never reconstructed.

    W8: emits job-status.schema.json-compliant progress documents to the
    results Volume as `{job_id}.job-status.json`, one write per real pipeline
    stage transition. W4: api.py's HTTP layer polls/serves this file, and this
    function spawns export_clip_gltf once reconstruction succeeds (spec item 2)
    and returns, releasing the GPU. Export, on a CPU container, writes the
    terminal status, so "succeeded" is still only written once a GLB exists for
    every dancer and is published, not right after reconstruction.

    Runs inside `Reconstructor.run` (models already loaded, handed in as
    `detector`/`model`); called bare it loads them itself.

    Flow redesign: `beats_call_id` is the propose_counts call api.py spawned at
    dispatch. This worker only collects it (never re-proposes), and carries
    what it has learned so far in the status document's optional `milestones`
    -- counts, dancer count, frames built -- plus a `{clip_id}.detections.json`
    sidecar after the detection pass, so the processing screen can show real
    intermediate results instead of a spinner.
    """
    import json
    import os
    import resource
    import shutil
    import sys
    import time

    import modal as _modal

    sys.path.insert(0, "/app/fast-sam-3d-body")
    from tools.process_clip import NoDancerFound, process_clip, save_clip_result
    sys.path.insert(0, "/app")
    import observability
    import retention
    from milestones import build_detections, build_extras, counts_milestone

    job_id = job_id or f"job_{clip_id}_{int(time.time())}"
    # Before every durable write: a removal raises retention.Removed here and
    # Reconstructor._run stops the job and sweeps (see retention.py).
    def guard() -> None:
        retention.ensure_not_removed(results, clip_id)
    tags = {"clip_id": clip_id, "job_id": job_id, "retry_count": retry_count}
    beats_path = f"{RESULTS_DIR}/{clip_id}.beats.json"

    # Beats are CPU-only and independent of reconstruction. api.py spawns them
    # at dispatch so they land while the GPU cold-starts; this worker collects
    # that call. A retry reuses the file an earlier attempt's call wrote, and a
    # direct invocation (evaluation/*.py, `modal run`) spawns its own -- in
    # every case exactly one propose_counts runs per clip.
    beats_call = None
    milestones: dict = {}
    if os.path.exists(beats_path):
        milestones["counts"] = counts_milestone(json.load(open(beats_path)))
    elif beats_call_id:
        beats_call = _modal.FunctionCall.from_id(beats_call_id)
    else:
        beats_call = propose_counts.spawn(clip_id)

    def poll_beats() -> None:
        """Non-blocking: fold the counts into milestones the moment they exist."""
        if beats_call is None or "counts" in milestones:
            return
        try:
            milestones["counts"] = counts_milestone(beats_call.get(timeout=0))
        except (_modal.exception.TimeoutError, TimeoutError):
            pass  # still listening
        except Exception:  # noqa: BLE001 -- collected (and reported) before export
            milestones["counts"] = None

    def write_status(state: str, stage_message: str, progress, error=None):
        poll_beats()
        _write_job_status(job_id, state, stage_message, progress, retry_count, error,
                          {k: v for k, v in milestones.items() if v is not None}, clip_id=clip_id)

    # When each stage began, epoch seconds: the job's waterfall, written into
    # performance.json so "where did the time go" is a query, not a log scrape.
    stage_at = {"started": time.time()}

    def on_progress(stage: str, message: str, progress, frames_done=None, frames_total=None) -> None:
        stage_at.setdefault("finishing" if progress == 0.95 else stage, time.time())
        if frames_done is not None:
            milestones["frames_done"], milestones["frames_total"] = frames_done, frames_total
        write_status("processing", message, progress)

    def on_detections(d: dict) -> None:
        # Best-effort: a sidecar that fails to write costs the overlay, never the job.
        guard()  # outside the try below: a removal stops the job, not just the sidecar
        try:
            # Limit transfer on a phone for large casts while retaining every
            # active dancer. Never publish an excluded spectator's keypoints.
            density = len(d["active_track_ids"]) * len(d["sample_times_s"])
            doc = build_detections(
                d["sample_times_s"], d["raw_detections"], d["active_track_ids"],
                d["frame_width"], d["frame_height"], routines=d["routines"],
                target_fps=max(3.0, 15 * min(1, 16_000 / max(density, 1))),
            )
            with open(f"{RESULTS_DIR}/{clip_id}.detections.json", "w") as f:
                json.dump(doc, f, separators=(",", ":"))
            milestones["dancers"] = len(doc["dancers"])
        except Exception as e:  # noqa: BLE001
            print(f"[detections] {clip_id}: sidecar not written ({type(e).__name__}: {e})")

        # Keep the picker's thumbnail coordinates separate. No bystander
        # skeletons, images or frame histories go into the lesson.
        if d.get("extra_track_ids") and d["active_track_ids"]:
            import gzip
            guard()
            try:
                cards = build_extras(d["sample_times_s"], d["raw_detections"], d["extra_track_ids"],
                                     d["frame_width"], d["frame_height"])
                with gzip.open(f"{RESULTS_DIR}/{clip_id}.extras.json.gz", "wt") as f:
                    json.dump(cards, f, separators=(",", ":"))
            except Exception as e:
                print(f"[extras] {clip_id}: thumbnails unavailable ({type(e).__name__})")

    write_status("queued", "", None)

    upload_path = f"{UPLOADS_DIR}/{clip_id}.mp4"
    if not os.path.exists(upload_path):
        # Real bug caught by an actual end-to-end run (see docs/GATE-REPORT.md
        # W4 addendum): a container started immediately after api.py's
        # batch_upload().commit() can win a race against that commit's
        # propagation and see a stale mount, silently falling through to the
        # eval-clip path and failing with a confusing "file not found in the
        # wrong volume" error. One reload() + recheck before falling back to
        # the eval volume is the cheap fix; this is a Volume, not a queue --
        # there is no delivery guarantee beyond "eventually consistent".
        uploads.reload()
    video_path = upload_path if os.path.exists(upload_path) else f"{CLIPS_DIR}/{clip_id}.mp4"

    # A warm container runs many clips; their frames must not pile up in /tmp.
    frames_dir = f"/tmp/{clip_id}_frames"
    shutil.rmtree(frames_dir, ignore_errors=True)
    t0 = time.time()
    try:
        result = process_clip(
            video_path=video_path,
            checkpoint_path=SAM3D_CKPT,
            mhr_path=SAM3D_MHR,
            frames_dir=frames_dir,
            fps=fps,
            max_seconds=max_seconds,
            bbox_thr=bbox_thr,
            on_progress=on_progress,
            on_detections=on_detections,
            detector=detector,
            model=model,
        )
    except NoDancerFound:
        write_status("failed", "", None, error={
            "code": "no_dancer_found", "retryable": False,
            "message": "We couldn't follow a dancer clearly enough for 3D. You can still practise with the video.",
        })
        return {"refused": True, "reason": "no_dancer_found"}
    except retention.Removed:
        raise  # not a failure: the lesson was taken down (Reconstructor._run sweeps)
    except Exception as e:  # noqa: BLE001 -- surface as a job-status failure, not a bare crash
        write_status(
            "failed", "",
            None,
            error={"code": "pipeline_error", "message": "3D processing stopped. Try again.", "retryable": True},
        )
        observability.capture(e, "run_clip", stage="reconstruct", **tags)
        raise
    finally:
        shutil.rmtree(frames_dir, ignore_errors=True)
    wall_s = time.time() - t0
    stage_at["processed"] = time.time()

    out_path = f"{RESULTS_DIR}/{clip_id}.npz"
    guard()
    save_clip_result(result, out_path)
    guard()  # the save takes seconds; recheck before it becomes durable
    results.commit()

    cost = wall_s / 3600 * GPU_HOURLY_USD.get(GPU_TIER, 0.0)
    n_dancers = len(result["confident_track_ids"])

    # Real, measured numbers for MotionResult.model_report.measured_performance
    # (motion-result.schema.json) -- api.py reads this rather than re-deriving
    # fps/vram/cost from the npz itself.
    perf = {
        "fps": round(result["n_frames_total"] / result["elapsed_s"], 3) if result["elapsed_s"] > 0 else 0.0,
        "peak_vram_mb": round(result["peak_vram_bytes"] / 1e6, 1),
        "cost_usd": round(cost, 4),
        # Which ByteTrack ids were stitched together or dropped as junk, and
        # why (tools/track_hygiene.py). Operator-only: motion_result.py passes
        # just the three numbers above into the MotionResult.
        "track_hygiene": result.get("track_hygiene", []),
        # Who is a main dancer and who an extra, with the numbers behind it
        # (tools/dancer_select.py). Operator-only, like track_hygiene.
        "dancer_selection": result.get("dancer_selection", []),
        "routines": result.get("routines", []),
        "stage_at": {k: round(v, 2) for k, v in stage_at.items()},
        # This container's peak RSS so far (a warm one has run earlier clips
        # too): what Reconstructor's `memory=` is sized against.
        "peak_rss_mb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
    }
    guard()
    with open(f"{RESULTS_DIR}/{clip_id}.performance.json", "w") as f:
        json.dump(perf, f)

    # Collected, not written: propose_counts writes and commits
    # `{clip_id}.beats.json` itself (same hand-off pattern as performance.json:
    # this stage has the video, the export stage has the timeline). Waiting on
    # the call here is what guarantees the file is committed before
    # export_clip_gltf reloads the Volume and reads it.
    if beats_call is not None:
        try:
            beats_call.get()
        except Exception as e:  # noqa: BLE001 -- a beat failure is never a job failure
            guard()  # a removal cancels the proposal; that is not a beat failure
            print(f"[beats] {clip_id}: proposal stage failed ({type(e).__name__}: {e})")
            # Warning, not error: the lesson still ships, just without proposed
            # counts. Reported anyway -- a beat stage that fails on every clip
            # would otherwise look exactly like clips with no audio.
            observability.capture(e, "run_clip", level="warning", stage="beats", **tags)

    print(
        f"\nSAVED {out_path}\n"
        f"wall clock: {wall_s:.1f}s  pipeline-internal: {result['elapsed_s']:.1f}s\n"
        f"peak VRAM: {result['peak_vram_bytes'] / 1e9:.2f} GB\n"
        f"dancers reconstructed: {n_dancers}\n"
        f"frames: {result['n_frames_ok']}/{result['n_frames_total']} reconstructed\n"
        f"estimated cost at ${GPU_HOURLY_USD.get(GPU_TIER, 0.0)}/hr ({GPU_TIER}): ${cost:.4f}\n"
        "(warm compute only -- excludes cold start, storage, retries, idle billing; see PRD G7. "
        "Measured for THIS clip's dancer count -- do not extrapolate the solo-01 gate numbers.)"
    )

    # W4 spec item 2: dispatch export ONLY after run_clip succeeds, in order.
    # Spawned, not .remote(): export is CPU work, and blocking here held this
    # L40S idle for the whole export -- once 286 s while export itself queued
    # for a GPU (docs/research/pipeline-latency.md #1). export_clip_gltf now
    # owns the terminal status write, in the same strict order as before:
    # files committed -> R2 published -> "succeeded"; any failure there is a
    # retryable `export_error`. This status is the last thing run_clip writes,
    # and it is committed before the spawn, so it can never land after export's.
    write_status("processing", "Building the 3D body file", 0.97)
    guard()
    clip_s = float(result["sample_times_s"][-1]) if len(result["sample_times_s"]) else 0.0
    export_timeout = export_timeout_s(clip_s)
    try:
        export_call = _with_timeout(export_clip_gltf, clip_s).spawn(clip_id, job_id, retry_count)
    except Exception as e:  # noqa: BLE001 -- could not even hand over to export
        write_status(
            "failed", "", None,
            error={"code": "export_error", "message": "3D export stopped. Try again.", "retryable": True},
        )
        observability.capture(e, "run_clip", stage="export", **tags)
        raise
    # For api.py's export watchdog (_fail_dead_export): an export container
    # killed without raising (OOM, timeout, crash) writes no terminal status,
    # so the API asks Modal about this call once the job has sat here too long.
    # Beside the GPU/beats ids api.py recorded for removal. Best-effort: without
    # it the watchdog falls back to time alone.
    try:
        key = f"calls:{job_id}"
        gpu_handoff[key] = dict(gpu_handoff.get(key) or {}, export=export_call.object_id,
                                export_at=time.time(), retry_count=retry_count,
                                export_timeout=export_timeout)
    except Exception as e:  # noqa: BLE001
        print(f"[export] could not record the export call for {job_id}: {e}")

    return {
        "refused": False,
        "wall_s": wall_s,
        "peak_vram_gb": round(result["peak_vram_bytes"] / 1e9, 2),
        "n_dancers": n_dancers,
        "n_frames_ok": result["n_frames_ok"],
        "n_frames_total": result["n_frames_total"],
        "estimated_cost_usd": round(cost, 4),
        # FunctionCall.from_id(...).get() to wait on it (e.g. evaluation).
        "export_call_id": export_call.object_id,
    }


def _extras_status_path(clip_id: str) -> str:
    return f"{RESULTS_DIR}/{clip_id}.extras-add.json"


def _write_extras_status(clip_id: str, track_id: int, state: str, error: dict | None = None) -> None:
    """Record one extra's add-to-lesson progress, for api.py's
    `GET /jobs/{job_id}/extras` to show. Best-effort and pipeline-internal
    (not a motion-contract document, like performance.json or detections.json):
    a write that fails costs the picker a status update, never the
    reconstruction or export it is reporting on."""
    import json
    import time

    try:
        path = _extras_status_path(clip_id)
        try:
            doc = json.load(open(path))
        except FileNotFoundError:
            doc = {}
        doc[str(track_id)] = {"state": state, "error": error, "updated_at": time.time()}
        with open(path, "w") as f:
            json.dump(doc, f)
        results.commit()
    except Exception as e:  # noqa: BLE001
        print(f"[extras] {clip_id} track {track_id}: could not record status ({type(e).__name__}: {e})")


def _recover_and_report(clip_id: str, job_id: str, track_id: int, detector, model) -> dict:
    import sys
    sys.path.insert(0, "/app")
    import retention

    try:
        retention.ensure_not_removed(results, clip_id, reload=True)
        try:
            out = _add_extra_track(clip_id, job_id, track_id, detector, model)
        except retention.Removed:
            raise
        except Exception:
            retention.ensure_not_removed(results, clip_id)
            _write_extras_status(clip_id, track_id, "failed", {
                "code": "reconstruction_error", "retryable": True})
            raise
        retention.ensure_not_removed(results, clip_id)
        return out
    except retention.Removed:
        return retention.stop_and_sweep(uploads, results, clip_id, job_id,
                                        {RESULTS_DIR: results, UPLOADS_DIR: uploads})


def _add_extra_track(clip_id: str, job_id: str, track_id: int, detector=None, model=None) -> dict:
    """The real work behind `add_extra_track`, split out so it is callable
    without the GPU decorator (tests monkeypatch its building blocks the way
    test_export_status.py does for `_export_clip_gltf`).

    TODO(show-more-people, bigger pipeline change): when the npz has already
    been reaped, this refuses rather than reconstructing. Closing that gap is
    deliberately NOT done here -- it needs a real decision, not a patch:
    either (a) keep the npz an extra few days specifically for this feature
    (cheap: ~50-200 MB/day across active lessons, see retention.py's storage
    math), which trades a privacy-driven cleanup for a product feature and so
    wants the owner's sign-off, or (b) re-run pass 1+2 for the WHOLE clip from
    the source video (still on R2/the uploads Volume until the lesson is
    removed) to rebuild a fresh npz with every main dancer AND this one
    extra -- full GPU cost again, for one more person.
    """
    import os
    import sys

    import numpy as np

    sys.path.insert(0, "/app")
    import retention

    def guard() -> None:
        retention.ensure_not_removed(results, clip_id)

    results.reload()  # this request's "queued" write (api.py) and any earlier add's npz
    npz_path = f"{RESULTS_DIR}/{clip_id}.npz"
    if not os.path.exists(npz_path):
        _write_extras_status(clip_id, track_id, "failed", {
            "code": "needs_reprocess",
            "message": "This lesson's working data has been cleaned up, so this person "
                       "can't be added without reconstructing the whole clip again.",
            "retryable": False,
        })
        return {"added": False, "reason": "no_npz"}

    data, per_frame, fps = _export_inputs(clip_id)
    confident_track_ids = data["confident_track_ids"].tolist()
    raw_detections = list(data["raw_detections"])

    if track_id in confident_track_ids:
        # Reconstruction already landed in the npz (an earlier attempt, or a
        # retry after the export stage alone failed) -- just make sure export
        # and republish run.
        _write_extras_status(clip_id, track_id, "processing")
        export_call = export_extra_track_glb.spawn(clip_id, job_id, track_id)
        return {"added": False, "export_call_id": export_call.object_id}

    boxes_by_frame = {}
    for i, det in enumerate(raw_detections):
        ids = list(det["track_ids"])
        if track_id in ids:
            boxes_by_frame[i] = np.asarray(det["boxes"][ids.index(track_id)], dtype=np.float64)
    if not boxes_by_frame:
        _write_extras_status(clip_id, track_id, "failed", {
            "code": "not_found", "message": "This person was not seen clearly enough to add.",
            "retryable": False,
        })
        return {"added": False, "reason": "no_boxes"}

    _write_extras_status(clip_id, track_id, "processing")

    # Deferred past every early exit above: these need the full cv_image
    # stack (cv2, the detector, SAM 3D Body), which a lesson that turns out
    # to be idempotent-done or un-reconstructable above never has to load.
    import shutil
    from pathlib import Path

    import cv2

    sys.path.insert(0, "/app/fast-sam-3d-body")
    from tools.hand_crops import annotate_clip
    from tools.process_clip import _strip_person, extract_frames, recon_groups, save_clip_result
    from tools.skeleton_constraints import constrain_clip
    from tools.smoothing import repair_clip_orientation, smooth_clip_result

    sample_times_s = data["sample_times_s"]
    upload_path = f"{UPLOADS_DIR}/{clip_id}.mp4"
    if not os.path.exists(upload_path):
        uploads.reload()
    video_path = upload_path if os.path.exists(upload_path) else f"{CLIPS_DIR}/{clip_id}.mp4"
    frames_dir = f"/tmp/{clip_id}_extra{track_id}_frames"
    shutil.rmtree(frames_dir, ignore_errors=True)
    per_frame = list(per_frame)
    try:
        extract_frames(video_path, frames_dir, fps=fps, max_seconds=float(sample_times_s[-1]) + 1.0 / fps)
        frame_files = sorted(Path(frames_dir).glob("frame_*.jpg"))
        # The same frames ffmpeg gave pass 1/2 at export time (same video, same
        # fps); still, never index past what was actually extracted this time.
        boxes_by_frame = {i: b for i, b in boxes_by_frame.items() if i < len(frame_files)}
        if not boxes_by_frame:
            raise ValueError("re-extracted frames do not cover this person's recorded frames")

        from sam_3d_body import SAM3DBodyEstimator
        detector.detector.reset()
        network, cfg = model.result()
        estimator = SAM3DBodyEstimator(sam_3d_body_model=network, model_cfg=cfg, human_detector=detector)
        groups = recon_groups([int(i in boxes_by_frame) for i in range(len(frame_files))])
        checked = -15
        for group in groups:
            if group[-1] - checked >= 15:
                guard()
                checked = group[-1]
            imgs = [cv2.imread(str(frame_files[i])) for i in group]
            boxes = [boxes_by_frame[i][None, :] for i in group]
            single = len(group) == 1
            predictions = estimator.process_one_image(
                imgs[0] if single else imgs, bboxes=boxes[0] if single else boxes,
                bbox_thr=0.1, hand_box_source="yolo_pose")
            for i, people in zip(group, [predictions] if single else predictions, strict=True):
                if people:
                    per_frame[i] = {**per_frame[i], track_id: _strip_person(people[0])}
    finally:
        shutil.rmtree(frames_dir, ignore_errors=True)

    guard()
    width, height = int(data["frame_width"]), int(data["frame_height"])
    constrain_clip(per_frame, [track_id])
    annotate_clip(per_frame, raw_detections, [track_id], width, height)
    recovered = {
        "per_frame": per_frame, "raw_detections": raw_detections,
        "sample_times_s": np.asarray(sample_times_s, dtype=np.float64),
        "confident_track_ids": [track_id], "frame_width": width, "frame_height": height,
    }
    repair_clip_orientation(recovered)
    smoothed = data["smoothed"].item() if "smoothed" in data.files else {}
    smoothed.update(smooth_clip_result(recovered))

    result = {
        "sample_times_s": sample_times_s,
        "per_frame": per_frame,
        "smoothed": smoothed,
        "raw_detections": raw_detections,
        "confident_track_ids": [*confident_track_ids, track_id],  # preserve existing indices
        "faces": data["faces"],
        "elapsed_s": float(data["elapsed_s"]),
        "peak_vram_bytes": int(data["peak_vram_bytes"]),
        "n_frames_ok": sum(bool(frame) for frame in per_frame),
        "n_frames_total": int(data["n_frames_total"]),
        "frame_width": width,
        "frame_height": height,
    }
    guard()
    data.close()
    # A failed write must leave the lesson's previous working file intact.
    temp = f"{RESULTS_DIR}/{clip_id}.recovering.npz"
    try:
        save_clip_result(result, temp)
        guard()
        os.replace(temp, npz_path)
    finally:
        Path(temp).unlink(missing_ok=True)
    results.commit()
    guard()

    export_call = export_extra_track_glb.spawn(clip_id, job_id, track_id)
    return {"added": False, "export_call_id": export_call.object_id}


@app.function(image=base_image, gpu=GPU_TIER, timeout=600)
def verify_gpu():
    """Stage 1: does CUDA actually work on the card we plan to rent?

    Deliberately cheap. Catches a broken image in 30 seconds instead of 20
    minutes into a Detectron2 build.
    """
    import subprocess
    import torch

    print(subprocess.run(["nvidia-smi"], capture_output=True, text=True).stdout)
    print(f"torch          {torch.__version__}")
    print(f"cuda available {torch.cuda.is_available()}")
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA not available -- image or GPU request is wrong")
    print(f"cuda version   {torch.version.cuda}")
    print(f"device         {torch.cuda.get_device_name(0)}")
    free, total = torch.cuda.mem_get_info()
    print(f"vram           {free / 1e9:.1f} GB free / {total / 1e9:.1f} GB total")
    # Prove it computes, not just that it enumerates.
    x = torch.randn(2048, 2048, device="cuda")
    print(f"matmul ok      {(x @ x).sum().item():.2f}")
    return {"cuda": torch.version.cuda, "device": torch.cuda.get_device_name(0)}


@app.function(
    image=base_image,
    volumes={WEIGHTS_DIR: weights},
    secrets=HF_SECRET,
    timeout=3600,
)
def download_weights(repo: str = SAM3D_REPO):
    """Stage 2: pull the gated weights into the Volume. No GPU needed.

    This is the real test of the HuggingFace gate. A 401/403 here means the
    request is pending or denied, or the token belongs to a different account --
    not a code bug.
    """
    import os

    from huggingface_hub import snapshot_download
    from huggingface_hub.utils import GatedRepoError, RepositoryNotFoundError

    if PREVIEW:
        raise RuntimeError("Preview model files are read-only")
    token = os.environ.get("HF_TOKEN")
    if not token:
        raise RuntimeError(
            "No HF_TOKEN in the 'huggingface' Modal secret. Create it with:\n"
            "  modal secret create huggingface HF_TOKEN=hf_..."
        )

    target = f"{WEIGHTS_DIR}/{repo.replace('/', '__')}"
    print(f"downloading {repo} -> {target}")
    try:
        path = snapshot_download(
            repo_id=repo,
            local_dir=target,
            token=token,
            max_workers=8,
        )
    except GatedRepoError:
        raise RuntimeError(
            f"{repo} is gated and this token's account has NOT been granted access. "
            f"Check https://huggingface.co/{repo} shows access granted, and that the "
            "token belongs to that same account."
        )
    except RepositoryNotFoundError:
        raise RuntimeError(
            f"{repo} not found -- wrong repo id, or the token lacks read scope."
        )

    weights.commit()

    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            total += os.path.getsize(os.path.join(root, f))
    print(f"done: {total / 1e9:.2f} GB in {path}")
    return {"repo": repo, "path": path, "gb": round(total / 1e9, 2)}


@app.function(image=base_image, volumes={WEIGHTS_DIR: weights}, timeout=600)
def inspect_weights():
    """Stage 3: what is actually in the Volume, and how big.

    Model repos often ship several checkpoint variants; the PRD's cost and VRAM
    assumptions depend on which one gets loaded, so look before assuming.
    """
    import os

    if not os.path.isdir(WEIGHTS_DIR):
        return {"error": "volume empty -- run download_weights first"}

    found = []
    for root, _, files in os.walk(WEIGHTS_DIR):
        for f in files:
            p = os.path.join(root, f)
            size = os.path.getsize(p)
            if size > 1_000_000:  # skip configs and tokenizer bits
                found.append((os.path.relpath(p, WEIGHTS_DIR), round(size / 1e6, 1)))
    found.sort(key=lambda x: -x[1])
    for name, mb in found[:40]:
        print(f"{mb:10.1f} MB  {name}")
    print(f"\n{len(found)} files over 1MB, {sum(m for _, m in found) / 1000:.2f} GB total")
    return {"files": found[:40], "count": len(found)}


@app.function(image=base_image, volumes={WEIGHTS_DIR: weights}, timeout=600)
def inspect_mhr():
    """Stage 3b: what does the bundled MHR TorchScript file actually contain?

    The PRD assumed MHR's LOD meshes (lod?.fbx, for glTF export) come only from
    a separate ~190 MB GitHub release (assets.zip). A mhr_model.pt is already
    bundled with the SAM 3D Body checkpoint -- this checks whether it is the
    parametric TorchScript model only (per facebookresearch/MHR's own asset
    list: mhr_model.pt is listed separately from lod?.fbx) or whether it
    happens to carry mesh/LOD data too, before deciding assets.zip is still
    required.
    """
    import torch

    path = f"{WEIGHTS_DIR}/facebook__sam-3d-body-dinov3/assets/mhr_model.pt"
    print(f"loading {path}")
    obj = torch.jit.load(path, map_location="cpu")

    print("\n--- top-level code ---")
    print(obj.code[:4000] if hasattr(obj, "code") else "(no .code)")

    print("\n--- attributes / submodules / buffers ---")
    for name, _ in obj.named_modules():
        if name:
            print(f"module   {name}")
    for name, val in obj.named_buffers():
        shape = tuple(val.shape)
        print(f"buffer   {name:40s} {shape}")
    for name, val in obj.named_parameters():
        shape = tuple(val.shape)
        print(f"param    {name:40s} {shape}")

    print("\n--- methods ---")
    print([m for m in dir(obj) if not m.startswith("_")])

    return {"loaded": True}


# glTF export image (G6). Separate from cv_image on purpose (docs/PRD.md E5):
# pymomentum's wheels are cp312/cp313 only and pin torch==2.8 -- verified
# against its real PyPI metadata, not assumed from the PRD. Exchanges plain
# arrays (npz) with cv_image's output, never a live Python object.
GLTF_TOOLS_DIR = os.path.join(os.path.dirname(__file__), "tools")

gltf_image = (
    modal.Image.debian_slim(python_version="3.12")
    # CPU builds of both: export does no CUDA work (the MHR basis loads with
    # map_location="cpu"; pymomentum's save and every pygltflib rewrite run on
    # the CPU). Measured 2026-09-24 against the pymomentum-gpu + CUDA-torch
    # image this replaces (docs/research/pipeline-latency.md, "Export: CPU vs
    # GPU"): byte-identical GLBs, MotionResult equal to 1 ulp (host-CPU float
    # noise that also differs between two GPU hosts), same wall time, and 1.3 GB
    # peak RSS instead of 4.9 GB. Same 0.1.114.post0 pin; the CPU index's torch
    # keeps GBs of CUDA libraries this image never uses out of its cold start.
    .pip_install("torch==2.8.0", index_url="https://download.pytorch.org/whl/cpu")
    .pip_install("pymomentum-cpu==0.1.114.post0")
    # pygltflib: post-export GLB surgery, now for TWO independent reasons that
    # both land on the same dependency.
    #   * W10's region_mask.py splits the single skinned mesh
    #     save_gltf_from_skel_states writes into named region_<id> sub-meshes
    #     (docs/OPEN-DECISIONS.md E3).
    #   * export-quality's `_rewrite_interpolation_linear` fixes up the sampler
    #     interpolation mode, because pymomentum has no interpolation knob
    #     (verified empirically against this exact pin).
    # Plain glTF JSON/buffer manipulation in both cases -- no pymomentum or
    # trimesh API needed for either.
    .pip_install("numpy", "trimesh", "pygltflib")
    # boto3, in its OWN layer on purpose: appending it here leaves every layer
    # above -- including the pymomentum pin that took seven environment bugs to
    # get green (docs/GATE-REPORT.md G3) -- cached and untouched. It is pure
    # Python over urllib3 and shares no transitive dependency with torch,
    # numpy or pymomentum, which is why adding it to a pinned image is
    # acceptable at all. infrastructure.md §5 names the escape hatch if a
    # pinned image ever does go red for a reason like this: a tiny CPU sidecar
    # function invoked with .spawn(). Not needed; recorded in DEPLOYMENT.md.
    .pip_install("boto3")
    # The contract validator's dependencies, so export validates the
    # MotionResult ONCE, before "succeeded", and api.py can trust the published
    # object on any replica instead of re-validating it (20-30 s on a cold web
    # container) on the learner's first open. Own layer, after boto3, for the
    # same reason boto3 has one; above the mounts because Modal allows no build
    # step after an add_local_*.
    .pip_install("jsonschema", "pydantic")
    # export_clip_gltf now writes the job's terminal status itself (run_clip no
    # longer waits on it), so its failures are reported from here. Own layer.
    .pip_install("sentry-sdk>=2.35,<3")
    .add_local_file(OBSERVABILITY_PY, "/app/observability.py")
    # Mounted at container start, same pattern as cv_image's VENDOR_DIR --
    # editing region_mask.py doesn't force a rebuild of the layers above.
    .add_local_dir(GLTF_TOOLS_DIR, remote_path="/app/motion-api-tools")
    .add_local_file(os.path.join(os.path.dirname(__file__), "milestones.py"), "/app/milestones.py")
    .add_local_file(os.path.join(VENDOR_DIR, "tools/choreography.py"), "/app/choreography.py")
    # R2 publication happens here, at the end of export, because this is the
    # first moment every delivered byte of a lesson exists (infrastructure.md
    # migration step 5). Mounted alongside the assembly for the same reason.
    .add_local_file(os.path.join(os.path.dirname(__file__), "storage.py"),
                    "/app/storage.py")
    # The tombstone check before every write, and the sweep when it fires.
    .add_local_file(os.path.join(os.path.dirname(__file__), "retention.py"),
                    "/app/retention.py")
    # The MotionResult assembly, so the exporter can materialise the contract
    # document once here instead of api.py rebuilding it from the npz on every
    # single request. motion_result.py reads mhr_joint_hierarchy.json from its
    # own directory, so they land in /app together. Mounted, not baked: editing
    # the assembly must not rebuild the pymomentum layer above it.
    #
    # grounding.py joins them (second integration pass): the merged assembly
    # does the real floor solve and the real intrinsics estimate, which the
    # w4-era copy this branch lifted did not. It is pure numpy -- no torch, no
    # web framework -- so it costs this image nothing.
    .add_local_file(os.path.join(os.path.dirname(__file__), "motion_result.py"),
                    "/app/motion_result.py")
    .add_local_file(os.path.join(os.path.dirname(__file__), "mhr_joint_hierarchy.json"),
                    "/app/mhr_joint_hierarchy.json")
    .add_local_file(os.path.join(os.path.dirname(__file__), "grounding.py"),
                    "/app/grounding.py")
    # world-placement (third integration pass, OPEN-DECISIONS E6): motion_result
    # now imports world_placement_probe for the real per-frame camera-space
    # placement, and world_placement_probe in turn imports skeleton_constraints
    # (for the rigid-body step) and grounding (already mounted above) -- both
    # resolve via the same flat /app on sys.path this image already relies on
    # for motion_result's plain `from grounding import ...` to work, so no
    # import-path changes are needed in either module, only these two mounts.
    .add_local_file(os.path.join(os.path.dirname(__file__), "world_placement_probe.py"),
                    "/app/world_placement_probe.py")
    .add_local_file(os.path.join(os.path.dirname(__file__),
                                  "vendor/fast-sam-3d-body/tools/skeleton_constraints.py"),
                    "/app/skeleton_constraints.py")
    # motion_result derives the per-side hand/foot crops from the npz's
    # detector keypoints (hand_crops.side_crop_rects). Pure numpy.
    .add_local_file(os.path.join(os.path.dirname(__file__),
                                  "vendor/fast-sam-3d-body/tools/hand_crops.py"),
                    "/app/hand_crops.py")
    # The contract validator (its pip layer is above, with boto3's reasoning).
    # Same repo-shaped paths as api_image, so validate.py finds ../../schema.
    .add_local_dir(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                                "packages", "motion-contract", "python"),
                   remote_path="/app/packages/motion-contract/python",
                   ignore=["**/__pycache__/**", "*.pyc", ".venv/**"])
    .add_local_dir(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                                "packages", "motion-contract", "schema"),
                   remote_path="/app/packages/motion-contract/schema")
)

BEAT_DETECT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "packages", "beat-detect", "python", "beat_detect",
)

# W11's beat proposal. Its own image, CPU-only, and NOT a layer on cv_image --
# that is a deliberate call with a measured cost behind it, not caution.
#
# librosa pulls numba, and numba pins numpy hard. cv_image's numpy is already
# load-bearing in three directions at once: detectron2 compiles a CUDA
# extension against it, bytetrack's lapx replacement exists because the stock
# build broke on this image's numpy AVX-512 intrinsics, and onnxruntime-gpu is
# pinned to 1.20.2 for the CUDA-12.4 era. Adding a pip that can move numpy puts
# all three at risk for a 5-second audio job. Worse, it lands ABOVE the
# detectron2 compile in the layer stack, so every rebuild pays for it:
# docs/INTEGRATION.md §5 measured that at ~13 minutes.
#
# gltf_image was the other candidate and is a non-starter for a simpler reason:
# it has neither ffmpeg nor the source video mounted.
#
# So: debian_slim + librosa + a pinned static ffmpeg, no GPU. A 20 s clip is seconds of CPU,
# which at Modal's CPU rate rounds to nothing against the $0.076 the L40S pass
# costs. It rebuilds on its own and can break nothing else.
#
# Beats come from Beat This! (docs/research/downbeat-models.md): CPU-only
# torch from PyTorch's CPU index (~200 MB wheel; PyPI's Linux wheel drags in
# GBs of CUDA this image never uses). Both the default final0/small0 pair
# and the optional final2/small2 downbeat heads are baked in at build time so
# no job ever fetches them from JKU's server. Import + load is ~1 s once per
# container, then a few seconds of CPU per 30 s clip (docs/research/downbeat-bench.md).
beat_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("torch==2.14.0", "torchaudio==2.11.0", index_url="https://download.pytorch.org/whl/cpu")
    # No apt ffmpeg: bookworm's 5.1 double-trims HE-AAC priming (count 1 115 ms
    # early on solo-02). propose_grid runs imageio-ffmpeg's pinned 7.x build.
    .pip_install("librosa>=0.10", "numpy>=1.26", "soundfile>=0.12", "imageio-ffmpeg==0.6.0",
                 "beat-this==1.1.0", "boto3")
    .run_commands("python -c \"from beat_this.inference import load_model; "
                  "load_model('final0'); load_model('small0'); load_model('final2'); load_model('small2')\"")
    .env({"STEPWISE_BEAT_DETECTOR": os.getenv("STEPWISE_BEAT_DETECTOR") or "beat-this"})
    .add_local_dir(BEAT_DETECT_DIR, remote_path="/app/beat_detect")
    .add_local_file(os.path.join(os.path.dirname(__file__), "retention.py"), "/app/retention.py")
    .add_local_file(os.path.join(os.path.dirname(__file__), "storage.py"), "/app/storage.py")
    .add_local_file(os.path.join(os.path.dirname(__file__), "lesson_audio.py"), "/app/lesson_audio.py")
)


@app.function(image=beat_image, volumes={CLIPS_DIR: eval_clips, UPLOADS_DIR: uploads, RESULTS_DIR: results},
              secrets=optional_secret("stepwise-r2"), timeout=600)
def propose_counts(clip_id: str) -> dict | None:
    """Propose a count grid from the clip's audio. A PROPOSAL, never a decision.

    Returns `beat_detect.ProposedGrid` as a dict, or None when there is nothing
    to propose from. Returning None is a normal outcome -- a clip with no audio
    track, a silent clip, or a tracker that found fewer than two beats -- and
    the caller must treat it as such: the lesson still works, the learner sets
    counts by hand, which they can always do anyway.

    `count_total` is deliberately NOT computed here even though the duration is
    to hand: the contract's grid is sized against `sample_times_s`, which only
    exists after reconstruction. motion_result._proposed_counts does it.

    The one writer of `{clip_id}.beats.json`. api.py spawns this at dispatch,
    beside run_clip rather than inside it, so the counts land ~20 s after
    upload -- while the GPU is still cold-starting -- and the processing screen
    can teach the 8-counts during the wait (GET /jobs merges them in as
    `milestones.counts`). run_clip only collects the call before export, so the
    file is committed before anything reads it and nothing computes it twice.
    """
    import sys

    sys.path.insert(0, "/app")
    import retention
    from beat_detect import propose_grid

    try:
        return _propose_counts(clip_id, propose_grid)
    except retention.Removed:
        # The lesson was taken down: no proposal, and nothing left behind.
        retention.stop_and_sweep(uploads, results, clip_id, None,
                                 {RESULTS_DIR: results, UPLOADS_DIR: uploads})
        return None


def publish_lesson_audio(clip_id: str, video_path: str) -> str | None:
    """The clip's song to R2 as plain AAC-LC (lesson_audio.py). Returns the key,
    or None when there is nothing to publish or nowhere to publish it. Never
    fails the caller: without it the page plays the video's own sound. A
    removal still stops it (retention.Removed), before anything is written."""
    import sys
    sys.path.insert(0, "/app")
    import lesson_audio
    import retention
    import storage

    if not storage.enabled():
        return None
    path = lesson_audio.extract(video_path)
    if path is None:
        return None
    try:
        retention.ensure_not_removed(results, clip_id)
        key = storage.put_file(storage.audio_key(clip_id), path, "audio/mp4")
        print(f"[audio] {clip_id}: published {key} ({os.path.getsize(path) / 1e6:.2f} MB)")
        return key
    except retention.Removed:
        raise
    except Exception as e:  # noqa: BLE001 -- an R2 blip costs this lesson its small audio file, nothing else
        print(f"[audio] {clip_id}: not published ({type(e).__name__}: {e})")
        return None
    finally:
        os.unlink(path)


@app.function(image=beat_image, volumes={UPLOADS_DIR: uploads, RESULTS_DIR: results},
              secrets=optional_secret("stepwise-r2"), timeout=3600)
def backfill_lesson_audio(clip_id: str = "", dry_run: bool = True) -> list[str]:
    """Publish the audio file for lessons made before lesson_audio.py. Adds one
    R2 object per lesson and changes nothing else.

        modal run modal_app.py::backfill_lesson_audio                 # lists what it would do
        modal run modal_app.py::backfill_lesson_audio --no-dry-run    # every lesson without one
        modal run modal_app.py::backfill_lesson_audio --clip-id X --no-dry-run
    """
    import sys
    sys.path.insert(0, "/app")
    import retention
    import storage

    clips = [clip_id] if clip_id else [e["clip_id"] for e in retention.read_index(results)]
    done = []
    for c in dict.fromkeys(clips):
        path = f"{UPLOADS_DIR}/{c}.mp4"
        if retention.is_removed(results, c) or not os.path.exists(path) or storage.exists(storage.audio_key(c)):
            continue
        if dry_run:
            print(f"[audio] would publish {storage.audio_key(c)}")
            done.append(c)
        elif publish_lesson_audio(c, path):
            done.append(c)
    print(f"[audio] {'would publish' if dry_run else 'published'} {len(done)} of {len(clips)} lessons")
    return done


def _propose_counts(clip_id: str, propose_grid) -> dict | None:
    import json
    import os
    from dataclasses import asdict

    import retention

    retention.ensure_not_removed(results, clip_id, reload=True)
    upload_path = f"{UPLOADS_DIR}/{clip_id}.mp4"
    if not os.path.exists(upload_path):
        uploads.reload()  # same eventual-consistency guard run_clip uses
    video_path = upload_path if os.path.exists(upload_path) else f"{CLIPS_DIR}/{clip_id}.mp4"
    if not os.path.exists(video_path):
        print(f"[beats] {clip_id}: no video to read")
        return None

    # Here because this is the stage that already has the clip, the right
    # ffmpeg, and time: it runs beside the GPU job, never in front of it.
    publish_lesson_audio(clip_id, video_path)

    try:
        grid = asdict(propose_grid(video_path))
    except Exception as e:  # noqa: BLE001 -- a missing audio track raises from ffmpeg
        # Never fail the job over a proposal. A lesson with hand-set counts is
        # the product; a lesson that did not get made is not.
        print(f"[beats] {clip_id}: no proposal ({type(e).__name__}: {e})")
        return None
    if grid.get("confidence", 0) <= 0:
        print(f"[beats] {clip_id}: too few reliable beats, offering manual timing")
        return None
    if not grid["seconds_per_count"] > 0:
        print(f"[beats] {clip_id}: no proposal (degenerate spacing)")
        return None
    print(f"[beats] {clip_id}: {grid['bpm']:.1f} BPM, {grid['seconds_per_count']:.4f} s/count, "
          f"count 1 at {grid['count_one_s']:.3f}s, confidence {grid['confidence']:.2f}"
          + (f", warnings: {grid['warnings']}" if grid["warnings"] else ""))
    # Absent file == no proposal, which every reader treats as normal. Listed
    # in retention.clip_artifact_paths so a removal takes it with the rest.
    retention.ensure_not_removed(results, clip_id)
    with open(f"{RESULTS_DIR}/{clip_id}.beats.json", "w") as f:
        json.dump(grid, f)
    results.commit()
    retention.ensure_not_removed(results, clip_id)  # removed during the commit: swept by the caller
    return grid


# CPU-only image for the retention sweeper: it moves no arrays, it only lists
# and deletes Volume paths, so it has no business loading torch. boto3 joins it
# because a lesson's bytes now live in two places, and a sweeper that forgets
# one of them is a privacy leak rather than a storage leak
# (docs/legal/rights-and-privacy.md §1).
sweeper_image = (
    modal.Image.debian_slim(python_version="3.12")
    # psycopg + analytics.py (and the two modules it imports): the 13-month
    # roll-up of analytics events runs in the same daily sweep.
    .pip_install("boto3", "sentry-sdk>=2.35,<3", "psycopg[binary]>=3.2")
    .add_local_file(os.path.join(os.path.dirname(__file__), "retention.py"),
                    "/app/retention.py")
    .add_local_file(os.path.join(os.path.dirname(__file__), "analytics.py"), "/app/analytics.py")
    .add_local_file(os.path.join(os.path.dirname(__file__), "jobstore.py"), "/app/jobstore.py")
    .add_local_file(os.path.join(os.path.dirname(__file__), "ratelimit.py"), "/app/ratelimit.py")
    .add_local_file(os.path.join(os.path.dirname(__file__), "storage.py"),
                    "/app/storage.py")
    .add_local_file(OBSERVABILITY_PY, "/app/observability.py")
)

# R2 credentials. Absent -> every caller keeps its Volume path and says so
# (storage.enabled()), rather than the app failing to load.
R2_SECRET = optional_secret("stepwise-r2")

# The database. Does not exist yet (Neon is being provisioned in parallel);
# until it does, `STEPWISE_JOB_BACKEND` stays unset and jobstore.py serves job
# state from the results Volume exactly as before. Creating the Secret and
# setting the variable is the whole cutover -- see docs/DEPLOYMENT.md.
DB_SECRET = optional_secret("stepwise-db")

# STEPWISE_ORIGIN_KEY: with it, the API answers only the Cloudflare Worker and
# trusts the learner IP that Worker forwards (ratelimit.origin_key_ok). Absent
# -> the API is open to anyone, as before, and per-IP limits use the socket.
ORIGIN_SECRET = optional_secret("stepwise-origin")

# STEPWISE_INVITE_CODES (comma-separated): who may use POST /clips/link during
# the beta (ingest.invite_code_ok). Absent -> the link door is shut and only
# file upload works, which is the closed-by-default the gate was built for.
INVITE_SECRET = optional_secret("stepwise-invite")

# POSTHOG_KEY (+ optional POSTHOG_HOST, default US cloud): forward accepted events to
# PostHog for dashboards (analytics.forward). Absent -> nothing leaves Neon.
POSTHOG_SECRET = optional_secret("stepwise-posthog")

# STEPWISE_OWNER_KEY: the owner's count-1 tool (api.py /owner/*, owner.py).
# Absent -> those endpoints are 404, closed by default.
OWNER_SECRET = optional_secret("stepwise-owner")


# glTF sampler interpolation, fixed up after pymomentum writes the file.
#
# pymomentum 0.1.114.post0 emits `STEP` on every animation sampler and offers
# no way to ask for anything else. That is not a guess: every export path it
# exposes was tried against the real MHR skeleton and all three produce STEP --
# `Character.save_gltf_from_skel_states` plain, the same call with a
# `FileSaveOptions`, and the lower-level `GltfBuilder.add_skeleton_states`.
# `FileSaveOptions` has nine fields (blend_shapes, collisions,
# coord_system_info, extensions, fbx_namespace, gltf_file_format, locators,
# mesh, permissive) and none concerns interpolation, and every plausible
# keyword (`interpolation=`, `interp=`, `linear=`, ...) is rejected by the
# pybind11 signature. So a post-export rewrite is the only available fix, and
# it follows the precedent already set for GLB post-processing with pygltflib.
#
# STEP means no interpolation at all: the pose snaps to each keyframe and holds
# it until the next one. Measured on the real solo-01 export, sampling 4x denser
# than the 15 fps keyframes: 75.8% of rendered samples are a dead freeze and the
# body then teleports up to 629 mm in a single sample. That is the "tracking the
# movements properly, but not crisp like human movement" complaint, exactly.
#
# LINEAR, not CUBICSPLINE. Measured by holding out every other real keyframe from
# the solo-01 export and reconstructing it (world joint error, mm):
#
#     STEP          median 74.58   p90 233.51   max 629.10
#     LINEAR        median 47.48   p90 131.62   max 382.88
#     CUBICSPLINE   median 42.01   p90 122.53   max 368.23
#
# CUBICSPLINE buys 11% on the median over LINEAR and costs 3x the animation
# bytes (it stores an in- and out-tangent per keyframe), makes bone length
# slightly WORSE between keyframes (18.84 mm worst vs LINEAR's 18.05 mm), and
# -- the deciding argument -- those tangents are fabricated. Nothing in the
# reconstruction measures velocity; a Catmull-Rom tangent is invented and then
# rendered indistinguishably from measured data, which is precisely what
# DESIGN.md §7h forbids. LINEAR adds no numbers at all: on rotations the glTF
# spec defines it as slerp, and every value in the file is still one the
# pipeline actually produced.
#
# This is pure metadata. The binary chunk is byte-identical across the rewrite
# (verified: same length, same bytes, max keyframe-value difference exactly
# 0.0), so bone lengths at every keyframe are untouched and the bone-constraint
# work's CV survives exactly.
#
# Known, measured cost of LINEAR, disclosed rather than hidden: pymomentum
# carries part of some joints' bone DIRECTION in the translation channel rather
# than the parent's rotation (l_index1's local offset swings 79 degrees between
# adjacent keyframes while its length stays constant to 6 decimal places).
# Lerping a direction takes the chord, so those bones shorten transiently
# BETWEEN keyframes -- median 0.00006 mm, p90 0.44 mm, but up to 18 mm (23% of
# its length) on a finger. It is exact again at every keyframe. glTF has no
# "slerp the translation" mode, so the only real fix is re-deriving the local
# decomposition so bone direction lives in the rotation channel; that is a
# change to the export itself, not to this attribute, and it is recorded in
# docs/OPEN-DECISIONS.md rather than guessed at here.
GLTF_INTERPOLATION = "LINEAR"


def _rewrite_interpolation_linear(glb_path: str) -> dict:
    """Rewrite every animation sampler's interpolation mode in place.

    Verifies its own work before returning: a silently-failed rewrite would
    ship a snapping animation that looks like a viewer bug, and a corrupted
    binary chunk would ship an invisible model. Both are checked, not assumed.
    """
    import numpy as np
    import pygltflib

    gltf = pygltflib.GLTF2().load(glb_path)
    before = gltf.binary_blob()

    n_rewritten = 0
    n_samplers = 0
    for anim in gltf.animations:
        for sampler in anim.samplers:
            n_samplers += 1
            if sampler.interpolation != GLTF_INTERPOLATION:
                sampler.interpolation = GLTF_INTERPOLATION
                n_rewritten += 1
    gltf.save(glb_path)

    after = pygltflib.GLTF2().load(glb_path)
    blob = after.binary_blob()
    if blob != before:
        raise ValueError(
            f"{glb_path}: the interpolation rewrite changed the binary chunk "
            f"({len(before)} -> {len(blob)} bytes). It must be metadata-only -- "
            "refusing to ship an animation whose keyframe data was altered."
        )
    modes = {s.interpolation for a in after.animations for s in a.samplers}
    if modes != {GLTF_INTERPOLATION}:
        raise ValueError(
            f"{glb_path}: interpolation is {modes} after the rewrite, expected "
            f"{{'{GLTF_INTERPOLATION}'}}."
        )
    if not np.all(np.isfinite(np.frombuffer(blob, dtype=np.float32))):
        raise ValueError(
            f"{glb_path}: non-finite values in the binary chunk after rewrite. "
            "Refusing to write a GLB that would render as nothing."
        )
    return {"n_samplers": n_samplers, "n_rewritten": n_rewritten, "interpolation": GLTF_INTERPOLATION}


@app.function(image=gltf_image, gpu=GPU_TIER, volumes={WEIGHTS_DIR: weights}, timeout=600)
def inspect_pymomentum():
    """Stage 6a: what does pymomentum-gpu's Character / glTF export API
    actually look like, empirically. A quick web check suggested the PRD's
    function name (save_gltf_from_skel_states) was renamed upstream to
    save_gltf_with_skel_states in Sep 2025 (facebookresearch/momentum#569) --
    that PR exists, but this pinned release (0.1.114.post0) still ships the
    original name, so the PRD was actually right and the web search that
    flagged a rename was checking a newer unreleased state. Recorded here
    because "measure, don't trust" cuts both ways: don't trust a claimed fix
    either, without checking what's actually installed.
    Also: does loading one of the LOD fbx files from the separate assets.zip
    actually work, and what does the resulting Character expose (joint count/
    names) -- needed to check it lines up with the bundled mhr_model.pt's
    127-joint skeleton before trusting our estimator's skel_state output is
    compatible with it.
    """
    import pymomentum.geometry as pym_geo

    print("pymomentum.geometry members:")
    print([m for m in dir(pym_geo) if not m.startswith("_")])

    print("\nCharacter members:")
    print([m for m in dir(pym_geo.Character) if not m.startswith("_")])

    # Both save_gltf_from_skel_states and load_fbx showed up in
    # dir(pym_geo.Character), not dir(pym_geo) -- they are attached to the
    # Character class (pybind11 def_static bindings: callable without an
    # instance, e.g. Character.load_fbx(path), but still class-scoped, not
    # module-level functions). The Sep 2025 rename to
    # save_gltf_with_skel_states (facebookresearch/momentum#569) evidently
    # has not shipped in pymomentum-gpu==0.1.114.post0 -- the PRD's original
    # name is the one actually installed.
    save_fn = getattr(pym_geo.Character, "save_gltf_with_skel_states", None) or getattr(
        pym_geo.Character, "save_gltf_from_skel_states", None
    )
    print(f"\nsave_gltf function found on Character: {save_fn}")
    if save_fn is not None:
        print(f"docstring: {save_fn.__doc__}")

    lod_path = f"{WEIGHTS_DIR}/mhr-assets/lod3.fbx"
    print(f"loading {mhr_path}")
    mhr = torch.jit.load(mhr_path, map_location="cpu")
    mhr.eval()

    # Shapes from the buffer inspection in inspect_mhr: blend_shape.shape_vectors
    # is (45, 18439, 3) -> 45 shape params; face_expressions_model.shape_vectors
    # is (72, ...) -> 72 expression params; parameter_transform.parameter_transform
    # is (889, 249) -> 249-dim model_parameters (pose+scale).
    # model_params is internally concatenated with a 45-dim zeros vector
    # (matching shape_params) before hitting a 249-dim parameter_transform --
    # confirmed empirically: passing 249 here raised "einsum(): subscript n
    # has size 294 ... does not broadcast with previously seen size 249"
    # (249 + 45 = 294). So model_params itself is 204-dim, not 249.
    shape_params = torch.zeros(1, 45)
    model_params = torch.zeros(1, 204)
    expr_params = torch.zeros(1, 72)
    with torch.no_grad():
        verts, skel_state = mhr(shape_params, model_params, expr_params, False)
    print(f"verts: {tuple(verts.shape)}, skel_state: {tuple(skel_state.shape)}")

    lod_path = f"{WEIGHTS_DIR}/mhr-assets/lod3.fbx"
    character = pym_geo.Character.load_fbx(lod_path)
    print(f"character joints: {character.skeleton.size}")

    # save_gltf_from_skel_states signature (confirmed empirically via
    # inspect_pymomentum): (path, character, fps, skel_states: (F,J,8) f32,
    # markers=None, options=None). One repeated frame -> a valid, if static,
    # animation clip, sufficient to prove the mechanism.
    n_frames = 2
    # skel_state is (1, 127, 8) -- batch dim first, from a single forward()
    # call. save_gltf_from_skel_states wants (F, J, 8), so drop the batch dim
    # before repeating across frames, not after (repeating with it still
    # there gives (F, 1, 127, 8), a shape save_gltf_from_skel_states does not
    # expect).
    single_frame = skel_state[0].numpy().astype(np.float32)  # (127, 8)
    skel_states_np = np.repeat(single_frame[None, :, :], n_frames, axis=0)  # (F, 127, 8)
    print(f"skel_states for export: {skel_states_np.shape}, dtype={skel_states_np.dtype}")

    out_path = f"{RESULTS_DIR}/neutral_pose_smoke_test.glb"
    pym_geo.Character.save_gltf_from_skel_states(
        out_path, character, 15.0, skel_states_np
    )
    results.commit()

    import os

    size_bytes = os.path.getsize(out_path)
    print(f"SAVED {out_path}, {size_bytes} bytes")
    return {"out_path": out_path, "size_bytes": size_bytes}


@app.function(image=gltf_image, volumes={WEIGHTS_DIR: weights, RESULTS_DIR: results}, timeout=300)
def dump_joint_hierarchy():
    """W4: one-off introspection, not a per-request call. `joint_hierarchy` is
    "fixed for the life of schema v1.0.0" per motion-result.schema.json, so it
    is generated here once and saved as a static file
    (services/motion-api/mhr_joint_hierarchy.json) that api.py loads from disk
    -- the lightweight FastAPI service should not need pymomentum/CUDA installed
    just to answer a status/result poll. No GPU requested: skeleton
    introspection is CPU-only (Character/Skeleton are plain data, not a model
    forward pass).
    """
    import numpy as np
    import pymomentum.geometry as pym_geo

    lod_path = f"{WEIGHTS_DIR}/mhr-assets/lod3.fbx"
    character = pym_geo.Character.load_fbx(lod_path)
    skeleton = character.skeleton
    names = list(skeleton.joint_names)
    parents = list(skeleton.joint_parents)  # -1 for root, per pymomentum convention
    # Rest pose: skeleton exposes offsets (translation) and pre-rotation per
    # joint in its own attribute names -- introspect rather than guess.
    print("skeleton attrs:", [a for a in dir(skeleton) if not a.startswith("_")])
    rest_translations = np.asarray(skeleton.offsets) if hasattr(skeleton, "offsets") else None
    rest_rotations = None
    for attr in ("pre_rotations", "rest_rotations", "joint_rotations"):
        if hasattr(skeleton, attr):
            rest_rotations = np.asarray(getattr(skeleton, attr))
            print(f"rest rotation source: {attr}, shape {rest_rotations.shape}")
            break
    print(f"joints: {len(names)}, parents sample: {parents[:10]}")
    if rest_translations is not None:
        print(f"rest_translations shape: {rest_translations.shape}")
    out = {
        "names": names,
        "parents": parents,
        "rest_translations": rest_translations.tolist() if rest_translations is not None else None,
        "rest_rotations": rest_rotations.tolist() if rest_rotations is not None else None,
    }
    import json
    with open(f"{RESULTS_DIR}/mhr_skeleton_raw.json", "w") as f:
        json.dump(out, f)
    results.commit()
    return out


@app.function(image=gltf_image, gpu=GPU_TIER, volumes={WEIGHTS_DIR: weights}, timeout=600)
def inspect_mhr_region_mapping():
    """W10 diagnostic (not required by export_clip_gltf, which resolves this
    itself): prints the real `lod3.fbx` skeleton's joint names and whether
    region_mask.resolve_canonical_joints can match all 18 REGIONS bones
    against them -- the single biggest unverified assumption this pass makes
    (see the W10 report). Run this BEFORE trusting export_clip_gltf's output
    on a real clip; if it raises RegionMappingError, read the message (it
    names exactly which canonical joints didn't match) and extend
    tools/region_mask.py's _CATEGORY_MATCHERS rather than guessing.

    `character.skeleton`'s parent-index attribute name was never confirmed in
    this pass either (only `.joint_names`/`.size` were, per inspect_pymomentum
    above) -- this tries the plausible attribute names and reports which one
    worked, rather than assuming.
    """
    import sys

    import pymomentum.geometry as pym_geo

    sys.path.insert(0, "/app/motion-api-tools")
    from region_mask import resolve_canonical_joints

    lod_path = f"{WEIGHTS_DIR}/mhr-assets/lod3.fbx"
    character = pym_geo.Character.load_fbx(lod_path)
    skeleton = character.skeleton
    joint_names = list(skeleton.joint_names)

    parent_indices = None
    for attr in ("joint_parents", "parents", "parent", "parent_indices"):
        if hasattr(skeleton, attr):
            candidate = list(getattr(skeleton, attr))
            if len(candidate) == len(joint_names):
                parent_indices = candidate
                print(f"parent indices via skeleton.{attr}")
                break
    if parent_indices is None:
        raise RuntimeError(
            f"couldn't find a parent-index attribute on Skeleton (tried joint_parents/parents/"
            f"parent/parent_indices); dir(skeleton)={[a for a in dir(skeleton) if not a.startswith('_')]}"
        )

    print(f"{len(joint_names)} joints: {joint_names}")
    mapping = resolve_canonical_joints(joint_names, parent_indices)
    print("resolved canonical -> real joint name:")
    for canonical, idx in sorted(mapping.items()):
        print(f"  {canonical:16s} -> [{idx}] {joint_names[idx]}")
    return {"joint_names": joint_names, "resolved": {k: joint_names[v] for k, v in mapping.items()}}


# api.py's export watchdog (EXPORT_STALE_S) waits past this before it asks
# Modal whether a silent export is dead.
EXPORT_TIMEOUT_S = 600


# No GPU (see gltf_image). cpu=2: the work is single-threaded -- 2, 4 and 8
# cores measured the same -- and the second core is headroom for the Volume
# and R2 I/O. memory: 1.25-1.33 GB peak RSS measured on a 1-dancer 45 s clip
# and a 4-dancer clip. The MotionResult build is what grows with clip length
# (1.0 GB peak measured for 3 dancers x 180 s, docs/research/long-clips.md),
# so 4 GiB holds 6 dancers x 180 s; the other dancers' GLBs are built on
# export_track_glb containers, not here.
@app.function(image=gltf_image, cpu=2.0, memory=4096,
              volumes={WEIGHTS_DIR: weights, RESULTS_DIR: results, UPLOADS_DIR: uploads},
              secrets=R2_SECRET + OBS_SECRETS, timeout=EXPORT_TIMEOUT_S)
def export_clip_gltf(clip_id: str, job_id: str | None = None, retry_count: int | None = None):
    """The export stage, and -- when run_clip hands a job over (`retry_count`
    given) -- the owner of that job's final status write.

    run_clip spawns this and returns, so its L40S is free while export runs
    (docs/research/pipeline-latency.md #1). The order that makes "succeeded"
    safe to act on stays strict and lives here now: GLBs + MotionResult written
    and committed, then published to R2 (both inside _export_clip_gltf), THEN
    the status document says "succeeded". Any failure is `export_error`,
    retryable, exactly as when run_clip wrote it.

    Without `retry_count` (a standalone re-export) job status is not touched.
    """
    return _export_and_report(clip_id, job_id, retry_count)


def _export_and_report(clip_id: str, job_id: str | None, retry_count: int | None):
    """export_clip_gltf's body, a plain function so test_export_status.py can
    run it without a container.

    A removal stops it cleanly at any of its checks (retention.Removed): no
    `failed` status, and whatever it had already written is swept."""
    import sys
    sys.path.insert(0, "/app")
    import retention
    try:
        # Before starting work (the body reloads the mount itself).
        retention.ensure_not_removed(results, clip_id)
        if retry_count is None:
            out = _export_clip_gltf(clip_id, job_id)
        else:
            import time

            import observability
            export_started = time.time()
            try:
                out = _export_clip_gltf(clip_id, job_id)
            except retention.Removed:
                raise
            except Exception as e:  # noqa: BLE001 -- a real crash in the export stage, not a pipeline_error
                _write_job_status(job_id, "failed", "", None, retry_count, clip_id=clip_id,
                                  error={"code": "export_error", "message": "3D export stopped. Try again.", "retryable": True})
                observability.capture(e, "export_clip_gltf", stage="export", clip_id=clip_id,
                                      job_id=job_id, retry_count=retry_count)
                raise
            _mark_stages(clip_id, export_started=export_started, finished=time.time())
            _write_job_status(job_id, "succeeded", "", 1.0, retry_count, clip_id=clip_id)
        # The last write is done. A removal that landed after the last check
        # (between it and the commit) is caught here, and swept below.
        retention.ensure_not_removed(results, clip_id)
    except retention.Removed:
        return retention.stop_and_sweep(uploads, results, clip_id, job_id or f"job_{clip_id}",
                                        {RESULTS_DIR: results})
    try:
        _prune_old_versions(clip_id, out)
    except Exception as e:  # noqa: BLE001 -- the job already succeeded; an old version only costs storage
        print(f"[versions] could not prune superseded versions of {clip_id}: {e}")
    return out


# How long a superseded GLB / MotionResult version outlives the re-export that
# replaced it. Longer than api.py's _R2_VALIDATED_S (60 s), so no web replica
# is still redirecting to the old MotionResult when it goes, and long enough
# for a lesson opened just before the re-export to finish loading its GLBs.
OLD_VERSION_GRACE_S = 90


def _prune_old_versions(clip_id: str, out: dict) -> None:
    """After a re-export: delete the versions it superseded -- on the Volume
    and in R2 -- now that the new ones are published, the MotionResult points
    at them and the status says succeeded. Nothing to do (and no wait) on a
    first export. Best-effort: a leftover old version costs storage only, and
    removal deletes every version by prefix anyway."""
    import sys
    import time
    sys.path.insert(0, "/app")
    import retention
    import storage

    keep = set(out.get("glb_names") or [])
    published = out.get("r2_published") or []
    # Only once the document that names the NEW versions is the one served --
    # otherwise the old document is still live and still needs its old GLBs.
    if not out.get("motion_result_materialised") or (
            storage.enabled() and storage.motion_result_key(clip_id) not in published):
        return
    old_volume = [e.path.lstrip("/") for e in results.listdir("/")
                  if e.path.lstrip("/").startswith(f"{clip_id}_track")
                  and e.path.endswith(".glb") and e.path.lstrip("/") not in keep]
    r2_keep = {storage.glb_key(n) for n in keep} | set(published) | {storage.motion_result_key(clip_id)}
    try:
        old_r2 = [k for p in storage.clip_prefixes(clip_id)[1:] for k in storage.list_keys(p)
                  if k not in r2_keep] if storage.enabled() else []
    except Exception as e:  # noqa: BLE001
        print(f"[versions] could not list R2 for {clip_id}: {e}")
        old_r2 = []
    if not keep or not (old_volume or old_r2):
        return
    time.sleep(OLD_VERSION_GRACE_S)
    for name in old_volume:
        retention.remove_if_present(results, f"/{name}")
    try:
        gone = storage.prune_versions(clip_id, r2_keep) if storage.enabled() else []
    except Exception as e:  # noqa: BLE001
        print(f"[versions] could not prune R2 for {clip_id}: {e}")
        gone = []
    print(f"[versions] {clip_id}: removed {len(old_volume)} superseded Volume GLBs, "
          f"{len(gone)} superseded R2 objects")


# clip_id -> monotonic time its tombstone was last confirmed absent (this container).
_CLEARED: dict[str, float] = {}
_PROGRESS_CHECK_S = 5.0


def _mark_stages(clip_id: str, **marks: float) -> None:
    """Add stage times (epoch seconds) to the clip's performance.json, beside
    the ones run_clip wrote. `finished` is the worker's own finish time: the API
    used to time a job to the moment somebody next polled it, which for a closed
    tab was hours. Best-effort, and only into a file that is already there: a
    timing is never worth a failed export. Committed by the status write that
    follows."""
    import json
    path = f"{RESULTS_DIR}/{clip_id}.performance.json"
    try:
        if not os.path.exists(path):
            return
        perf = json.load(open(path))
        perf["stage_at"] = {**perf.get("stage_at", {}), **{k: round(v, 2) for k, v in marks.items()}}
        with open(path, "w") as f:
            json.dump(perf, f)
    except Exception as e:  # noqa: BLE001
        print(f"[timings] {clip_id}: not recorded ({type(e).__name__}: {e})")


def _write_job_status(job_id: str, state: str, stage_message: str, progress, retry_count: int,
                      error=None, milestones: dict | None = None, clip_id: str | None = None) -> None:
    """One job-status.schema.json document to the results Volume, committed.

    Shared by run_clip (every stage up to export) and export_clip_gltf (the
    terminal write), so the two containers cannot drift on the document shape.
    Refuses (retention.Removed) once the lesson's tombstone exists: a status
    written after a removal is how job_6037 came back as `failed`, retryable.
    """
    import json
    import sys
    import time
    sys.path.insert(0, "/app")
    import retention
    clip_id = clip_id or job_id.removeprefix("job_")
    # A check is one Volume read (~130 ms measured in-container), and progress
    # is written every few frames -- ~12 s of L40S per 60 s clip if every write
    # checked. So a progress write re-checks at most every _PROGRESS_CHECK_S; a
    # terminal write always does. A progress document that slips through that
    # window is swept by the next check, which comes within the window.
    now = time.monotonic()
    if state not in ("queued", "processing") or now - _CLEARED.get(clip_id, -1e9) >= _PROGRESS_CHECK_S:
        retention.ensure_not_removed(results, clip_id)
        _CLEARED[clip_id] = now
    doc = {
        "schema_version": "1.0.0",
        "job_id": job_id,
        "state": state,
        "stage_message": stage_message,
        "progress": progress,
        "error": error,
        "retry_count": retry_count,
    }
    if milestones and state in ("queued", "processing"):
        doc["milestones"] = milestones
    with open(f"{RESULTS_DIR}/{job_id}.job-status.json", "w") as f:
        json.dump(doc, f)
    results.commit()
    print(f"[job-status] {state} {progress if progress is not None else '-'}  {stage_message}")


def _track_glb(clip_id: str, track_id: int, per_frame, fps: float, character) -> bytes | None:
    """One dancer's finished GLB (region-split, LINEAR), built in /tmp and
    returned as bytes; None for a dancer with no observed sample. Pure of the
    Volume and of R2: the caller (_export_clip_gltf) names and writes it, after
    its removal check, so a worker container never makes a durable write."""
    import sys

    import numpy as np
    import pymomentum.geometry as pym_geo

    sys.path.insert(0, "/app/motion-api-tools")
    from region_mask import RegionMappingError, split_glb_by_region

    n_samples = len(per_frame)
    skel_states = np.zeros((n_samples, 127, 8), dtype=np.float32)

    # Pass 1: collect the observed poses by sample index.
    observed: dict[int, "np.ndarray"] = {}
    for i in range(n_samples):
        person = per_frame[i].get(track_id) if isinstance(per_frame[i], dict) else None
        if person is not None and "skel_state" in person:
            observed[i] = np.asarray(person["skel_state"], dtype=np.float32)
    n_observed = len(observed)
    if not observed:
        print(f"track {track_id}: no observed samples, skipping export")
        return None

    # Pass 2: forward-hold, and BACK-FILL the leading gap from the first
    # observed pose.
    #
    # The leading gap used to be filled with np.zeros((127, 8)). That is
    # NOT a neutral pose: a skel_state row carries a quaternion, and an
    # all-zero quaternion has zero norm, so normalizing it yields NaN.
    # A single NaN frame propagates through the skeleton's world matrices
    # and makes the ENTIRE model vanish in any glTF viewer -- verified
    # against solo-01, whose frame 0 is one of its 5 unreconstructed
    # frames: 128 of 235 animation channels had a NaN at frame 0 and
    # nothing rendered at all.
    #
    # Back-filling is the same honesty argument the forward-hold already
    # makes (a held pose plays as a visible freeze, it does not claim
    # motion that was not observed), just applied at the start of the
    # clip instead of the middle. It also needs no knowledge of the
    # skel_state layout, unlike constructing a true identity pose.
    first_observed_idx = min(observed)
    held = observed[first_observed_idx]
    for i in range(n_samples):
        if i in observed:
            held = observed[i]
        skel_states[i] = held

    if not np.all(np.isfinite(skel_states)):
        # Never export a NaN/Inf animation: it fails silently at render
        # time (an invisible model), which is the worst possible failure
        # mode -- it looks like a viewer bug, not a pipeline bug.
        bad = np.argwhere(~np.isfinite(skel_states))
        raise ValueError(
            f"track {track_id}: non-finite skel_state values before export "
            f"({len(bad)} entries, first at sample {bad[0][0]} joint {bad[0][1]}). "
            "Refusing to write a GLB that would render as nothing."
        )

    print(f"track {track_id}: {n_observed}/{n_samples} samples observed "
          f"(first at {first_observed_idx}, leading gap back-filled)")

    # Built in /tmp, not on the mount: Modal commits a mounted Volume in the
    # background, and a half-rewritten GLB must never be what lands there.
    out_path = f"/tmp/{clip_id}_track{track_id}.glb"
    pym_geo.Character.save_gltf_from_skel_states(out_path, character, fps, skel_states)
    print(f"SAVED {out_path} (single mesh, pre-region-split)")

    # In place: same path, same animation/skin, mesh now split into named
    # region_<id> sub-meshes. Fails loudly rather than shipping a GLB with
    # no masking surface -- DESIGN.md §7h's honesty standard applies to
    # this mapping just as much as to what gets rendered from it.
    try:
        region_triangle_counts = split_glb_by_region(out_path, out_path)
    except RegionMappingError as e:
        raise RuntimeError(
            f"{clip_id} track {track_id}: real MHR skeleton's joint names didn't match "
            f"REGIONS closely enough to mask body parts safely: {e}"
        ) from e
    empty_regions = [r for r, n in region_triangle_counts.items() if n == 0]
    if empty_regions:
        print(f"track {track_id}: regions with NO surface (check before trusting masking): {empty_regions}")
    print(f"track {track_id}: region triangle counts: {region_triangle_counts}")

    print(f"SAVED {out_path} (region-split)")

    # INTEGRATION (second pass): the interpolation rewrite runs LAST, after
    # the region split, and the order is load-bearing in one direction only.
    # Both stages rewrite the same GLB with pygltflib. split_glb_by_region
    # leaves animation channels and samplers untouched but DOES rebuild the
    # binary chunk (it appends new accessors for the per-region sub-meshes),
    # so running the rewrite first would still leave LINEAR in the file --
    # but unverified, because nothing would re-read the shipped bytes.
    # Running it last means `_rewrite_interpolation_linear`'s three checks
    # (binary chunk untouched by the rewrite, every sampler LINEAR, no
    # non-finite float in the chunk) all execute against the file that is
    # actually shipped, and the finite check now covers the split's new
    # vertex accessors as well as the animation.
    #
    # pymomentum always writes STEP; nothing downstream can ask it not to.
    # See _rewrite_interpolation_linear for the measurements behind LINEAR.
    interp = _rewrite_interpolation_linear(out_path)
    with open(out_path, "rb") as f:
        glb = f.read()
    os.remove(out_path)
    print(f"track {track_id}: {len(glb)} bytes ({interp['n_rewritten']}/{interp['n_samplers']} "
          f"samplers rewritten to {interp['interpolation']})")
    return glb


def _export_inputs(clip_id: str):
    """The npz, its per-frame list and its real sample rate."""
    import numpy as np

    npz_path = f"{RESULTS_DIR}/{clip_id}.npz"
    print(f"loading {npz_path}")
    data = np.load(npz_path, allow_pickle=True)
    if bool(data["refused"]):
        raise RuntimeError(f"{clip_id} was refused by run_clip ({data['refusal_reason']}), nothing to export")
    # The real sample rate, derived from the npz's own timeline rather than
    # hardcoded. run_clip takes an `fps` argument, so the old hardcoded 15.0
    # silently mislabelled the timing of any run that did not use the default
    # -- a 30 fps reconstruction was exported as a 15 fps animation, i.e.
    # playing at half speed. sample_times_s is written by process_clip as
    # `i / fps`, so the spacing IS the sample rate, and deriving it here also
    # keeps a standalone re-export correct without threading a parameter
    # through that could disagree with the data it describes.
    sample_times_s = data["sample_times_s"]
    if len(sample_times_s) < 2:
        raise ValueError(f"{clip_id}: need at least 2 samples to establish a frame rate")
    fps = round(1.0 / float(sample_times_s[1] - sample_times_s[0]), 6)
    print(f"sample rate from npz timeline: {fps} fps ({len(sample_times_s)} samples)")
    return data, data["per_frame"], fps


def _standard_body():
    """The standard body: lod3's own rest mesh, the same for every dancer."""
    import pymomentum.geometry as pym_geo
    return pym_geo.Character.load_fbx(f"{WEIGHTS_DIR}/mhr-assets/lod3.fbx")


# One more dancer of the same clip, on its own CPU container, so a 3-dancer
# export takes one dancer's time (0.5 s per dancer-second, serial before).
# Same image and sizing as export_clip_gltf; no secrets: it writes nothing.
@app.function(image=gltf_image, cpu=2.0, memory=3072,
              volumes={WEIGHTS_DIR: weights, RESULTS_DIR: results}, timeout=EXPORT_TIMEOUT_S)
def export_track_glb(clip_id: str, track_id: int) -> bytes | None:
    results.reload()  # the npz run_clip just committed (see _export_clip_gltf)
    _, per_frame, fps = _export_inputs(clip_id)
    return _track_glb(clip_id, track_id, per_frame, fps, _standard_body())


# Stage B of add_extra_track (modal_app.py's reconstruction stage, cv_image):
# this one dancer's GLB, built the same way export_clip_gltf builds every main
# dancer's, then folded into the lesson's MotionResult by re-running
# build_motion_result on the npz add_extra_track already updated -- the
# document comes back with everyone, not just the new person spliced in by
# hand, and ships through the same validate -> Volume -> R2 order export does.
@app.function(image=gltf_image, cpu=2.0, memory=4096,
              volumes={WEIGHTS_DIR: weights, RESULTS_DIR: results, UPLOADS_DIR: uploads},
              secrets=R2_SECRET + OBS_SECRETS, timeout=3 * EXPORT_TIMEOUT_S)
def export_extra_track_glb(clip_id: str, job_id: str, track_id: int) -> dict:
    return _export_extra_and_report(clip_id, job_id, track_id)


def _export_extra_and_report(clip_id: str, job_id: str, track_id: int) -> dict:
    import sys
    sys.path.insert(0, "/app")
    import retention

    try:
        try:
            out = _export_extra_track(clip_id, job_id, track_id)
        except retention.Removed:
            raise
        except Exception:
            retention.ensure_not_removed(results, clip_id)
            _write_extras_status(clip_id, track_id, "failed", {"code": "export_error", "retryable": True})
            raise
        retention.ensure_not_removed(results, clip_id)
        _write_extras_status(clip_id, track_id, "added")
        retention.ensure_not_removed(results, clip_id)
        return out
    except retention.Removed:
        retention.stop_and_sweep(uploads, results, clip_id, job_id, {RESULTS_DIR: results})
        return {"added": False, "reason": "removed"}


def _visible_detections(current: dict, data, track_id: int, fps: float) -> dict:
    """Keep existing leads and selections stable when a dancer is restored."""
    from choreography import group_routines
    from milestones import build_detections

    ids = [p["id"] for p in current.get("dancers", [])]
    if not ids:
        ids = data["confident_track_ids"].tolist()
    lead_first = [i for group in current.get("routines", []) for i in group["members"]]
    ranked = list(dict.fromkeys([*lead_first, *ids, track_id]))
    raw, times = data["raw_detections"], data["sample_times_s"]
    return build_detections(
        times, raw, ranked, int(data["frame_width"]), int(data["frame_height"]),
        target_fps=max(3., 15 * min(1., 16000 / (len(ranked) * len(times)))),
        routines=group_routines(raw, ranked, fps),
    )


def _preserve_lesson_counts(doc: dict, path: str):
    """The owner may have corrected the published grid after inference."""
    import gzip
    import json
    try:
        with gzip.open(path, "rt") as f:
            previous = json.load(f)
    except FileNotFoundError:
        return
    grid = previous.get("doc", previous).get("proposed_counts")
    if grid:
        doc["proposed_counts"] = grid


def _export_extra_track(clip_id: str, job_id: str, track_id: int) -> dict:
    import json
    import os
    import sys

    results.reload()  # add_extra_track's npz write, just committed
    sys.path.insert(0, "/app")
    sys.path.insert(0, "/app/packages/motion-contract/python")
    import motion_result
    import retention
    import storage
    from motion_contract import validate_motion_result

    def guard() -> None:
        retention.ensure_not_removed(results, clip_id)

    guard()
    data, per_frame, fps = _export_inputs(clip_id)
    glb = _track_glb(clip_id, track_id, per_frame, fps, _standard_body())
    if glb is None:
        raise RuntimeError(f"track {track_id}: no observed samples after reconstruction")

    guard()
    glb_name = storage.versioned_name(f"{clip_id}_track{track_id}.glb", glb)
    out_path = f"{RESULTS_DIR}/{glb_name}"
    with open(out_path, "wb") as f:
        f.write(glb)

    manifest_path = f"{RESULTS_DIR}/{clip_id}.export-manifest.json"
    with open(manifest_path) as f:
        manifest = json.load(f)
    manifest["glb_paths"][str(track_id)] = glb_name
    detection_path = f"{RESULTS_DIR}/{clip_id}.detections.json"
    current = json.load(open(detection_path)) if os.path.exists(detection_path) else {}
    detections = _visible_detections(current, data, track_id, fps)
    data.close()
    del data, per_frame

    perf_path = f"{RESULTS_DIR}/{clip_id}.performance.json"
    perf = json.load(open(perf_path)) if os.path.exists(perf_path) else None
    beats_path = f"{RESULTS_DIR}/{clip_id}.beats.json"
    beats = json.load(open(beats_path)) if os.path.exists(beats_path) else None
    npz_bytes = open(f"{RESULTS_DIR}/{clip_id}.npz", "rb").read()
    doc = motion_result.build_motion_result(job_id, clip_id, npz_bytes, manifest, perf, beats)
    mr_path = f"{RESULTS_DIR}/{clip_id}.motion-result.json.gz"
    _preserve_lesson_counts(doc, mr_path)
    check = validate_motion_result(doc)
    if not check.valid:
        raise ValueError(f"contract validation failed: {check.errors[:5]}")
    gz = motion_result.dump_doc(doc)
    mr_version = storage.content_version(gz)
    guard()
    with open(mr_path, "wb") as f:
        f.write(gz)
    with open(manifest_path, "w") as f:
        json.dump(manifest, f)
    guard()
    results.commit()

    guard()
    published = _publish_to_r2(clip_id, [out_path], job_id, mr_version)
    if storage.enabled() and storage.motion_result_key(clip_id) not in published:
        raise RuntimeError("Could not update the published lesson")
    guard()
    with open(detection_path, "w") as f:
        json.dump(detections, f, separators=(",", ":"))
    results.commit()
    return {"clip_id": clip_id, "track_id": track_id, "glb_name": glb_name,
            "motion_result_version": mr_version, "r2_published": published}


def export_timeout_s(clip_s: float) -> int:
    """export_clip_gltf's (and each export_track_glb's) timeout for a clip this
    long: EXPORT_TIMEOUT_S per started minute. api.py's watchdog waits past the
    value run_clip records with the call.
    ponytail: linear in clip length, which over-covers the parallel dancer
    stage; measure a 180 s export before tightening it."""
    import math
    return EXPORT_TIMEOUT_S * max(1, math.ceil(clip_s / 60.0))


def _with_timeout(fn, clip_s: float):
    """`fn` at export_timeout_s(clip_s). Up to a minute it is `fn` itself, so
    short clips keep the one warm pool (with_options starts a separate one)."""
    t = export_timeout_s(clip_s)
    return fn if t == EXPORT_TIMEOUT_S else fn.with_options(timeout=t)


def _export_clip_gltf(clip_id: str, job_id: str | None = None):
    """Stage 6c: the real fix (W8) -- export the ACTUAL reconstructed motion
    from a run_clip() result, not a neutral pose. One GLB per confidently-
    tracked dancer (each PersonResult carries its own animation ref per the
    motion-result.schema.json contract change, W8).

    Reads the npz run_clip() saved (per_frame[i][track_id]["skel_state"], now
    populated because sam_3d_body_estimator.py exposes the estimator's raw
    (J, 8) skel_state -- see mhr_head.py's _mhr_forward_core). Builds one
    (n_samples, J, 8) array per dancer and exports it.

    Body surface: STANDARD for every dancer (docs/legal/body-shape-decision.md,
    option b). The estimator's 45-dim MHR shape vector is not applied, not
    averaged and not written anywhere: every GLB's rest mesh is lod3's mean MHR
    body. What stays per-dancer is the SKELETON -- bone lengths come from the
    scale parameters inside the per-frame skel_state (held constant per clip by
    skeleton_constraints.py) and are exported unchanged. Shape never placed a
    joint (GATE-REPORT shape addendum: rest joints differ by 0.0000 cm, animation
    channels by 0), so this changes the surface only; hands, feet and the
    overlay on the video are where they were.

    Gap-filling for samples where a dancer wasn't reconstructed (occluded,
    out of frame, or not yet confidently tracked): holds the nearest earlier
    observed skel_state (or the first observed one, for a leading gap).
    ponytail: this is a naive hold, not Kalman/interpolation -- it exists only
    so save_gltf_from_skel_states gets a frame for every sample_times_s slot
    (a hard contract requirement), not to make gaps look good. Milestone A's
    real interpolation/suppression chain (out of W8 scope, see
    docs/GATE-REPORT.md) replaces this; a held pose plays as a visible freeze,
    which is honest -- it does not claim motion that wasn't observed.

    W10: after pymomentum writes the GLB, region_mask.split_glb_by_region
    rewrites it in place, splitting the one MHR mesh into named `region_<id>`
    sub-meshes (docs/OPEN-DECISIONS.md E3) -- see that module's docstring for
    why this is a one-time structural GLB edit, not a per-frame one, and why
    it resolves REGIONS' canonical joint names against the real skeleton via
    a tolerant matcher instead of a hardcoded naming guess.
    """
    import os
    import sys

    npz_path = f"{RESULTS_DIR}/{clip_id}.npz"
    # The same read-after-write window run_clip already guards `uploads`
    # against, on the other side of the same handoff: run_clip writes the npz
    # and commits, then calls this function, whose container may have a mount
    # snapshot older than that commit. Hit live on 2026-09-21 -- a real
    # reconstruction of solo-07 finished, wrote the npz (verified present on
    # the Volume afterwards), and this line raised
    # "[Errno 2] No such file or directory: /results/<clip>.npz", surfacing as
    # a retryable `export_error` on a job that had already done all the GPU
    # work. A Volume is storage, not a queue: there is no delivery guarantee
    # beyond eventual consistency, so the reload has to be explicit.
    # Always, not only when the npz is missing: on a re-run the OLD npz is
    # visible, and exporting it shipped every pre-hygiene track again
    # (345b..., 2026-09-24: 4 GLBs for 1 dancer).
    results.reload()
    sys.path.insert(0, "/app")
    import retention
    import storage

    def guard() -> None:
        """Before every durable write: a removal stops the export here
        (retention.Removed; _export_and_report sweeps)."""
        retention.ensure_not_removed(results, clip_id)

    guard()
    data, per_frame, fps = _export_inputs(clip_id)  # per_frame: one dict per sample
    confident_track_ids = data["confident_track_ids"].tolist()

    # One container per extra dancer, started first, while this one builds the
    # first dancer itself (a solo clip starts no second container). Bytes come
    # back here; only this container writes, after its removal check.
    clip_s = float(data["sample_times_s"][-1])
    others = {tid: _with_timeout(export_track_glb, clip_s).spawn(clip_id, tid) for tid in confident_track_ids[1:]}
    glbs = {tid: _track_glb(clip_id, tid, per_frame, fps, _standard_body()) for tid in confident_track_ids[:1]}
    glbs.update({tid: call.get() for tid, call in others.items()})

    out_paths = {}
    for track_id in confident_track_ids:
        glb = glbs[track_id]
        if glb is None:
            continue
        # Named after its own bytes (storage.versioned_name), so a re-export is
        # a new asset id and a new URL -- never a year-cached stale GLB under
        # the old one. Identical bytes keep the identical name.
        guard()
        glb_name = storage.versioned_name(f"{clip_id}_track{track_id}.glb", glb)
        out_path = f"{RESULTS_DIR}/{glb_name}"
        with open(out_path, "wb") as f:
            f.write(glb)
        out_paths[track_id] = out_path
        print(f"SAVED {out_path}")

    # W4: api.py builds MotionResult from the npz + this manifest without
    # needing pymomentum/CUDA installed -- it never needs to know the GLB
    # naming scheme or fps used here, only this file's contents.
    import json
    manifest = {
        "clip_id": clip_id,
        "fps": fps,
        # How a PLAYER fills the time between two keyframes. Deliberately NOT
        # the same thing as MotionResult's per-sample `provenance.interpolated`,
        # which marks a whole pose this pipeline did not observe and held or
        # filled in. A LINEAR sampler does not make any sample "interpolated"
        # in the contract's sense -- every keyframe is still exactly what was
        # reconstructed. Recorded here so the two can never be conflated.
        "gltf_interpolation": GLTF_INTERPOLATION,
        "glb_paths": {str(tid): os.path.basename(p) for tid, p in out_paths.items()},
    }
    guard()
    with open(f"{RESULTS_DIR}/{clip_id}.export-manifest.json", "w") as f:
        json.dump(manifest, f)

    # Materialise the MotionResult here, once, instead of api.py rebuilding it
    # from the npz on every GET. That was the last thing keeping the npz alive:
    # api.py's _build_motion_result read it on every single request, so "the
    # npz is never read after export" was not actually true. Now it is, and
    # sweep_expired can reap the npz (it only does so once this file exists --
    # never delete the source before the replacement is on disk).
    #
    # Gzipped because it is JSON: 7.15 MB -> 1.49 MB measured on solo-01, and
    # api.py serves it straight back out without re-reading 296 x 127 joints
    # through a Python quaternion multiply on every request.
    import sys
    sys.path.insert(0, "/app")
    sys.path.insert(0, "/app/packages/motion-contract/python")
    import motion_result
    from motion_contract import validate_motion_result

    perf_path = f"{RESULTS_DIR}/{clip_id}.performance.json"
    perf = json.load(open(perf_path)) if os.path.exists(perf_path) else None
    beats_path = f"{RESULTS_DIR}/{clip_id}.beats.json"
    beats = json.load(open(beats_path)) if os.path.exists(beats_path) else None
    try:
        doc = motion_result.build_motion_result(
            job_id or f"job_{clip_id}", clip_id,
            open(npz_path, "rb").read(), manifest, perf, beats,
        )
        # Validated here, once, before anything is written: a document that
        # fails is not materialised, so api.py's fallback rebuilds and refuses
        # it (500) rather than anyone serving it. The marker rides on the R2
        # object, same PUT as the bytes (api.py _validated_r2_url), so no web
        # replica validates it again.
        check = validate_motion_result(doc)
        if not check.valid:
            raise ValueError(f"contract validation failed: {check.errors[:5]}")
        gz = motion_result.dump_doc(doc)  # packed above PACK_ABOVE_S
        mr_version = storage.content_version(gz)
        guard()
        with open(f"{RESULTS_DIR}/{clip_id}.motion-result.json.gz", "wb") as f:
            f.write(gz)
        validated = doc["job_id"]
        materialised = True
    except Exception as e:  # noqa: BLE001
        # Not fatal: the npz is still there and api.py falls back to building
        # from it, exactly as it did before. Loud, though -- a lesson stuck on
        # the fallback path is one the sweeper will never reclaim space for.
        print(f"WARNING: could not materialise MotionResult for {clip_id}: {e}")
        materialised, validated, mr_version = False, None, None

    guard()
    results.commit()

    # Publish the delivered bytes to R2 (infrastructure.md decision 3, migration
    # step 5). Here, not in api.py, because this is the first instant at which
    # every one of them exists -- and doing it once at job completion instead of
    # on each request is the difference between an immutable edge-cacheable
    # object and a Python byte proxy.
    #
    # The source video is NOT published here: api.py already holds those bytes
    # at upload time and publishes them there, which saves reading a 5 MB object
    # back out of a Volume it never needed to be read from.
    #
    # Best-effort on purpose. An R2 outage must not fail a job that produced a
    # perfectly good reconstruction: api.py falls back to the Volume proxy for
    # any object R2 does not have (no range requests on that path, but a working
    # lesson beats a failed one). Loud, though -- a lesson stuck on the fallback
    # is one whose video cannot be scrubbed.
    guard()
    published = _publish_to_r2(clip_id, list(out_paths.values()), validated, mr_version)

    return {"clip_id": clip_id, "glb_paths": out_paths, "n_dancers": len(confident_track_ids),
            "glb_names": [os.path.basename(p) for p in out_paths.values()],
            "motion_result_version": mr_version,
            "motion_result_materialised": materialised, "r2_published": published}


def _publish_to_r2(clip_id: str, glb_paths: list[str], validated: str | None,
                   mr_version: str | None = None) -> list[str]:
    """Upload this lesson's GLBs and MotionResult to R2. Returns the keys written.

    `validated` is the job_id the materialised MotionResult was contract-
    validated for, or None when there is none to publish.

    The MotionResult goes up twice: once immutable under its version (what a
    browser is redirected to), then as the "latest" copy whose `version`
    metadata points at it (what api.py heads and reads). The latest copy is
    written LAST, so it never names a version that is not there yet -- that
    write is the moment the lesson switches to the new export.

    A removal between the check before this and the end of it is caught by the
    re-check after: the keys just written are deleted by the caller's sweep."""
    import sys
    sys.path.insert(0, "/app")
    import retention
    import storage

    if not storage.enabled():
        print(f"[r2] not configured (missing {', '.join(storage.missing_env())}) -- "
              f"{clip_id} will be served from the Volume, without range requests")
        return []

    written = []
    mr_path = f"{RESULTS_DIR}/{clip_id}.motion-result.json.gz"
    # Stored gzipped; declaring the encoding is what lets a browser (and
    # api.py's passthrough) decompress it transparently instead of handing the
    # caller a bag of bytes.
    gz = {"content_encoding": "gzip"}
    try:
        # Everything immutable goes up together: one after another was 3-12 s
        # for a multi-dancer lesson (docs/research/pipeline-latency.md #13).
        puts = [((storage.glb_key(os.path.basename(path)), path, "model/gltf-binary"), {}) for path in glb_paths]
        if validated and mr_version:
            puts.append(((storage.motion_result_key(clip_id, mr_version), mr_path, "application/json"),
                         {"metadata": {"validated": validated}, **gz}))
        if puts:
            from concurrent.futures import ThreadPoolExecutor
            storage.client()  # made once, before the threads share it
            with ThreadPoolExecutor(max_workers=min(8, len(puts))) as pool:
                futures = [pool.submit(storage.put_file, *args, **kwargs) for args, kwargs in puts]
            failed = None
            for future in futures:
                try:
                    written.append(future.result())
                except Exception as e:  # noqa: BLE001 -- count what did land, then stop below
                    failed = failed or e
            if failed:
                raise failed
        if validated:
            written.append(storage.put_file(
                storage.motion_result_key(clip_id), mr_path, "application/json",
                metadata={"validated": validated, **({"version": mr_version} if mr_version else {})},
                cache_control=storage.MUTABLE_CACHE_CONTROL, **gz))
        print(f"[r2] published {len(written)} objects for {clip_id}")
    except Exception as e:  # noqa: BLE001 -- never fail a good job on a storage blip
        print(f"WARNING: R2 publish incomplete for {clip_id} ({len(written)} written): {e}")
    retention.ensure_not_removed(results, clip_id)
    return written


# The Volumes are declared here even though this function never reads a
# mounted path: Volume.listdir/remove_file are @live_method, so the objects
# have to be HYDRATED, and listing them in `volumes=` is what guarantees Modal
# resolves them for this container. All access below goes through the client
# API, not the mount.
@app.function(image=sweeper_image, schedule=None if PREVIEW else modal.Period(days=1), timeout=1800,
              volumes={RESULTS_DIR: results, UPLOADS_DIR: uploads},
              secrets=R2_SECRET + DB_SECRET + OBS_SECRETS)
def sweep_expired(dry_run: bool = False):
    """Runs `_sweep_expired` and reports it to Sentry if it dies.

    A sweeper that crashes every night is a retention promise with nothing
    behind it, and nobody reads a one-day log for a job that "just runs".
    """
    import sys
    sys.path.insert(0, "/app")
    import observability
    try:
        return _sweep_expired(dry_run)
    except Exception as e:  # noqa: BLE001 -- reported, then re-raised so Modal marks the run failed
        observability.capture(e, "sweep_expired", dry_run=dry_run)
        raise


def _sweep_expired(dry_run: bool):
    """Retention, on a clock. Four jobs, all of which only ever delete.

    **1. Reap superseded npz files.** A clip whose `.motion-result.json.gz`
    exists has nothing left that reads its npz, so the npz goes. Deliberately
    here and not inside export_clip_gltf: deleting the source in the same
    breath as writing its replacement means a bad write takes both. Leaving it
    for the next sweep costs at most 24 hours of a 3.40 MB file and keeps the
    npz available as api.py's fallback until something has actually read the
    replacement.

    **2. Expire lessons nobody opens.** `retention.TTL_DAYS` since last access,
    where "access" is a lesson being opened (api.py touches `.last-access.json`
    when it serves a result). A lesson with no touch file has never been opened
    since this shipped; its export-manifest mtime stands in as the clock start,
    so old lessons are not all deleted on the first run.

    `dry_run` defaults to False because the SCHEDULE calls this with no
    arguments, and a scheduled sweeper that quietly does nothing is exactly the
    failure this whole change exists to fix -- a retention promise with no
    retention behind it. To inspect before trusting it:

        modal run modal_app.py::sweep_expired --dry-run
    """
    import sys
    import time
    sys.path.insert(0, "/app")
    import retention

    listing = {e.path.lstrip("/"): e for e in results.listdir("/")}
    now = time.time()

    def suffixed(suffix):
        return {n[: -len(suffix)] for n in listing if n.endswith(suffix)}

    removed = suffixed(".removed.json")          # already taken down; nothing left to do
    materialised = suffixed(".motion-result.json.gz")
    have_npz = suffixed(".npz")
    live = (materialised | have_npz) - removed

    def last_opened(clip_id):
        touch = retention.read_json(results, retention.touch_path(clip_id))
        if touch and "at" in touch:
            return touch["at"]
        # Never opened since touch tracking shipped. Fall back to when the
        # lesson was built, so pre-existing lessons age from their real date
        # rather than all surviving (or all dying) on the first sweep.
        entry = (listing.get(f"{clip_id}.export-manifest.json")
                 or listing.get(f"{clip_id}.npz"))
        return entry.mtime if entry else now

    expired = {c: round((now - last_opened(c)) / 86400, 1)
               for c in sorted(live) if retention.is_expired(last_opened(c), now)}
    # An npz is superseded once its replacement exists; skip the ones whose
    # whole lesson is about to go anyway.
    reap_npz = sorted((have_npz & materialised) - removed - set(expired))
    # **3. Re-sweep removed lessons that something wrote to after removal**
    # (job_6037...). The writers now stop at the tombstone and sweep up after
    # themselves; this catches the rest (a cancelled container, a crash between
    # a write and its re-check) within a day instead of whenever someone looks.
    # Volume-only on purpose -- one listing, no per-lesson R2 call; the R2 side
    # of a Volume leftover goes with it, and audit_removed.py checks R2 too.
    uploads_listing = {e.path.lstrip("/") for e in uploads.listdir("/")}
    leftovers = sorted(c for c in removed if f"{c}.mp4" in uploads_listing or any(
        n != f"{c}.removed.json" and n.startswith((f"{c}.", f"{c}_track", f"job_{c}."))
        for n in listing))
    # **4. Erase typed text from old tombstones** (retention.TOMBSTONE_TEXT_DAYS).
    # The listing's mtime picks the candidates, so only a tombstone old enough
    # is read; erasing rewrites it, which restarts its mtime and keeps it out
    # of tomorrow's list.
    old_tombs = sorted(c for c in removed if now - listing[f"{c}.removed.json"].mtime
                       >= retention.TOMBSTONE_TEXT_DAYS * 86400)

    print(f"sweep: {len(reap_npz)} superseded npz, {len(expired)} lessons past "
          f"{retention.TTL_DAYS}d since last open, {len(live) - len(expired)} kept "
          f"(dry_run={dry_run})")
    for clip_id, age in expired.items():
        print(f"  expired {clip_id}  ({age}d since last open)")
    for clip_id in leftovers:
        print(f"  removed {clip_id} has files written after its removal")

    events = _rollup_events(dry_run)
    if dry_run:
        return {"dry_run": True, "would_reap_npz": reap_npz, "events": events,
                "would_expire": sorted(expired), "would_resweep": leftovers,
                "would_check_tombstone_text": old_tombs, "kept": len(live) - len(expired)}

    for clip_id in reap_npz:
        # Do not delete the working file out from under a learner. Drop
        # the thumbnail references at the same time as their backing data.
        entries = retention.read_json(results, f"/{clip_id}.extras-add.json") or {}
        if any(e["state"] in ("processing", "queued")
               and now - (e.get("updated_at") or e.get("requested_at") or 0) <= 6000
               for e in entries.values()):
            continue
        retention.remove_if_present(results, f"/{clip_id}.extras.json.gz")
        retention.remove_if_present(results, f"/{clip_id}.extras-add.json")
        retention.remove_if_present(results, f"/{clip_id}.npz")
    for clip_id in expired:
        # The same deletion path a takedown uses, on purpose: if these two ever
        # disagree about what a lesson is made of, the weaker one is a leak.
        retention.delete_clip(uploads, results, clip_id, f"job_{clip_id}", "expired")
    for clip_id in leftovers:
        retention.delete_clip(uploads, results, clip_id, f"job_{clip_id}", "")  # keeps the tombstone
    erased = [c for c in old_tombs if retention.erase_tombstone_text(results, c, now)]
    # No commit(): every delete above went through the client API and is
    # already durable. See retention.delete_clip.
    return {"dry_run": False, "reaped_npz": reap_npz, "events": events,
            "expired": sorted(expired), "resweep": leftovers, "erased_tombstone_text": erased,
            "kept": len(live) - len(expired)}


def _rollup_events(dry_run: bool) -> dict:
    """Analytics retention (analytics.rollup): rows older than 13 months become
    daily counts, and past days' salts are deleted. No database -> nothing to do.
    Its own failure is reported, not raised: lesson expiry must still run."""
    import analytics
    import observability
    url = os.environ.get("DATABASE_URL")
    if not url:
        return {"skipped": "no DATABASE_URL"}
    try:
        import psycopg
        with psycopg.connect(url, autocommit=True) as conn:
            out = analytics.rollup(conn, dry_run)
        print(f"sweep: analytics {out}")
        return out
    except Exception as e:  # noqa: BLE001
        observability.capture(e, "sweep_expired", stage="analytics_rollup")
        return {"error": type(e).__name__}


# ---------------------------------------------------------------------------
# The HTTP service (infrastructure.md decision 1, migration step 1).
#
# api.py deliberately has no torch/CUDA/pymomentum dependency, so it could run
# anywhere. It runs *here* because it is already a Modal client: it constructs
# `modal.Volume.from_name(...)` at import and dispatches through
# `modal.Function.from_name(APP_NAME, "run_clip").spawn()`. Hosting it anywhere
# else means a second platform, a second deploy pipeline, and a Modal API token
# sitting in someone else's secret store. Hosting it here means one account and
# one `modal deploy`.
#
# The coupling is exactly one decorator deep, which is the only reason choosing
# the tightly-coupled option is defensible: `uvicorn api:app` still runs this
# unchanged on Railway, Fly or a box, and that escape hatch is what makes this
# reversible in a day rather than a quarter.
#
# `ignore=` keeps the 1.9 GB vendored Fast-SAM-3D-Body tree out of a CPU image
# that will never import it -- api.py's whole point is that it does not.
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MOTION_API_DIR = os.path.dirname(os.path.abspath(__file__))

api_image = (
    modal.Image.debian_slim(python_version="3.12")
    # The ffmpeg/ffprobe BINARIES, for the upload fingerprint that skips a GPU
    # reconstruction when the same dance has already been processed. Invoked as
    # a subprocess, never linked, so no licence reaches this repo. Without them
    # dedupe silently degrades to exact-sha256 -- and /health says so -- but
    # $0.08 per avoidable reconstruction is worth an apt package.
    .apt_install("ffmpeg")
    # One dependency list, not two: requirements-api.txt is what a laptop
    # installs and what this image installs, so they cannot drift.
    .pip_install_from_requirements(os.path.join(MOTION_API_DIR, "requirements-api.txt"))
    # The yt-dlp BINARY for pasted links (ingest.ytdlp_available checks PATH).
    # It was never installed here, so every link failed as fetch_failed. The
    # curl-cffi extra is TikTok's browser impersonation. Pinned, and it needs
    # bumping: platforms change their pages and old yt-dlp stops working.
    .pip_install("yt-dlp[default,curl-cffi]==2026.12.06")
    # Mounted so that api.py's own `Path(__file__).parent.parent.parent /
    # "packages" / "motion-contract" / "python"` resolves inside the container
    # exactly as it does on a laptop. Reproducing the repo's shape is cheaper
    # and less surprising than patching the path at import.
    # migrations/ is 11 KB and deliberately NOT excluded: `modal shell` into
    # this container is the one place that is guaranteed to be able to reach a
    # private Neon endpoint, so `python3 migrate.py` has to work from here.
    .add_local_dir(MOTION_API_DIR, remote_path="/app/services/motion-api",
                   ignore=["vendor/**", "**/__pycache__/**", "*.pyc"])
    # The one file the `vendor/**` exclusion above must NOT take with it, put
    # back at the exact path the repo has it at.
    #
    # THIRD INTEGRATION PASS, broken only in combination. `deployment` wrote
    # that exclusion when api.py had no vendored dependency at all -- its whole
    # point is that it never imports torch or the CV tree, and 1.9 GB of
    # Fast-SAM-3D-Body has no business in a CPU image. `grounding-wiring`, cut
    # from a base with no api_image in it, then gave `motion_result` a
    # module-level `import world_placement_probe`, and that module does a
    # module-level `import skeleton_constraints` off `vendor/`. api.py imports
    # motion_result at module level, so the composed result is that
    # `modal deploy` SUCCEEDS and then every single request to the ASGI app
    # dies in `web()` with ModuleNotFoundError. Git had no conflict to raise
    # (two different files), and no test caught it (every suite runs from a
    # checkout where vendor/ is simply there on disk).
    #
    # 17 KB of pure numpy, no torch. Mounted at its repo path rather than flat
    # so that world_placement_probe's own `sys.path.insert(_HERE / "vendor/...")`
    # finds it with no import-path change in any module -- gltf_image mounts
    # the same file flat at /app because that image has a flat /app.
    .add_local_file(os.path.join(MOTION_API_DIR, "vendor", "fast-sam-3d-body",
                                 "tools", "skeleton_constraints.py"),
                    "/app/services/motion-api/vendor/fast-sam-3d-body/tools/skeleton_constraints.py")
    # Same trap, same fix: motion_result imports hand_crops (per-side crops).
    .add_local_file(os.path.join(MOTION_API_DIR, "vendor", "fast-sam-3d-body",
                                 "tools", "hand_crops.py"),
                    "/app/services/motion-api/vendor/fast-sam-3d-body/tools/hand_crops.py")
    .add_local_dir(os.path.join(REPO_ROOT, "packages", "motion-contract", "python"),
                   remote_path="/app/packages/motion-contract/python",
                   ignore=["**/__pycache__/**", "*.pyc", ".venv/**"])
    .add_local_dir(os.path.join(REPO_ROOT, "packages", "motion-contract", "schema"),
                   remote_path="/app/packages/motion-contract/schema")
)


@app.function(
    image=api_image,
    secrets=(R2_SECRET + DB_SECRET + ORIGIN_SECRET + INVITE_SECRET + POSTHOG_SECRET
             + OWNER_SECRET + OBS_SECRETS),
    # Scale to zero. A cold start is a few seconds on the upload endpoint,
    # where it is invisible, and on the first two-second job poll, where it is
    # also invisible. min_containers=1 pins ~$45/month of always-on container
    # and should not be paid speculatively -- only if a real user complains
    # (infrastructure.md §2, "honest costs of this choice").
    min_containers=0,
    # One upload can be 100 MB and one job poll is a single Volume read, so the
    # ceiling here is memory, not CPU. 100 is Modal's documented practical
    # maximum per container and leaves the workspace's 200 req/s limit as the
    # real bound.
    timeout=600,
    # Pasted links are fetched from THIS container, so where Modal places it is
    # where TikTok sees us. Unpinned, it lands anywhere, and TikTok gates by
    # country (measured 2026-09-24 via a probe app, same image, same three
    # public clips): 6/6 containers in "us" (GCP, AWS, Azure) downloaded all
    # three; eu-south (Milan) got "requiring login" every time; ap (Pune)
    # got redirected to tiktok.com/in/about, the India ban page. "us" is
    # Modal's broad region at 1.15x the CPU/memory price.
    region="us",
)
@modal.concurrent(max_inputs=100)
@modal.asgi_app()
def web():
    import sys
    sys.path.insert(0, "/app/services/motion-api")
    # Before the api import, not after: the FastAPI/Starlette integrations
    # patch the class at init, so an app built first is never instrumented.
    import observability
    observability.init("web")
    from api import app as fastapi_app
    return fastapi_app


@app.function(image=sweeper_image, secrets=R2_SECRET, timeout=300)
def verify_r2_access():
    """Does the `stepwise-r2` Modal Secret actually work against the bucket?

    The Secret was created 2026-03 and nothing had used it since, so "the keys
    are probably right" was an assumption worth one container-second to delete.
    This does the same round trip as verify_r2.py -- write, range-read, check
    the bytes, delete -- from inside Modal, with the Secret as the only source
    of credentials. It never prints a credential, only which names are present.

        modal run modal_app.py::verify_r2_access
    """
    import sys
    import urllib.request
    sys.path.insert(0, "/app")
    import storage

    if not storage.enabled():
        return {"ok": False, "missing": storage.missing_env()}

    key = "diagnostic/modal-range-probe.bin"
    data = bytes(range(256)) * 64
    storage.put_bytes(key, data, "application/octet-stream")
    try:
        req = urllib.request.Request(storage.url_for(key), headers={"Range": "bytes=100-199"})
        with urllib.request.urlopen(req) as r:
            body, status = r.read(), r.status
            content_range = r.headers.get("Content-Range")
    finally:
        storage.delete(key)
    out = {"ok": status == 206 and body == data[100:200], "status": status,
           "content_range": content_range, "bucket_env_set": True}
    print(f"[verify_r2_access] {out}")
    return out


@app.local_entrypoint()
def main():
    """Run the stages in order, stopping at the first failure."""
    print("\n=== stage 1: GPU ===")
    print(verify_gpu.remote())
    print("\n=== stage 2: gated weights ===")
    print(download_weights.remote())
    print("\n=== stage 3: inspect ===")
    inspect_weights.remote()


