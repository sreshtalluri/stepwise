import { type InferenceSession, Tensor } from "onnxruntime-web/wasm";
import type { PulseDetector } from "./devicePulse";

/** Isolate the model's tensor names and shapes from the browser worker,
 * evaluation and musical grid. The fitter consumes two 50 Hz logit tracks. */
export function detector(session: InferenceSession): PulseDetector {
  return async data => {
    const input = new Tensor("float32", data, [1, data.length / 128, 128]);
    const { beat, downbeat } = await session.run({ spectrogram: input });
    if (!(beat.data instanceof Float32Array) || !(downbeat.data instanceof Float32Array))
      throw new Error("Unexpected detector output");
    return { beat: beat.data, downbeat: downbeat.data };
  };
}
