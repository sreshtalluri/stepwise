import assert from "node:assert/strict";
import { test } from "node:test";
import { countAtTime, normalizeStructure, timeOfCount, type CountGrid } from "../../../packages/navigation/src/core";
import { beatLabel, dragBeats, eightWindows, loopReadout, moveEdge, nudgeBeat, suggestedEight, windowAtTime, type LoopRange } from "./beatLoop";
import { edges, fromSeconds, MIN_LOOP_S } from "./transport";

const song = { countOneS: 0, secondsPerCount: .6, countTotal: 24 };
const near = (a: number, b: number) => assert.ok(Math.abs(a-b) < .00001, a + " differs from " + b);
function same(range: LoopRange, a: number, b: number) {
  near(range[0], a);
  near(range[1], b);
}

test("1 to the next 1 plays exactly eight beats and does not create a phantom last eight", () => {
  const windows = eightWindows(song, 14.4);
  assert.equal(windows.length, 3);
  assert.deepEqual(windows.map(w => w.number), [1,2,3]);
  assert.ok(windows.every(w => w.full));
  assert.equal(windowAtTime(windows, 4.8), 1);
  assert.equal(windowAtTime(windows, 14.4), 2);
  const range = suggestedEight(windows, 7.3)!;
  same(range, 4.8, 9.6);
  assert.deepEqual(fromSeconds(song, ...range), { startCount: 9, endCount: 16 });
  assert.equal(loopReadout(song, range, 14.4).text, "1 → 1 · 8 beats");
  const last = eightWindows(song, 14.399999).at(-1)!;
  assert.ok(last.full);
  assert.equal(loopReadout(song, last.range, 14.399999).text, "1 → 1 · 8 beats");
  assert.equal(last.range[1], 14.399999);
});

test("a 7, 8 pickup offers the first full eight and keeps the partial intro selectable", () => {
  const { grid } = normalizeStructure({ grid: { ...song, countOneS: 1.1, secondsPerCount: .5 }, parts: [] }, 10.37);
  const windows = eightWindows(grid, 10.37);
  assert.deepEqual(windows.map(w => [w.number,w.full]), [[0,false],[1,true],[2,true],[3,false]]);
  same(windows[0].range, 0, 1.1);
  same(suggestedEight(windows, .1)!, 1.1, 5.1);
  same(suggestedEight(windows, 10.3)!, 9.1, 10.37);
  assert.equal(beatLabel(grid, 10.37, 10.37), "End");
  assert.equal(beatLabel(grid, .1, 10.37), "7");
  assert.equal(beatLabel(grid, .85, 10.37), "8&");
  assert.equal(beatLabel(grid, 0, 10.37), "Start");
  assert.equal(beatLabel(grid, .13, 10.37), "≈7");
});

test("a short clip and a partial last beat remain selectable without pretending there is another 1", () => {
  const partial = eightWindows({ ...song, countOneS: -.6 }, 2.36);
  assert.deepEqual(partial, [{ number: 0, range: [0,2.36], full:false }]);
  assert.equal(suggestedEight([], .02), undefined);
  assert.equal(eightWindows(song, .10).length, 0);
  assert.equal(eightWindows(song, 4.84).length, 1);
  assert.equal(eightWindows(song, 4.76)[0].full, false);
  const early = eightWindows({ ...song, countOneS: -.015 }, 5);
  assert.equal(early[0].full,true);
  same(early[0].range, 0, 4.785);
});

test("dragging and nudging follow measured beats as the music changes tempo", () => {
  const times = [.1,.6,1.05,1.55,2,2.65,3.2,3.72,4.3,4.98,5.65,6.2,6.8];
  const grid = { ...song, beatTimesS: times, countOneS: .1 };
  const range = suggestedEight(eightWindows(grid,6.82),2.5)!;
  same(range, .1,4.3);
  assert.equal(loopReadout(grid,range,6.82).text, "1 → 1 · 8 beats");
  const next = dragBeats(grid, range, 3.77, 1.08, 6.82);
  same(next, 1.05,3.72);
  assert.equal(loopReadout(grid,next,6.82).text, "3 → 8 · 5 beats");
  same(nudgeBeat(grid, next, 1, 1,6.82), 1.05,4.3);
  same(nudgeBeat(grid, next, 0, -.5,6.82), .825,3.72);
  same(dragBeats(grid, next, .1,4.3,6.82), .1,4.3);
  same(dragBeats(grid, next, 1.55,1.55,6.82), 1.55,3.72);
});

test("one edge can be changed while the other stays at an exact time", () => {
  const free: LoopRange = [1.17,3.15];
  same(moveEdge(song,free,0,.72,12),.6,3.15);
  same(moveEdge(song,free,1,4.4,12,.5),1.17,4.5);
  same(moveEdge(song,free,1,4.4,12,0),1.17,4.4);
  same(moveEdge(song,free,0,10,12),3,3.15);
  same(moveEdge(song,free,1,-1,12),1.17,1.8);
  same(nudgeBeat(song,free,0,1,12),1.2,3.15);
  same(nudgeBeat(song,free,1,-1,12),1.17,3);
  const short: LoopRange = [0,.6];
  assert.equal(nudgeBeat(song, short, 0, 1, 12), short);
  assert.equal(nudgeBeat(song, short, 0, -1, 12), short);
});

test("all handles and windows stay playable on short, uneven and three-minute clips", () => {
  for (const end of [.14, .54, 1.03, 4.65, 14.4, 180]) {
    for (const period of [.19,.5,.81,1.63]) {
      const input: CountGrid = { countOneS: period * 5.4, secondsPerCount: period, countTotal: 1 };
      const {grid} = normalizeStructure({ grid: input, parts: [] }, end);
      const windows = eightWindows(grid,end);
      for (const { range,full } of windows) {
        if (full) near(countAtTime(grid,range[1])-countAtTime(grid,range[0]),8);
        for (const i of [0,1] as const) {
          for (const position of [-2,0,range[i],timeOfCount(grid,1),end/2,end,end+2]) {
            const r = moveEdge(grid,range,i,position,end);
            assert.ok(r[0]>=0 && r[1]<=end && r[1]-r[0]>=MIN_LOOP_S-1e-6);
            assert.equal(r[1-i],range[1-i]);
            const edgesS = edges(grid,fromSeconds(grid,...r),end)!;
            same(edgesS,...r);
          }
        }
      }
    }
  }
});
