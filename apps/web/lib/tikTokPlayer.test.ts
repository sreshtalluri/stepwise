import assert from "node:assert/strict";
import { test } from "node:test";
import { tikTokPlayer } from "./tikTokPlayer";

const origin = "https://www.tiktok.com";
const envelope = (type: string, value?: unknown) => ({ "x-tiktok-player": true, type, value });

function setup() {
  let clock = 0;
  let ready = 0;
  const errors: boolean[] = [];
  const messages: [unknown, string][] = [];
  const target = { postMessage: (data: unknown, origin: string) => messages.push([data, origin]) };
  const host = Object.assign(new EventTarget(), { performance: { now: () => clock } });
  const frame = {
    contentWindow: target,
    ownerDocument: { defaultView: host },
  } as unknown as HTMLIFrameElement;
  const player = tikTokPlayer(frame, { ready: () => ready++, error: (autoplay) => errors.push(autoplay) });
  const send = (data: unknown, from = origin, source: unknown = target) => {
    host.dispatchEvent(Object.assign(new Event("message"), { origin: from, source, data }));
  };
  const emit = (type: string, value?: unknown) => send(envelope(type, value));
  const sample = (currentTime: number, duration = 20) => emit("onCurrentTime", { currentTime, duration });
  return { player, send, emit, sample, messages, errors, ready: () => ready, advance: (ms: number) => { clock += ms; } };
}

test("only the associated TikTok iframe can update the player", () => {
  const { player, send, emit, sample, ready } = setup();
  send(envelope("onPlayerReady"), "https://tiktok.com");
  send(envelope("onPlayerReady"), origin, {});
  send({ "x-tiktok-player": "true", type: "onPlayerReady" });
  send(JSON.stringify(envelope("onPlayerReady")));
  assert.equal(ready(), 0);

  emit("onPlayerReady");
  emit("onPlayerReady");
  assert.equal(ready(), 1);
  for (const state of [1.5, 8, "1", null]) emit("onStateChange", state);
  assert.equal(player.getPlayerState(), -1);
  for (const time of [-1, NaN, Infinity]) sample(time);
  sample(0, 0);
  assert.equal(player.getDuration(), 0);
  sample(24);
  assert.equal(player.getDuration(), 20);
  assert.equal(player.getCurrentTime(), 20);
});

test("playing time advances between samples and stops at a bounded lead", () => {
  const { player, emit, sample, advance } = setup();
  emit("onStateChange", 1);
  advance(500);
  assert.equal(player.getCurrentTime(), 0);
  sample(0);
  assert.equal(player.getCurrentTime(), 0);
  advance(535);
  assert.equal(player.getCurrentTime(), 0.535);
  advance(300);
  assert.equal(player.getCurrentTime(), 0.65);
  sample(0);
  assert.equal(player.getCurrentTime(), 0.65);

  sample(7);
  advance(100);
  emit("onStateChange", 3);
  advance(600);
  assert.equal(player.getCurrentTime(), 7.1);
  emit("onStateChange", 1);
  sample(19.9);
  advance(200);
  assert.equal(player.getCurrentTime(), 20);
  emit("onStateChange", 0);
  assert.equal(player.getPlayerState(), 0);
});

test("a pause followed by seeks ignores queued playback and preserves paused state", () => {
  const { player, messages, emit, sample, advance } = setup();
  player.playVideo();
  emit("onStateChange", 1);
  sample(8);
  player.pauseVideo();
  player.seekTo(8.1, true);
  sample(8);
  emit("onStateChange", 1);
  assert.equal(player.getPlayerState(), 2);
  assert.equal(player.getCurrentTime(), 8.1);
  emit("onStateChange", 2);
  sample(8.1);
  player.seekTo(1, true);
  sample(8.1);
  advance(350);
  sample(1.4);
  assert.equal(player.getCurrentTime(), 1);
  sample(1.02);
  advance(500);
  assert.equal(player.getCurrentTime(), 1.02);

  const command = (type: string) => [{ "x-tiktok-player": true, type }, origin];
  assert.deepEqual(messages, [
    command("play"),
    command("pause"),
    [envelope("seekTo", 8.1), origin],
    [envelope("seekTo", 1), origin],
  ]);
});

test("a delayed sample confirms a seek followed by playback", () => {
  const { player, emit, sample, advance } = setup();
  emit("onStateChange", 2);
  sample(10);
  player.seekTo(2, true);
  player.playVideo();
  advance(50);
  sample(10);
  emit("onStateChange", 1);
  assert.equal(player.getCurrentTime(), 2);
  advance(480);
  sample(2.52);
  assert.equal(player.getCurrentTime(), 2.52);
  advance(500);
  assert.equal(player.getCurrentTime(), 3.02);
});

test("the first valid time report also signals readiness", () => {
  const { player, emit, sample, ready } = setup();
  sample(0, 0);
  assert.equal(ready(), 0);
  sample(2);
  assert.equal(ready(), 1);
  assert.equal(player.getDuration(), 20);
  assert.equal(player.getCurrentTime(), 2);
  emit("onPlayerReady");
  sample(3);
  assert.equal(ready(), 1);
});

test("ending and unconfirmed seeks reconcile with subsequent player reports", () => {
  const { player, emit, sample, messages, advance } = setup();
  sample(20);
  emit("onStateChange", 0);
  player.seekTo(-1, true);
  assert.deepEqual(messages, [[envelope("seekTo", 0), origin]]);
  assert.equal(player.getPlayerState(), 2);
  emit("onStateChange", 0);
  sample(20);
  assert.equal(player.getPlayerState(), 2);
  assert.equal(player.getCurrentTime(), 0);
  advance(800);
  sample(2);
  assert.equal(player.getCurrentTime(), 2);
  player.seekTo(21, true);
  player.seekTo(Infinity, true);
  assert.deepEqual(messages.at(-1), [envelope("seekTo", 20), origin]);
  assert.equal(messages.length, 2);
});

test("a player can recover after a transient failure or a required native tap", () => {
  const { player, emit, sample, ready } = setup();
  sample(1);
  emit("onPlayerError", { errorCode: 3001, errorType: "PLAYBACK_ERROR" });
  assert.equal(player.getPlayerState(), -1);
  sample(2);
  assert.equal(ready(), 2);
  emit("onError", 3002);
  assert.equal(player.getPlayerState(), 2);
  emit("onStateChange", 1);
  sample(2.1);
  assert.equal(ready(), 2);
  assert.equal(player.getPlayerState(), 1);
  player.destroy();
});

test("only valid player errors are forwarded and cleanup disconnects the adapter", () => {
  const { player, emit, messages, errors, ready } = setup();
  emit("onPlayerError", { errorCode: 3002 });
  emit("onPlayerError", { errorCode: "3002", errorType: "AutoplayError" });
  emit("onError", 1.2);
  assert.deepEqual(errors, []);
  emit("onPlayerError", { errorCode: 3002, errorType: "AutoplayError" });
  emit("onError", 2001);
  assert.deepEqual(errors, [true, false]);

  player.destroy();
  emit("onPlayerReady");
  emit("onError", 3002);
  player.playVideo();
  assert.equal(ready(), 0);
  assert.deepEqual(errors, [true, false]);
  assert.deepEqual(messages, []);
});
