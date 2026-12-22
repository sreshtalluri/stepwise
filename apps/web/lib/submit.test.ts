import { test } from "node:test";
import assert from "node:assert/strict";

import { upload as copy } from "./copy";
import { sendDirect } from "./submit";

const big = new File([new Uint8Array(16)], "clip.mp4", { type: "video/mp4" });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A fetch that answers per path and records what was asked. */
function service(answers: Record<string, () => Response>) {
  const asked: { url: string; body?: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    asked.push({ url, body: init?.body });
    return answers[url]();
  }) as typeof fetch;
  return { f, asked };
}

test("a big file goes to R2, then finalize answers like POST /clips", async () => {
  const { f, asked } = service({
    "/api/clips/direct": () => json({ clip_id: "c".repeat(32), upload_url: "https://r2.example/put", max_bytes: 100 }),
    "/api/clips/finalize": () => json({ job_id: "job_x", clip_id: "c".repeat(32) }),
  });
  const puts: string[] = [];
  const res = await sendDirect(big, async (_b, url) => (puts.push(url), new Response(null, { status: 200 })), f);
  assert.ok(res instanceof Response && res.ok);
  assert.deepEqual(puts, ["https://r2.example/put"]);
  assert.deepEqual(asked.map((a) => a.url), ["/api/clips/direct", "/api/clips/finalize"]);
  assert.equal(asked[0].body, JSON.stringify({ bytes: big.size }), "the size is what the PUT is signed for");
  assert.equal(asked[1].body, JSON.stringify({ clip_id: "c".repeat(32) }));
});

test("no R2 (404): the 100 MB limit stands, and nothing is sent", async () => {
  const { f } = service({ "/api/clips/direct": () => new Response("", { status: 404 }) });
  const res = await sendDirect(big, async () => assert.fail("must not upload"), f);
  assert.deepEqual(res, { error: copy.errors.tooLarge, kind: "file" });
});

test("over the service's max, a 429, or a failed PUT never reach finalize", async () => {
  const over = service({ "/api/clips/direct": () => new Response('{"detail":"Clip is too large."}', { status: 413 }) });
  assert.deepEqual(await sendDirect(big, async () => assert.fail("must not upload"), over.f),
    { error: copy.errors.tooLargeDirect, kind: "file" });

  const tiny = service({ "/api/clips/direct": () => json({ clip_id: "c", upload_url: "u", max_bytes: 8 }) });
  assert.deepEqual(await sendDirect(big, async () => assert.fail("must not upload"), tiny.f),
    { error: copy.errors.tooLargeDirect, kind: "file" });

  const limited = service({ "/api/clips/direct": () => json({ detail: { error: { message: "Come back in an hour." } } }, 429) });
  assert.deepEqual(await sendDirect(big, async () => assert.fail("must not upload"), limited.f),
    { error: "Come back in an hour.", kind: "limit" });

  const broken = service({ "/api/clips/direct": () => json({ clip_id: "c", upload_url: "u", max_bytes: 100 }) });
  assert.deepEqual(await sendDirect(big, async () => new Response(null, { status: 403 }), broken.f),
    { error: copy.errors.uploadFailed, kind: "unreachable" });
  assert.equal(broken.asked.length, 1);
});

test("a second song is sent to Stepwise at finalize, never to the signed video URL", async () => {
  const { f, asked } = service({
    "/api/clips/direct": () => json({ clip_id: "c", upload_url: "https://r2.example/put", max_bytes: 100 }),
    "/api/clips/finalize/audio": () => json({ job_id: "job_c" }),
  });
  const audio = new File(["audio"], "song.m4a", { type: "audio/mp4" });
  await sendDirect(big, async (body) => { assert.equal(body, big); return new Response(); }, f,
    { audio, audioOffsetS: -2.4, invite: "test" });
  const body = asked[1].body as FormData;
  assert.equal(body.get("audio"), audio);
  assert.equal(body.get("clip_id"), "c");
  assert.equal(body.get("audio_offset_s"), "-2.4");
});
