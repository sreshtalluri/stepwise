// Built separately from the player so no model or inference runtime loads
// until a learner requests it. All paths stay on the preview's own origin.
import { env, InferenceSession } from "onnxruntime-web/wasm";
import { deviceMel } from "./deviceMel";
import { detector } from "./deviceModel";
import { detectCounts } from "./devicePulse";

const files = new URL(".", import.meta.url);
env.wasm.wasmPaths = files.href;
env.wasm.numThreads = 1;

async function load(): Promise<InferenceSession> {
  return InferenceSession.create(new URL("small0-v2.onnx", files).href, {
    executionProviders: ["wasm"], enableCpuMemArena: false,
  });
}

self.onmessage = async ({ data }: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => {
  let session: InferenceSession | undefined;
  try {
    session = await load();
    self.postMessage({ progress: 0 });
    const mel = deviceMel(data.samples, data.sampleRate);
    const counts = await detectCounts(mel, detector(session), progress => self.postMessage({ progress }));
    self.postMessage({ counts });
  } catch {
    self.postMessage({ error: true });
  } finally {
    await session?.release();
  }
};
