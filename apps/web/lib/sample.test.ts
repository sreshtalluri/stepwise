import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { SAMPLE_ID, lessonIdFromLink, lessonSource } from "./lessons";
import { sampleSteps } from "./sample";
import type { MotionResult } from "./motion";

const source = lessonSource(SAMPLE_ID);
const asset = (path:string) => new URL("../public"+path,import.meta.url);
const doc = JSON.parse(readFileSync(asset(source.docUrl),"utf8")) as MotionResult;

test("the sample plays offline assets and cannot be removed as a cloud job", () => {
  assert.equal(lessonIdFromLink("/lesson/"+SAMPLE_ID),null);
  assert.equal(source.creditUrl,null);
  assert.equal(source.audioUrl,null);
  for (const url of [source.videoUrl,...source.glbUrls(doc)]) {
    assert.ok(url.startsWith("/sample/"));
    assert.ok(statSync(asset(url)).size > 100_000);
  }
});

test("the teaching notes and the animation use the same three complete eights", () => {
  const endS = doc.sample_times_s.at(-1)!;
  assert.equal(doc.proposed_counts?.count_total,24);
  assert.equal(doc.proposed_counts?.count_one_s,0);
  assert.equal(doc.sample_times_s.length,433);
  for (const detail of ["phrase","move","detail"] as const) {
    const plan=sampleSteps(detail,endS);
    assert.equal(plan.length,detail==="move"?12:detail==="detail"?24:6);
    for (const [i,step] of plan.entries()) {
      assert.equal(step.start,i ? plan[i-1].end : 0);
      assert.ok(step.moment! >= step.start && step.moment! < step.end);
    }
    assert.equal(plan.at(-1)?.end,endS);
  }
  assert.deepEqual(doc.persons[0].samples[0],doc.persons[0].samples.at(-1));
});
