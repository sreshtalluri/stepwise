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
    assert.equal(timing(scaled(expected, outputRate), outputRate).delay, scaled(5186, outputRate));
    assert.equal(timing(scaled(expected, outputRate) + 2, outputRate).delay, scaled(5186, outputRate));
    assert.equal(timing(scaled(expected, outputRate) + 3, outputRate).delay, 0);
    assert.equal(timing(scaled(nominal, outputRate), outputRate).delay, 0);
    assert.equal(timing(scaled(1434560, outputRate), outputRate).delay, 0);
  }
  assert.equal(timing(expected, 32000).delay, 0);
});

test("explicit roll uses the measured remainder alone", () => {
  const timing = localAacTiming(fixture({ roll: true }));
  assert.ok(timing);
  for (const outputRate of [44100, 48000]) {
    assert.equal(timing(scaled(869425, outputRate), outputRate).delay, scaled(962, outputRate));
    assert.equal(timing(scaled(869299, outputRate), outputRate).delay, 0);
  }
});

test("iPhone packet-only decodes can start late or early, without changing ordinary lengths", () => {
  const packets = 703 * 2048;
  for (const editTime of [5058, 7106]) {
    const duration = packets - 126 - editTime;
    const timing = localAacTiming(fixture({ editTime, editMs: Math.round(duration * 1000 / rate) }))!;
    for (const outputRate of [44100, 48000]) {
      const size = scaled(packets - 4224, outputRate);
      assert.deepEqual(timing(size - 1, outputRate), { delay: scaled(5186 - editTime, outputRate) });
      assert.deepEqual(timing(scaled(duration, outputRate), outputRate), { delay: 0 });
      assert.deepEqual(timing(size + 3, outputRate), { delay: 0 });
    }
  }
});

test("recovery removes only the edit container on a fresh copy", () => {
  const file = fixture();
  const timing = localAacTiming(file)!;
  const recovery = timing(703 * 2048 - 5058 - 4224, rate).recovery!;
  const position = Buffer.from(file).indexOf("edts");
  const copy = file.slice(0);
  assert.ok(recovery.prepare(copy));
  const expected = file.slice(0);
  new DataView(expected).setUint32(position, 0x66726565);
  assert.deepEqual(copy, expected);
  assert.equal(recovery.prepare(copy), false, "do not remove the edit twice");
  assert.equal(recovery.prepare(new ArrayBuffer(0)), false);
  assert.equal(recovery.offset, 5058);
  assert.equal(recovery.delay, 128);
  assert.equal(recovery.expectedFrames, 1434686);
});

test("an ambiguous roll needs a second length signature and a waveform match", () => {
  const timing = localAacTiming(fixture({ roll: true }))!;
  for (const [sr, length, retryLength, overlap] of [[44100, 869298, 872320, 2882], [48000, 946174, 949463, 3136]]) {
    const { delay, recovery } = timing(length, sr);
    assert.equal(delay, 0);
    assert.ok(recovery);
    assert.equal(recovery.delay, scaled(-1920, sr));
    const retry = new Float32Array(retryLength);
    const first = new Float32Array(length);
    for (let i = 0; i < sr; i++) retry[overlap + i] = first[i] = Math.sin(i*i*.01);
    assert.equal(sameAacTimeline(first, retry, recovery, sr), true);
    assert.equal(sameAacTimeline(first, retry.subarray(10), recovery, sr), false);
    assert.equal(sameAacTimeline(first.subarray(8), retry, recovery, sr), false);
    first.fill(0);
    assert.equal(sameAacTimeline(first, retry, recovery, sr), false);
  }
});

test("overlapping correctly edited and roll decoder lengths produce no delay", () => {
  const timing = localAacTiming(fixture({ roll: true, lastDelta: 2047, editMs: 19715 }));
  assert.ok(timing);
  const nominal = Math.round(19715 * rate / 1000);
  assert.equal(timing(nominal + 1, rate).delay, 0);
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
