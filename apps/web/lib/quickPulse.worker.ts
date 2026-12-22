import { estimatePulse } from "./quickPulse";

self.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => {
  self.postMessage(estimatePulse(data.samples, data.sampleRate));
};
