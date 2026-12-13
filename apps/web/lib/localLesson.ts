/** Ephemeral browser handoff. Route changes may reuse it. A page reload
 * intentionally requires picking the file again. No media in web storage. */
export interface LocalInput {
  video: File;
  song?: File;
  offset: number;
}
let next: LocalInput | null = null;
export function setLocalInput(input: LocalInput | null) { next = input; }
export function localInput() { return next; }

/** Match the server. A positive offset delays a song, a negative one
 * skips its intro. Pad with silence so a loop crossing the end stays timed. */
export function alignSong(track: Float32Array, sampleRate: number, duration: number, offset: number) {
  const at = Math.round(offset*sampleRate);
  const length = Math.round(duration*sampleRate);
  if (!Number.isFinite(at) || at >= length || -at >= track.length) throw new RangeError("No audio in this section");
  const out = new Float32Array(length);
  const start = Math.max(0,-at), dest = Math.max(0,at);
  out.set(track.subarray(start,start+length-dest), dest);
  return out;
}
