// Timing evidence from the MP4 sample table, before decodeAudioData detaches
// the input. The correction is conditional on the decoded frame count too.
const sourceRate = 44100;
const accessUnit = 2048;
const editRemainder = 962;
const decoderSkip = 4224;
const frameTolerance = 2;

type Box = { type: string; start: number; end: number };

export type LocalAacTiming = {
  delaySamples(decodedFrames: number, outputRate: number): number;
  restoreStart(copy: ArrayBuffer, outputRate: number): number;
};

/** Only use a second decode when the overlapping audio agrees at the
 * predicted sample. Compare the first two seconds at a bounded cost. */
export function sameAacTimeline(first: Float32Array, retry: Float32Array, offset: number, rate: number) {
  if (offset <= 0 || retry.length < first.length) return false;
  const length = Math.min(2 * rate, first.length, retry.length - offset);
  let left = 0, right = 0, both = 0;
  for (let i = 0; i < length; i += 4) {
    const x = first[i], y = retry[i + offset];
    left += x*x;
    right += y*y;
    both += x*y;
  }
  return left > 1e-6 && both > .98 * Math.sqrt(left * right);
}

export function localAacTiming(bytes: ArrayBuffer): LocalAacTiming | null {
  try {
    const view = new DataView(bytes);
    const u32 = (offset: number) => view.getUint32(offset);
    const u16 = (offset: number) => view.getUint16(offset);
    let count = 0;
    function boxes(start: number, end: number): Box[] {
      const result: Box[] = [];
      while (start < end) {
        if (++count > 4096 || end - start < 8) throw new Error("Invalid MP4 boxes");
        const size = u32(start);
        // Only ordinary 32-bit boxes are supported by this detector.
        if (size < 8 || size > end - start) throw new Error("Invalid MP4 size");
        const type = String.fromCharCode(...Array.from({ length: 4 }, (_, i) => view.getUint8(start + 4 + i)));
        result.push({ type, start: start + 8, end: start + size });
        start += size;
      }
      return result;
    }
    const children = (box: Box) => boxes(box.start, box.end);
    function one(list: Box[], type: string): Box {
      const matches = list.filter((box) => box.type === type);
      if (matches.length !== 1) throw new Error("Unexpected MP4 box count");
      return matches[0];
    }
    function full(box: Box, length: number, version = 0): boolean {
      return box.end - box.start === length && u32(box.start) === version * 0x1000000;
    }

    const top = boxes(0, view.byteLength);
    if (top.some((box) => box.type === "moof")) return null;
    const movie = children(one(top, "moov"));
    if (movie.some((box) => box.type === "mvex")) return null;
    const mvhd = one(movie, "mvhd");
    if (!full(mvhd, 100) || u32(mvhd.start + 12) !== 1000) return null;

    const audioTracks = movie.filter((box) => box.type === "trak").map((box) => {
      const track = children(box);
      const media = children(one(track, "mdia"));
      const handler = one(media, "hdlr");
      if (handler.end - handler.start < 24 || u32(handler.start) !== 0) throw new Error("Invalid media handler");
      return { track, media, audio: u32(handler.start + 8) === 0x736f756e }; // soun
    }).filter(({ audio }) => audio);
    if (audioTracks.length !== 1) return null;
    const { track, media } = audioTracks[0];
    const mdhd = one(media, "mdhd");
    if (!full(mdhd, 24) || u32(mdhd.start + 12) !== sourceRate) return null;
    const duration = u32(mdhd.start + 16);
    const edit = one(children(one(track, "edts")), "elst");
    if (!full(edit, 20) || u32(edit.start + 4) !== 1 || u32(edit.start + 16) !== 0x10000) return null;
    const editTime = view.getInt32(edit.start + 12);
    const nominalFrames = Math.round(u32(edit.start + 8) * sourceRate / 1000);
    if (nominalFrames <= 0 || editTime <= 0 || editTime % accessUnit !== editRemainder) return null;
    // The movie timescale rounds the audio edit to milliseconds.
    if (Math.abs(nominalFrames - duration) > Math.ceil(sourceRate / 1000)) return null;

    const table = children(one(children(one(media, "minf")), "stbl"));
    if (table.some((box) => !["stsd", "stts", "stsc", "stsz", "stco", "sgpd", "sbgp"].includes(box.type))) return null;
    const stsd = one(table, "stsd");
    if (stsd.end - stsd.start < 8 || u32(stsd.start) !== 0 || u32(stsd.start + 4) !== 1) return null;
    const entries = boxes(stsd.start + 8, stsd.end);
    if (entries.length !== 1) return null;
    const entry = one(entries, "mp4a");
    if (entry.end - entry.start < 28 || u16(entry.start + 6) !== 1 || u16(entry.start + 8) !== 0 ||
        u16(entry.start + 16) !== 2 || u16(entry.start + 18) !== 16 ||
        u32(entry.start + 24) !== sourceRate * 65536) return null;
    const esds = one(boxes(entry.start + 28, entry.end), "esds");
    // Both measured HE-AAC configurations use this descriptor structure:
    // ES_Descriptor, MPEG-4 audio DecoderConfig, four-byte AudioSpecificConfig,
    // then SLConfig. The bitrate and ES identifier are allowed to vary.
    if (!full(esds, 45)) return null;
    const e = esds.start;
    if (u32(e + 4) !== 0x03808080 || view.getUint8(e + 8) !== 36 || view.getUint8(e + 11) !== 0 ||
        u32(e + 12) !== 0x04808080 || u32(e + 16) !== 0x16401500 ||
        u32(e + 30) !== 0x05808080 || view.getUint8(e + 34) !== 4 ||
        u32(e + 39) !== 0x06808080 || u16(e + 43) !== 0x0102) return null;
    const config = u32(e + 35);
    if (config !== 0x2b920800 && config !== 0xeb8a0800) return null;

    const stsz = one(table, "stsz");
    if (stsz.end - stsz.start < 12 || u32(stsz.start) !== 0 || u32(stsz.start + 4) !== 0) return null;
    const sampleCount = u32(stsz.start + 8);
    if (sampleCount < 2 || stsz.end - stsz.start !== 12 + sampleCount * 4) return null;
    const stts = one(table, "stts");
    if (!full(stts, 24) || u32(stts.start + 4) !== 2 || u32(stts.start + 8) !== sampleCount - 1 ||
        u32(stts.start + 12) !== accessUnit || u32(stts.start + 16) !== 1) return null;
    const lastDelta = u32(stts.start + 20);
    if (lastDelta <= 0 || lastDelta >= accessUnit || (sampleCount - 1) * accessUnit + lastDelta - editTime !== duration) return null;

    // The explicit roll case had one shared -1 recovery entry. Unknown sample
    // grouping metadata is insufficient to predict decoder behaviour.
    const groups = table.filter((box) => box.type === "sgpd" || box.type === "sbgp");
    const hasRoll = groups.length !== 0;
    if (hasRoll) {
      const sgpd = one(groups, "sgpd");
      const sbgp = one(groups, "sbgp");
      if (!full(sgpd, 18, 1) || u32(sgpd.start + 4) !== 0x726f6c6c ||
          u32(sgpd.start + 8) !== 2 || u32(sgpd.start + 12) !== 1 || u16(sgpd.start + 16) !== 0xffff ||
          !full(sbgp, 20) || u32(sbgp.start + 4) !== 0x726f6c6c || u32(sbgp.start + 8) !== 1 ||
          u32(sbgp.start + 12) !== sampleCount || u32(sbgp.start + 16) !== 1) return null;
    }
    const expectedFrames = sampleCount * accessUnit - editTime - (hasRoll ? Math.max(0, duration - nominalFrames) : decoderSkip);
    const delay = editRemainder + (hasRoll ? 0 : decoderSkip);
    if (expectedFrames <= 0) return null;
    const length = bytes.byteLength;
    const position = edit.start + 12;
    return {
      delaySamples(decodedFrames, outputRate) {
        if (!Number.isInteger(decodedFrames) || decodedFrames <= 0 || (outputRate !== 44100 && outputRate !== 48000)) return 0;
        const scale = outputRate / sourceRate;
        // Correctly edited PCM can differ from the nominal length by a movie
        // tick. Prefer it whenever the two signatures would be ambiguous.
        if (Math.abs(decodedFrames - Math.round(nominalFrames * scale)) <= Math.ceil(outputRate / 1000) + frameTolerance) return 0;
        if (Math.abs(decodedFrames - Math.round(expectedFrames * scale)) > frameTolerance) return 0;
        return Math.round(delay * scale);
      },
      // On a *fresh copy* reduce the one audio edit by the amount already
      // skipped by this decoder. Never modify the selected File or video.
      restoreStart(copy, outputRate) {
        if (copy.byteLength !== length || (outputRate !== 44100 && outputRate !== 48000)) return 0;
        const header = new DataView(copy);
        if (header.getInt32(position) !== editTime) return 0;
        const extra = Math.min(editTime, delay);
        header.setInt32(position, editTime - extra);
        return Math.round(extra * outputRate / sourceRate);
      },
    };
  } catch {
    return null;
  }
}
