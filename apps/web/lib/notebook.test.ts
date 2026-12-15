import assert from "node:assert/strict";
import { test } from "node:test";
import { blankBook, bookKey, editedSteps, noteStep, readBook, stepKey, writeBook } from "./notebook";
import { sections } from "./practicePlan";

test("named and learned moves keep their exact intervals when the suggestions change", () => {
  const early = sections([0, 1, 2, 3, 4], []);
  let book = blankBook();
  book = { ...book, ...noteStep(book, early[1], { title: "  Arm sweep  " }, true) };
  book = { ...book, ...noteStep(book, early[2], { learned: true }, true) };
  const later = sections([0, 0.55, 1.55, 2.55, 3.55, 4.1], []);

  const moves = editedSteps(book, later, [], 4.1);
  assert.deepEqual(moves.map((s) => s.start), [0, 0.55, 1, 2, 3, 3.55]);
  assert.equal(moves[2].title, "Arm sweep");
  assert.deepEqual(moves.filter((s) => book.learned.includes(stepKey(s))), [moves[3]]);
  assert.equal(moves.at(-1)?.end, 4.1);

  const phrases = editedSteps({ ...book, detail: "phrase" }, sections([0, 2, 4.1], []), [], 4.1);
  assert.deepEqual(phrases.map(stepKey), ["0-2000", "2000-4100"]);
  assert.ok(phrases.every((s) => !book.learned.includes(stepKey(s))));

  book = { ...book, ...noteStep(book, moves[2], { title: "" }, true) };
  book = { ...book, ...noteStep(book, moves[3], { learned: false }, true) };
  assert.deepEqual(editedSteps(book, later, [], 4.1), later);
});

test("authored steps survive trimmed suggestions and playback duration refinements", () => {
  const early = sections([0, 1, 2, 3.2], []);
  const book = { ...blankBook(), ...noteStep(blankBook(), early[2], { title: "Finish", learned: true }, true) };
  const trimmed = editedSteps(book, sections([0.4, 1.4, 2.4], []), [], 3.1);
  const finish = trimmed.at(-1)!;
  assert.equal(finish.start, 2);
  assert.equal(finish.end, 3.1);
  assert.equal(finish.title, "Finish");
  assert.ok(book.learned.includes(stepKey(finish)));

  const includeAll = sections([0, 1.4, 2.4, 3.5], []);
  const full = editedSteps({ ...book, intro: true }, includeAll, [], 3.5);
  assert.equal(full[0].start, 0);
  assert.equal(full.find((s) => s.title === "Finish")?.end, 3.2);
  assert.equal(full.at(-1)?.end, 3.5);

  const handEdited = { ...book, cuts: [0, 1, 2, 3.2] };
  const clipped = editedSteps(handEdited, trimmed, [], 3.1).at(-1)!;
  assert.deepEqual(clipped, finish);
});

test("notebook round trips keep dancer keys independent and read existing notes", (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });

  const beat = bookKey("job", null);
  const dancer = bookKey("job", 7);
  assert.equal(readBook(beat), null);
  values.set(beat, JSON.stringify({ detail: "phrase", resume: 3.1, names: { "0-1000": "  Sweep " }, learned: ["0-1000"] }));
  const early = readBook(beat)!;
  assert.equal(early.detail, "phrase");
  assert.equal(early.names["0-1000"], "Sweep");
  assert.equal(readBook(dancer), null);

  assert.ok(writeBook(beat, { ...early, firstLead: 7 }));
  const step = sections([0.8, 2], [])[0];
  const book = { ...blankBook(), ...noteStep(blankBook(), step, { learned: true }, true), resume: 0.8 };
  assert.ok(writeBook(dancer, book));
  assert.deepEqual(readBook(dancer), book);
  assert.deepEqual(readBook(beat), { ...early, firstLead: 7 });
  assert.equal(readBook(bookKey("job", 8)), null);
});
