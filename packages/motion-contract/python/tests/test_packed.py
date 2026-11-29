import json
from pathlib import Path

import pytest

from motion_contract import pack_motion_result, unpack_motion_result, validate_motion_result

FIXTURES_DIR = Path(__file__).resolve().parent.parent.parent / "fixtures"


@pytest.mark.parametrize("name", ["good-lesson.json", "two-dancer-lesson.json", "failure-lesson.json"])
def test_packing_is_lossless_and_validates_as_the_document_it_encodes(name):
    doc = json.loads((FIXTURES_DIR / name).read_text())
    packed = json.loads(json.dumps(pack_motion_result(doc)))  # through the wire format
    assert "persons" not in packed  # a reader that predates packing refuses it
    assert unpack_motion_result(packed) == doc
    assert validate_motion_result(packed).valid
    assert len(json.dumps(packed)) < len(json.dumps(doc)) / 3


def test_an_unpacked_document_passes_through_unchanged():
    doc = json.loads((FIXTURES_DIR / "good-lesson.json").read_text())
    assert unpack_motion_result(doc) is doc


def test_a_truncated_buffer_is_refused_not_misread():
    packed = pack_motion_result(json.loads((FIXTURES_DIR / "good-lesson.json").read_text()))
    packed["samples"][0]["state_u8"] = packed["samples"][0]["state_u8"][:8]
    with pytest.raises(ValueError):
        unpack_motion_result(packed)
