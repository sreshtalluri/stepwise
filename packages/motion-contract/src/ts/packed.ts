import type { MotionResult, Provenance, Quaternion, Visibility } from "./generated/motion-result.js";

/**
 * Reader for the packed delivery encoding of a MotionResult (written by
 * python/motion_contract/packed.py, which explains why it exists).
 *
 * No Node imports: apps/web runs this in the browser. The rebuilt document has
 * the MotionResult shape every consumer already reads, built cheaply: each
 * joint's `rotation` is a 4-float view into one Float32Array per dancer, and
 * every joint with the same {provenance, visibility} shares one provenance
 * object. Read-only, then: mutate a structuredClone, never the document.
 */
export const PACKED_ENCODING = "stepwise.motion-result.packed/1";

export interface PackedMotionResult {
  encoding: typeof PACKED_ENCODING;
  states: { provenance: Provenance; visibility: Visibility }[];
  /** The MotionResult with every `persons[i].samples` left empty. */
  doc: MotionResult;
  /** Per person: float32 little-endian rotations (n x J x 4) and a state index per joint (n x J), base64. */
  samples: { rotations_f32: string; state_u8: string }[];
}

export function isPacked(doc: unknown): doc is PackedMotionResult {
  return (doc as { encoding?: unknown } | null)?.encoding === PACKED_ENCODING;
}

function bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The MotionResult a packed envelope encodes; any other document unchanged. Throws on a malformed buffer. */
export function unpackMotionResult(doc: MotionResult | PackedMotionResult): MotionResult {
  if (!isPacked(doc)) return doc;
  const { doc: inner, states } = doc;
  const n = inner.sample_times_s.length;
  const j = inner.joint_hierarchy.joints.length;
  const persons = inner.persons.map((person, pi) => {
    const rot = new Float32Array(bytes(doc.samples[pi].rotations_f32).buffer);
    const ids = bytes(doc.samples[pi].state_u8);
    if (rot.length !== n * j * 4 || ids.length !== n * j) {
      throw new Error("packed samples do not match sample_times_s x joint_hierarchy");
    }
    const samples = new Array(n);
    for (let si = 0, k = 0; si < n; si++) {
      const joints = new Array(j);
      for (let ji = 0; ji < j; ji++, k++) {
        const st = states[ids[k]];
        joints[ji] = { rotation: rot.subarray(4 * k, 4 * k + 4) as unknown as Quaternion, provenance: st.provenance, visibility: st.visibility };
      }
      samples[si] = { joints };
    }
    return { ...person, samples };
  });
  return { ...inner, persons: persons as MotionResult["persons"] };
}
