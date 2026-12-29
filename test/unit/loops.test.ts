import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loopsAround,
  moveStep,
  nextAfter,
  pairs,
  removeStep,
  replaceStep,
} from "../../src/core/loops.ts";
import type { Step } from "../../src/core/model.ts";

/** `[` is a loop, `]` an end, and any other letter a step with that id. */
const steps = (text: string): Step[] =>
  [...text].map((char, i): Step => {
    if (char === "[")
      return { id: `l${i}`, type: "loop", over: "count", times: 2 };
    if (char === "]") return { id: `e${i}`, type: "end" };
    return { id: char, type: "wait", ms: 1 };
  });
const shape = (list: Step[] | undefined) =>
  list
    ?.map((s) => (s.type === "loop" ? "[" : s.type === "end" ? "]" : s.id))
    .join("");

test("loops pair up with their ends", () => {
  assert.deepEqual(
    [...(pairs(steps("a[b[c]]")) ?? [])],
    [
      [3, 5],
      [1, 6],
    ],
  );
  assert.equal(pairs(steps("[a")), undefined);
  assert.equal(pairs(steps("a]")), undefined);
  assert.deepEqual(loopsAround(steps("a[b[c]d]"), 4), [1, 3]);
  assert.deepEqual(loopsAround(steps("a[b[c]d]"), 3), [1]);
  assert.equal(nextAfter(steps("a[b]c"), 1), 4);
  assert.equal(nextAfter(steps("a[b]c"), 2), 3);
});

test("moving goes into and out of loops, and never breaks one", () => {
  const list = steps("a[b]");
  assert.equal(shape(moveStep(list, 0, 1)), "[ab]");
  assert.equal(shape(moveStep(list, 2, 1)), "a[]b");
  assert.equal(moveStep(steps("[]"), 0, 1), undefined);
  assert.equal(moveStep(list, 0, -1), undefined);
  assert.equal(moveStep(list, 3, 1), undefined);
});

test("removing a loop keeps its steps, changing the type keeps the pair", () => {
  assert.equal(shape(removeStep(steps("a[b[c]]"), 1)), "ab[c]");
  assert.equal(shape(removeStep(steps("a[b]"), 0)), "[b]");
  const loop: Step = { id: "a", type: "loop", over: "count", times: 1 };
  assert.equal(shape(replaceStep(steps("ab"), loop, "z")), "[]b");
  const wait: Step = { id: "l0", type: "wait", ms: 1 };
  assert.deepEqual(
    replaceStep(steps("[b]c"), wait, "z").map((s) => s.id),
    ["l0", "b", "c"],
  );
});
