import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PACKED_ENCODING, unpackMotionResult, type PackedMotionResult } from "../../src/ts/packed.js";

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const load = (name: string) => JSON.parse(readFileSync(path.join(root, "fixtures", name), "utf-8"));

/** The same packing python/motion_contract/packed.py does, for the fixture. */
function pack(doc: any): PackedMotionResult {
  const states: any[] = [];
  const index = new Map<string, number>();
  const samples = doc.persons.map((p: any) => {
    const rot: number[] = [];
    const ids: number[] = [];
    for (const s of p.samples)
      for (const j of s.joints) {
        const key = JSON.stringify([j.provenance, j.visibility]);
        if (!index.has(key)) index.set(key, states.push({ provenance: j.provenance, visibility: j.visibility }) - 1);
        rot.push(...j.rotation);
        ids.push(index.get(key)!);
      }
    return {
      rotations_f32: Buffer.from(new Float32Array(rot).buffer).toString("base64"),
      state_u8: Buffer.from(Uint8Array.from(ids)).toString("base64"),
    };
  });
  return { encoding: PACKED_ENCODING, states, doc: { ...doc, persons: doc.persons.map((p: any) => ({ ...p, samples: [] })) }, samples };
}

test("a packed document unpacks to the MotionResult it encodes", () => {
  const doc = load("two-dancer-lesson.json");
  const out = unpackMotionResult(JSON.parse(JSON.stringify(pack(doc))));
  assert.equal(out.persons.length, doc.persons.length);
  out.persons.forEach((p, pi) => {
    assert.deepEqual({ ...p, samples: [] }, { ...doc.persons[pi], samples: [] });
    p.samples.forEach((s, si) =>
      s.joints.forEach((j, ji) => {
        const want = doc.persons[pi].samples[si].joints[ji];
        assert.deepEqual([j.provenance, j.visibility], [want.provenance, want.visibility]);
        [...j.rotation].forEach((v, k) => assert.ok(Math.abs(v - want.rotation[k]) < 1e-6));
      }),
    );
  });
});

test("an unpacked document passes through; a truncated buffer throws", () => {
  const doc = load("good-lesson.json");
  assert.equal(unpackMotionResult(doc), doc);
  const packed = pack(doc);
  packed.samples[0].state_u8 = packed.samples[0].state_u8.slice(0, 8);
  assert.throws(() => unpackMotionResult(packed));
});
