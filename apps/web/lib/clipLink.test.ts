import { test } from "node:test";
import assert from "node:assert/strict";
import { clipLink, isTikTokPost, tikTokPost } from "./clipLink";

test("normalize a single post from social share sheets, removing trackers and captions", () => {
  assert.equal(clipLink("Try this dance! https://vm.tiktok.com/Abcd123/?_r=1 Hello")?.url,"https://vm.tiktok.com/Abcd123/");
  assert.equal(clipLink("https://www.tiktok.com/@dancer.one/video/123456?user=foo")?.platform,"TikTok");
  assert.equal(clipLink("instagram.com/reel/a_bc-/")?.platform, "Instagram");
  const expected = {platform:"YouTube",url:"https://www.youtube.com/watch?v=12345-a_789",youtube:"12345-a_789"};
  for (const link of ["youtube.com/watch?v=12345-a_789&list=test","https://m.youtube.com/shorts/12345-a_789",
    "https://youtu.be/12345-a_789?t=2", "https://youtube.com/embed/12345-a_789"]) assert.deepEqual(clipLink(link),expected);
});

test("TikTok post IDs keep all digits and never mistake short codes for IDs", async () => {
  const id = "7012345678901234567";
  for (const path of ["@name/video/", "embed/", "share/video/"]) {
    assert.equal(clipLink("https://www.tiktok.com/" + path + id + "?extra=1")?.tiktok, id);
  }
  assert.equal(clipLink("https://vt.tiktok.com/" + id)?.tiktok, undefined);
  assert.equal(isTikTokPost(Number(id)), false);
  assert.equal(isTikTokPost("../" + id), false);
  const abort = AbortSignal.abort();
  assert.equal(await tikTokPost("https://www.tiktok.com/@dance/video/" + id, abort), id);
  assert.equal(await tikTokPost("https://www.tiktok.com.example/embed/" + id, abort), null);
});

test("short links share only the cleaned URL and accept only a TikTok video ID", async (t) => {
  const url = "https://vm.tiktok.com/Abcd123/";
  const id = "7012345678901234567";
  const signal = new AbortController().signal;
  const data = { provider_name: "TikTok", type: "video", embed_product_id: id, html: "<script>ignore()</script>" };
  let response: unknown;
  t.mock.method(globalThis, "fetch", async (target: string, options: RequestInit) => {
    assert.equal(target, "https://www.tiktok.com/oembed?url=" + encodeURIComponent(url));
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.signal, signal);
    return Response.json(response);
  });
  for (response of [null, { ...data, type: "photo" }, { ...data, provider_name: "Fake" },
    { ...data, embed_product_id: Number(id) }, { ...data, embed_product_id: "../" + id }]) {
    assert.equal(await tikTokPost(url, signal), null);
  }
  response = data;
  assert.equal(await tikTokPost("My video " + url + "?sharedBy=someone", signal), id);
});

test("reject lookalike hosts, playlists, credentials, profile links and ambiguity", () => {
  for (const x of ["", "not a video","https://notyoutube.com/watch?v=12345-a_789",
    "https://youtube.com.evil.example/watch?v=12345-a_789","https://tiktok.com/@a",
    "https://x:y@instagram.com/reel/abc/","https://instagram.com/reels/audio/",
    "https://youtube.com/playlist?list=x","https://vt.tiktok.com/a https://vt.tiktok.com/b"]) assert.equal(clipLink(x),null);
});
