"""The packed delivery encoding of a MotionResult, for long clips.

A MotionResult spells out every joint of every sample as a JSON object, about
0.27 MB per dancer-second: 150 MB for 3 dancers x 180 s, one `res.json()` that
an iPhone's tab does not survive. Packed, the same document is one small JSON
envelope whose per-sample joints are a float32 rotation buffer plus a one-byte
index into a table of the distinct {provenance, visibility} pairs.

It is an *encoding*, not a contract change: the MotionResult schema is
untouched, nothing validates a packed document directly, and
`unpack_motion_result(pack_motion_result(doc)) == doc` exactly (rotations are
rounded to 6 decimals by the builder; float32 holds them to 6e-8, so rounding
back recovers the same double). The envelope has no top-level `persons`, so a
consumer that predates it refuses it instead of reading a lesson with no
samples (apps/web lib/lessonDoc.ts' shallow guard).

The TypeScript reader is packages/motion-contract/src/ts/packed.ts.
"""
from __future__ import annotations

import base64
import copy
import sys
from array import array
from typing import Any

# float32 little-endian on the wire; array("f") is native-endian.
assert sys.byteorder == "little", "packed MotionResult assumes a little-endian host"

ENCODING = "stepwise.motion-result.packed/1"
JOINT_KEYS = ("rotation", "provenance", "visibility")


def is_packed(doc: dict[str, Any]) -> bool:
    return doc.get("encoding") == ENCODING


def pack_motion_result(doc: dict[str, Any]) -> dict[str, Any]:
    states: list[dict] = []
    index: dict[tuple, int] = {}
    persons = []
    for person in doc["persons"]:
        rot, ids = array("f"), bytearray()
        for s in person["samples"]:
            for j in s["joints"]:
                if tuple(j) != JOINT_KEYS:
                    raise ValueError(f"joint sample keys {tuple(j)} are not {JOINT_KEYS}: cannot pack losslessly")
                p = j["provenance"]
                key = (p["observed"], p["interpolated"], p["suppressed"], j["visibility"])
                if key not in index:
                    if len(states) == 256:
                        raise ValueError("more than 256 distinct joint states")
                    index[key] = len(states)
                    states.append({"provenance": p, "visibility": j["visibility"]})
                rot.extend(j["rotation"])
                ids.append(index[key])
        persons.append({"rotations_f32": base64.b64encode(rot.tobytes()).decode(),
                        "state_u8": base64.b64encode(bytes(ids)).decode()})
    # `samples: []` keeps the key's place, so unpacking restores the same bytes.
    bare = dict(doc, persons=[dict(p, samples=[]) for p in doc["persons"]])
    return {"encoding": ENCODING, "states": copy.deepcopy(states), "doc": bare, "samples": persons}


def unpack_motion_result(doc: dict[str, Any]) -> dict[str, Any]:
    """The MotionResult a packed envelope encodes; any other document unchanged."""
    if not is_packed(doc):
        return doc
    inner = doc["doc"]
    n, j = len(inner["sample_times_s"]), len(inner["joint_hierarchy"]["joints"])
    states = doc["states"]
    persons = []
    for person, packed in zip(inner["persons"], doc["samples"]):
        rot = array("f", base64.b64decode(packed["rotations_f32"]))
        ids = base64.b64decode(packed["state_u8"])
        if len(rot) != n * j * 4 or len(ids) != n * j:
            raise ValueError("packed samples do not match sample_times_s x joint_hierarchy")
        rot = [round(v, 6) for v in rot]
        samples = [{"joints": [{"rotation": rot[4 * k:4 * k + 4],
                                "provenance": dict(states[ids[k]]["provenance"]),
                                "visibility": states[ids[k]]["visibility"]}
                               for k in range(si * j, si * j + j)]}
                   for si in range(n)]
        persons.append(dict(person, samples=samples))
    return dict(inner, persons=persons)
