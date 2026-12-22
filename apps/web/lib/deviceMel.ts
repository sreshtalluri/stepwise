// Beat This! log-mel input: 50 Hz frames with 128 Slaney mel bands.
const RATE = 22050;
const FFT_SIZE = 1024;
const HOP = 441;
const BANDS = 128;

// A polyphase windowed-sinc filter limits aliasing when converting to 22.05 kHz.
// Its phases are shared across the track, including the exact integer phases
// at common AudioContext sample rates.
function resample(samples: Float32Array, sampleRate: number): Float32Array {
  if (sampleRate === RATE) return samples;
  const ratio = RATE / sampleRate;
  // Match the transition band of the HQ soxr filter used by Beat This!.
  const cutoff = Math.min(1, ratio) * 0.9569;
  const radius = Math.ceil(78 / Math.min(1, ratio));
  const taps = 2 * radius + 1;
  const output = new Float32Array(Math.round(samples.length * ratio));
  const phases = new Map<number, Float64Array>();

  for (let i = 0; i < output.length; i++) {
    const position = i * sampleRate;
    const center = Math.floor(position / RATE);
    const phase = position - center * RATE;
    let kernel = phases.get(phase);
    if (!kernel) {
      kernel = new Float64Array(taps);
      let total = 0;
      for (let j = 0; j < taps; j++) {
        const x = j - radius - phase / RATE;
        if (Math.abs(x) > radius) continue;
        const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
        const window = 0.42 + 0.5 * Math.cos(Math.PI * x / radius)
          + 0.08 * Math.cos(2 * Math.PI * x / radius);
        total += kernel[j] = sinc * window;
      }
      for (let j = 0; j < taps; j++) kernel[j] /= total;
      phases.set(phase, kernel);
    }
    let value = 0;
    const first = center - radius;
    const start = Math.max(0, -first);
    const end = Math.min(taps, samples.length - first);
    for (let j = start; j < end; j++) value += samples[first + j] * kernel[j];
    output[i] = value;
  }
  return output;
}

const LOG_STEP = Math.log(6.4) / 27;

function hzToMel(hz: number): number {
  return hz < 1000 ? hz * 0.015 : 15 + Math.log(hz / 1000) / LOG_STEP;
}

function melToHz(mel: number): number {
  return mel < 15 ? mel / 0.015 : 1000 * Math.exp(LOG_STEP * (mel - 15));
}

/** Converts mono PCM into a contiguous (frames, 128) Float32 log-mel spectrogram. */
export function deviceMel(samples: Float32Array, sampleRate: number): Float32Array {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) throw new RangeError("Invalid audio sample rate");
  const signal = resample(samples, sampleRate);
  const pad = FFT_SIZE / 2;
  if (signal.length <= pad) throw new RangeError("Audio is too short for reflected FFT padding");

  const frames = 1 + Math.floor(signal.length / HOP);
  const result = new Float32Array(frames * BANDS);
  const window = new Float64Array(FFT_SIZE);
  const reversed = new Uint16Array(FFT_SIZE);
  const twiddleReal = new Float64Array(pad);
  const twiddleImag = new Float64Array(pad);
  for (let i = 0; i < FFT_SIZE; i++) {
    window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FFT_SIZE);
    if (i > 0) reversed[i] = (reversed[i >> 1] >> 1) | ((i & 1) * pad);
  }
  for (let i = 0; i < pad; i++) {
    twiddleReal[i] = Math.cos(-2 * Math.PI * i / FFT_SIZE);
    twiddleImag[i] = Math.sin(-2 * Math.PI * i / FFT_SIZE);
  }

  // Each triangular filter covers a contiguous range of FFT bins. Store only
  // those weights. The Slaney frequency scale uses no filter area normalization.
  const minMel = hzToMel(30);
  const maxMel = hzToMel(11000);
  const edges = Array.from({ length: BANDS + 2 }, (_, i) =>
    melToHz(minMel + i * (maxMel - minMel) / (BANDS + 1)));
  const filters = Array.from({ length: BANDS }, (_, i) => {
    const left = edges[i];
    const center = edges[i + 1];
    const right = edges[i + 2];
    const first = Math.ceil(left * FFT_SIZE / RATE);
    const last = Math.floor(right * FFT_SIZE / RATE);
    const weights = new Float64Array(last - first + 1);
    for (let j = first; j <= last; j++) {
      const hz = j * RATE / FFT_SIZE;
      weights[j - first] = Math.min((hz - left) / (center - left), (right - hz) / (right - center));
    }
    return { first, weights };
  });

  const real = new Float64Array(FFT_SIZE);
  const imag = new Float64Array(FFT_SIZE);
  const magnitude = new Float64Array(pad + 1);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * HOP - pad;
    for (let i = 0; i < FFT_SIZE; i++) {
      let index = start + i;
      if (index < 0) index = -index;
      if (index >= signal.length) index = 2 * (signal.length - 1) - index;
      real[reversed[i]] = signal[index] * window[i];
    }
    imag.fill(0);
    for (let size = 2; size <= FFT_SIZE; size *= 2) {
      const half = size / 2;
      const step = FFT_SIZE / size;
      for (let base = 0; base < FFT_SIZE; base += size) {
        for (let j = 0; j < half; j++) {
          const a = base + j;
          const b = a + half;
          const wr = twiddleReal[j * step];
          const wi = twiddleImag[j * step];
          const tr = real[b] * wr - imag[b] * wi;
          const ti = real[b] * wi + imag[b] * wr;
          real[b] = real[a] - tr;
          imag[b] = imag[a] - ti;
          real[a] += tr;
          imag[a] += ti;
        }
      }
    }
    for (let i = 0; i <= pad; i++) {
      magnitude[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]) / Math.sqrt(FFT_SIZE);
    }
    for (let band = 0; band < BANDS; band++) {
      const { first, weights } = filters[band];
      let energy = 0;
      for (let j = 0; j < weights.length; j++) energy += magnitude[first + j] * weights[j];
      result[frame * BANDS + band] = Math.log1p(1000 * energy);
    }
  }
  return result;
}
