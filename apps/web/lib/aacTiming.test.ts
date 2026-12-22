import { test } from "node:test";
import assert from "node:assert/strict";
import { localAacTiming, sameAacTimeline } from "./aacTiming";

const words = (...values: number[]) => Buffer.concat(values.map((value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}));
const ascii = (value: string) => Buffer.from(value, "ascii");
const box = (type: string, ...parts: Buffer[]) => {
  const payload = Buffer.concat(parts);
  return Buffer.concat([words(payload.length + 8), ascii(type), payload]);
};
const rate = 44100;
const scaled = (frames: number, outputRate: number) => Math.round(frames * outputRate / rate);

type FixtureOptions = {
  roll?: boolean;
  config?: number;
  editTime?: number;
  editCount?: number;
  editMs?: number;
  sampleSizeCount?: number;
  sttsDelta?: number;
  lastDelta?: number;
  duration?: number;
  extraAudio?: boolean;
  missingRollPair?: boolean;
  movieVersion?: number;
  extraTable?: Buffer;
};
function fixture(options: FixtureOptions = {}): ArrayBuffer {
  const roll = options.roll ?? false;
  const count = roll ? 428 : 703;
  const editTime = options.editTime ?? (roll ? 7106 : 5058);
  const editMs = options.editMs ?? (roll ? 19712 : 32530);
  const lastDelta = options.lastDelta ?? 1922;
  const duration = options.duration ?? ((count - 1) * 2048 + lastDelta - editTime);
  const movie = box("mvhd", words(options.movieVersion ?? 0, 0, 0, 1000, editMs + 1), Buffer.alloc(80));
  const edit = box("elst", words(0, options.editCount ?? 1, editMs, editTime, 65536));
  const mdhd = box("mdhd", words(0, 0, 0, rate, duration, 0));
  const hdlr = box("hdlr", words(0, 0), ascii("soun"), Buffer.alloc(12));
  const descriptor = box("esds",
    words(0, 0x03808080, 0x24000100, 0x04808080, 0x16401500),
    Buffer.alloc(10),
    words(0x05808080),
    Buffer.from([4]),
    words(options.config ?? (roll ? 0xeb8a0800 : 0x2b920800)),
    words(0x06808080),
    Buffer.from([1, 2]),
  );
  const entry = box("mp4a", words(0, 1, 0, 0, 0x00020010, 0, rate * 65536), descriptor);
  const stsd = box("stsd", words(0, 1), entry);
  const stsz = box("stsz", words(0, 0, options.sampleSizeCount ?? count), Buffer.alloc(count * 4, 1));
  const stts = box("stts", words(0, 2, count - 1, options.sttsDelta ?? 2048, 1, lastDelta));
  const groups = roll ? [
    box("sgpd", words(0x01000000), ascii("roll"), words(2, 1), Buffer.from([255, 255])),
    ...(options.missingRollPair ? [] : [box("sbgp", words(0), ascii("roll"), words(1, count, 1))]),
  ] : [];
  const table = box("stbl", stsd, stsz, stts, ...groups, ...(options.extraTable ? [options.extraTable] : []));
  const track = box("trak", box("edts", edit), box("mdia", mdhd, hdlr, box("minf", table)));
  const mp4 = box("moov", movie, track, ...(options.extraAudio ? [track] : []));
  return Uint8Array.from(mp4).buffer;
}

test("requires the ungrouped high-efficiency AAC decoder length before adding priming samples", () => {
  const timing = localAacTiming(fixture());
  assert.ok(timing);
  const expected = 703 * 2048 - 5058 - 4224;
  const nominal = Math.round(32530 * rate / 1000);
  for (const outputRate of [44100, 48000]) {
    assert.equal(timing.delaySamples(scaled(expected, outputRate), outputRate), scaled(5186, outputRate));
    assert.equal(timing.delaySamples(scaled(expected, outputRate) + 2, outputRate), scaled(5186, outputRate));
    assert.equal(timing.delaySamples(scaled(expected, outputRate) + 3, outputRate), 0);
    assert.equal(timing.delaySamples(scaled(nominal, outputRate), outputRate), 0);
    assert.equal(timing.delaySamples(scaled(1434560, outputRate), outputRate), 0);
  }
  assert.equal(timing.delaySamples(expected, 32000), 0);
});

test("explicit roll uses the measured remainder alone", () => {
  const timing = localAacTiming(fixture({ roll: true }));
  assert.ok(timing);
  for (const outputRate of [44100, 48000]) {
    assert.equal(timing.delaySamples(scaled(869425, outputRate), outputRate), scaled(962, outputRate));
    assert.equal(timing.delaySamples(scaled(869299, outputRate), outputRate), 0);
  }
});

test("recovery shortens just the audio edit and reports the part it can recover", () => {
  for (const [roll, removable, value] of [[false, 5058, 0], [true, 962, 6144]] as const) {
    const file = fixture({ roll });
    const timing = localAacTiming(file)!;
    const position = Buffer.from(file).indexOf("elst") + 16;
    const copy = file.slice(0);
    assert.equal(timing.restoreStart(copy, 48000), scaled(removable, 48000));
    const expected = file.slice(0);
    new DataView(expected).setInt32(position, value);
    assert.deepEqual(copy, expected);
    assert.equal(timing.restoreStart(copy, 48000), 0, "do not apply an edit twice");
    assert.equal(timing.restoreStart(new ArrayBuffer(0), 44100), 0);
    assert.equal(timing.restoreStart(file, 32000), 0);
  }
});

test("accept the recovered prefix only when the overlap lines up", () => {
  const samples = Float32Array.from({ length: 50000 }, (_, i) => Math.sin(i*i*.01));
  const trimmed = samples.subarray(5186);
  assert.equal(sameAacTimeline(trimmed, samples, 5186, 44100), true);
  assert.equal(sameAacTimeline(trimmed, samples, 5185, 44100), false);
  assert.equal(sameAacTimeline(trimmed, samples.subarray(11000), 5186, 44100), false);
  samples.fill(0);
  assert.equal(sameAacTimeline(trimmed, samples, 5186, 44100), false);
});

test("overlapping correctly edited and roll decoder lengths produce no delay", () => {
  const timing = localAacTiming(fixture({ roll: true, lastDelta: 2047, editMs: 19715 }));
  assert.ok(timing);
  const nominal = Math.round(19715 * rate / 1000);
  assert.equal(timing.delaySamples(nominal + 1, rate), 0);
});

test("unsupported formats, edits, versions and tables have no timing evidence", () => {
  for (const options of [
    { config: 0x121056e5 },
    { editTime: 5057 },
    { editCount: 2 },
    { sampleSizeCount: 702 },
    { sttsDelta: 1024 },
    { lastDelta: 2048 },
    { duration: 123 },
    { movieVersion: 0x01000000 },
    { extraAudio: true },
    { roll: true, missingRollPair: true },
    { extraTable: box("ctts", words(0, 0)) },
  ]) assert.equal(localAacTiming(fixture(options)), null, JSON.stringify(options));
});

test("truncated and corrupt box lengths have no timing evidence", () => {
  const data = fixture();
  assert.equal(localAacTiming(data.slice(0, data.byteLength - 1)), null);
  assert.equal(localAacTiming(new ArrayBuffer(2)), null);
  new DataView(data).setUint32(0, 0);
  assert.equal(localAacTiming(data), null);
});
