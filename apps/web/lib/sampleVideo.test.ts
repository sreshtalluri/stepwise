import assert from "node:assert/strict";
import test from "node:test";
import { SAMPLE_FILM, sampleResponse } from "./sampleVideo";

function fetchSample(headers: Record<string, string> = {}, method = "GET") {
  const request = new Request("https://example.org" + SAMPLE_FILM, { method, headers });
  return sampleResponse(request, {
    async fetch(inner) {
      assert.equal(inner.headers.get("range"), null);
      assert.equal(inner.method, method);
      return new Response(method === "HEAD" ? null : "0123456789", { headers: {
        "content-type": "video/mp4", "content-length": "10", "etag": '"original"',
      } });
    }
  });
}

test("Safari's probe and later seeks receive the requested bytes", async () => {
  for (const [range, expected, span] of [
    ["bytes=0-1", "01", "0-1"], ["bytes=2-4", "234", "2-4"],
    ["bytes=7-60", "789", "7-9"], ["bytes=7-", "789", "7-9"],
    ["bytes=-4", "6789", "6-9"], ["bytes=-400", "0123456789", "0-9"]
  ]) {
    const result = await fetchSample({ range });
    assert.equal(result.status, 206);
    assert.equal(result.headers.get("accept-ranges"), "bytes");
    assert.equal(result.headers.get("content-length"), String(expected.length));
    assert.equal(result.headers.get("content-type"), "video/mp4");
    assert.equal(result.headers.get("content-range"), "bytes " + span + "/10");
    assert.equal(await result.text(), expected);
  }
});

test("invalid, stale, HEAD and whole-file sample requests", async () => {
  for (const range of ["bytes=10-20", "bytes=-0", "bytes=8-2"]) {
    const rejected = await fetchSample({ range });
    assert.equal(rejected.status, 416);
    assert.equal(rejected.headers.get("content-range"), "bytes */10");
  }
  for (const headers of [{}, {range: "bytes=1-2","if-range": '"old"'}, {range:"bytes=0-2,5-7"}]) {
    const result=await fetchSample(headers as Record<string,string>);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), "0123456789");
  }
  const head = await fetchSample({ range: "bytes=0-1" }, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "10");
  assert.equal((await head.arrayBuffer()).byteLength, 0);
});
