// Timing evidence from the MP4 sample table, before decodeAudioData detaches
// the input. The correction is conditional on the decoded frame count too.
const sourceRate = 44100;
const accessUnit = 2048;
const editRemainder = 962;
const decoderSkip = 4224;
const priming = decoderSkip + editRemainder;
const frameTolerance = 2;

type Box = { type: string; start: number; end: number };

type Correction = {
  // Positive adds silence at the beginning, negative drops extra samples.
  delay: number;
  recovery?: {
    prepare(copy: ArrayBuffer): boolean;
    expectedFrames: number;
    offset: number;
    delay: number;
  };
};
type LocalAacTiming = (decodedFrames: number, outputRate: number) => Correction;

/** Only use a second decode when the overlapping audio agrees at the
 * predicted sample. Compare the first two seconds at a bounded cost. */
export function sameAacTimeline(first: Float32Array, retry: Float32Array,
  recovery: NonNullable<Correction["recovery"]>, rate: number) {
  if (Math.abs(retry.length - recovery.expectedFrames) > frameTolerance) return false;
  // Resampling before or after rounding an edit can move the overlap by one sample.
  return [0, -1, 1].some(delta => matchesAt(first, retry, recovery.offset + delta, rate));
}

function matchesAt(first: Float32Array, retry: Float32Array, offset: number, rate: number) {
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
    const edits = one(track, "edts");
    const list = children(edits);
    if (list.length !== 1) return null;
    const edit = one(list, "elst");
    if (!full(edit, 20) || u32(edit.start + 4) !== 1 || u32(edit.start + 16) !== 0x10000) return null;
    const editTime = view.getInt32(edit.start + 12);
    const nominalFrames = Math.round(u32(edit.start + 8) * sourceRate / 1000);
    if (nominalFrames <= 0 || ![5058, 7106].includes(editTime)) return null;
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
    const packets = sampleCount * accessUnit;
    const earlyFrames = packets - editTime - (hasRoll ? Math.max(0, duration - nominalFrames) : decoderSkip);
    if (earlyFrames <= 0) return null;
    const length = bytes.byteLength;
    return (frames, rate) => {
      const unchanged = { delay: 0 };
      if (!Number.isInteger(frames) || frames <= 0 || (rate !== 44100 && rate !== 48000)) return unchanged;
      const scale = (n: number) => Math.round(n * rate / sourceRate);
      const matches = (n: number) => Math.abs(frames - scale(n)) <= frameTolerance;
      const nominal = Math.abs(frames - scale(nominalFrames)) <= Math.ceil(rate / 1000) + frameTolerance;
      const uneditedDelay = scale(priming - editTime);
      // On iOS some decodes skip codec priming alone and ignore the edit.
      // A 7106-sample edit then leaves 1920 extra samples at the beginning.
      if (!hasRoll && !nominal && matches(packets - decoderSkip)) return { delay: uneditedDelay };

      // macOS can skip both the edit and priming. With a roll group, iOS
      // can return the nominal length while still dropping the first 962
      // samples. For this ambiguous case require *both* a second length
      // signature and a waveform match, leaving ordinary decodes unchanged.
      const ambiguous = hasRoll && matches(nominalFrames);
      if (!ambiguous && (nominal || !matches(earlyFrames))) return unchanged;
      const early = hasRoll ? editRemainder : priming;
      return {
        delay: ambiguous ? 0 : scale(early),
        recovery: {
          expectedFrames: scale(packets - (ambiguous ? decoderSkip : editTime)),
          offset: scale(early - (priming - editTime)),
          delay: uneditedDelay,
          prepare(copy) {
            if (copy.byteLength !== length) return false;
            const header = new DataView(copy);
            if (header.getInt32(edit.start + 12) !== editTime || header.getUint32(edits.start - 4) !== 0x65647473) return false;
            // Mark this single audio edit container as unused on a fresh
            // in-memory copy. All offsets and the original file stay intact.
            header.setUint32(edits.start - 4, 0x66726565); // free
            return true;
          },
        },
      };
    };
  } catch {
    return null;
  }
}
