import { test } from "node:test";
import assert from "node:assert/strict";
import { countAtTime, type CountGrid } from "../../../packages/navigation/src/core";
import { clock, edges, fromSeconds, shiftedLoop, strideTo, visibleCount } from "./transport";
import { earlyProposal, isDetections } from "./flow";
import { sections, type MotionFrame } from "./practicePlan";

const grid: CountGrid = { countOneS: .24, countTotal: 6, secondsPerCount: .5, beatTimesS: [.24,.74,1.24,1.75,2.34,2.8] };
const near = (a: number, b: number) => assert.ok(Math.abs(a-b) < 1e-6, "expected " + a + " near " + b);

test("the last frame before a loop wrap stays on its final count", () => {
  assert.equal(visibleCount(grid, 1.23, 1, undefined), 3);
  assert.equal(visibleCount(grid, 1.23, 1, 1.24), 2);
  assert.equal(visibleCount(grid, 1.24, .5, 1.24), 2.5);
  assert.equal(visibleCount(grid, 1.48, .5, 1.495), 3);
  assert.equal(visibleCount(grid, 1.48, .5, 1.51), 3.5);
});

test("arbitrary second edges survive a grid correction across a pickup and tempo change", () => {
  for (const [a,b] of [[0,.14],[.71,1.29],[1.25,2.91]]) {
    const input = fromSeconds(grid, a, b);
    const times = edges(grid, input, 3)!;
    near(times[0],a);
    near(times[1],b);
    const updated = { ...grid, countOneS: 2.34 };
    const after = edges(updated, fromSeconds(updated, ...times), 3)!;
    near(after[0],a);
    near(after[1],b);
  }
  assert.equal(edges(grid,fromSeconds(grid, .2,.28),3), null);
  assert.equal(edges(grid,fromSeconds(grid, NaN,.52),3), null);
  assert.equal(edges(grid,fromSeconds(grid, 4,5),3), null);
});

test("subdivision stepping is on the local pulse even when paused between two counts", () => {
  near(strideTo(grid,.24,-1,3),0);
  near(strideTo(grid,0,1,3),.24);
  near(strideTo(grid,.239,1,3),.74);
  near(strideTo(grid,1.238,-1,3),.74);
  near(strideTo(grid,1.24,.5,3),1.495);
  near(strideTo(grid,1.6,-.25,3),1.495);
  near(strideTo(grid,2.85,1,3),3);
  assert.equal(clock(59.999,true),"0:59.99");
  assert.equal(clock(60.01,true),"1:00.01");
});

test("a fractional loop steps by its length without snapping to half counts", () => {
  const input = fromSeconds(grid, .71,1.29);
  const after = shiftedLoop(grid, input, 1, 3);
  near(after.startCount, countAtTime(grid,1.29));
  near(after.endCount-after.startCount,input.endCount-input.startCount);
  const prior = shiftedLoop(grid, input, -8, 3);
  near(edges(grid,prior,3)![0],0);
});

test("early proposals retain the beat map and abstain when certainty was never sent", () => {
  const p = earlyProposal({ bpm: 120, count_one_s: .24, seconds_per_count: .5,
    confidence: .95, beat_times_s: [.24,.74,1.24,1.75,2.34,2.8] },3);
  assert.equal(p?.count_one_confidence,0);
  assert.deepEqual(p?.beat_times_s,grid.beatTimesS);
  assert.equal(earlyProposal(undefined,3),undefined);
  assert.equal(earlyProposal({ bpm: 0,count_one_s: 0,seconds_per_count: 0,confidence: 0 },3),undefined);
});

test("malformed groups cannot make a lessons page crash", () => {
  const d = { dancers: [{id:1, points:[null,null]}], times:[0,.1], fps:10, width:10, height:20 };
  assert.ok(isDetections(d));
  assert.ok(!isDetections({ ...d,routines: [{ lead:1, members:null }] }));
  assert.ok(!isDetections({ ...d,dancers:[null] }));
  assert.ok(!isDetections({ ...d,times:[0] }));
});

test("freeze and movement cues require several clear samples", () => {
  const points: MotionFrame[] = Array.from({length:10},(_,i)=>({
    t:i/10, arms:2, legs:1, upper:0, highHands:false, wideFeet:false, reversal:.2, wristGap:i/4,
  }));
  const [s] = sections([0,1], points);
  assert.equal(s.title,"Arms open");
  assert.ok(s.moment && points.some((f)=>f.t===s.moment));
  const [unclear] = sections([0,1], points.map((p,i)=>i>2 ? { ...p, arms:null } : p));
  assert.equal(unclear.moment,undefined);
  assert.equal(unclear.title,"Follow the counts");
});
