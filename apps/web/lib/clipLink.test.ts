import { test } from "node:test";
import assert from "node:assert/strict";
import { clipLink } from "./clipLink";

test("normalize a single post from social share sheets, removing trackers and captions", () => {
  assert.equal(clipLink("Try this dance! https://vm.tiktok.com/Abcd123/?_r=1 Hello")?.url,"https://vm.tiktok.com/Abcd123/");
  assert.equal(clipLink("https://www.tiktok.com/@dancer.one/video/123456?user=foo")?.platform,"TikTok");
  assert.equal(clipLink("instagram.com/reel/a_bc-/")?.platform, "Instagram");
  const expected = {platform:"YouTube",url:"https://www.youtube.com/watch?v=12345-a_789",youtube:"12345-a_789"};
  for (const link of ["youtube.com/watch?v=12345-a_789&list=test","https://m.youtube.com/shorts/12345-a_789",
    "https://youtu.be/12345-a_789?t=2", "https://youtube.com/embed/12345-a_789"]) assert.deepEqual(clipLink(link),expected);
});

test("reject lookalike hosts, playlists, credentials, profile links and ambiguity", () => {
  for (const x of ["", "not a video","https://notyoutube.com/watch?v=12345-a_789",
    "https://youtube.com.evil.example/watch?v=12345-a_789","https://tiktok.com/@a",
    "https://x:y@instagram.com/reel/abc/","https://instagram.com/reels/audio/",
    "https://youtube.com/playlist?list=x","https://vt.tiktok.com/a https://vt.tiktok.com/b"]) assert.equal(clipLink(x),null);
});
