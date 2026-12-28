import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FormatError,
  fromFile,
  parseSchedule,
  parseStep,
  parseWorkflow,
  sitesOf,
  toFile,
} from "../../src/core/model.ts";

const target = { selectors: [{ kind: "css", value: "#a" }] };
const steps = [
  { id: "1", type: "open", url: "https://example.com/{{page}}" },
  { id: "2", type: "click", target, optional: true, timeoutMs: 50 },
  { id: "3", type: "dblclick", target: { ...target, first: true } },
  { id: "4", type: "type", target, value: "x", note: "name" },
  { id: "5", type: "select", target, options: ["a"] },
  { id: "6", type: "check", target, checked: false },
  { id: "7", type: "press", key: " " },
  {
    id: "8",
    type: "extract",
    target,
    column: "c",
    from: "attribute",
    attribute: "href",
    all: true,
  },
  { id: "9", type: "wait", ms: 5 },
  {
    id: "10",
    type: "waitFor",
    target: { ...target, frames: [target.selectors] },
    state: "hidden",
  },
  { id: "11", type: "scroll" },
  { id: "12", type: "tab", index: 1 },
  { id: "13", type: "loop", name: "n", over: "count", times: 3, from: 0 },
  { id: "14", type: "loop", over: "elements", target, max: 9, optional: true },
  { id: "15", type: "click", target: { ...target, within: "14" } },
  { id: "16", type: "end" },
  {
    id: "17",
    type: "loop",
    over: "rows",
    table: { columns: ["a", "b"], rows: [["1", "2"]] },
  },
  { id: "18", type: "end" },
  { id: "19", type: "end" },
  { id: "20", type: "open", url: "https://example.com/", newTab: true },
  { id: "21", type: "tab", url: "https://example.com/*" },
  { id: "22", type: "tab", title: "Order {{n}}" },
  { id: "23", type: "close" },
  { id: "24", type: "close", index: 0 },
  { id: "25", type: "close", url: "*" },
  { id: "26", type: "scroll", target },
  { id: "27", type: "scroll", to: { x: 0, y: 900 } },
  { id: "28", type: "scroll", target, by: { x: 5, y: -900 } },
];

test("every step type survives a round trip through a file", () => {
  const workflow = parseWorkflow({
    name: " Shop ",
    steps,
    inputs: [
      { name: "page", value: "1" },
      { name: "pin", value: "1234", secret: true },
    ],
    schedule: { kind: "interval", minutes: 5 },
  });
  const text = toFile([workflow]);
  assert.ok(!text.includes("1234"));
  const [back] = fromFile(JSON.parse(text));
  assert.ok(back);
  assert.deepEqual(back.steps, steps);
  assert.equal(back.name, "Shop");
  assert.deepEqual(back.inputs, [
    { name: "page", value: "1" },
    { name: "pin", secret: true },
  ]);
  assert.equal(back.schedule, undefined);
  assert.notEqual(back.id, workflow.id);
});

test("unknown fields are dropped", () => {
  const step = parseStep({ id: "1", type: "wait", ms: 1, script: "alert(1)" });
  assert.deepEqual(step, { id: "1", type: "wait", ms: 1 });
});

test("wrong input is refused with its place", () => {
  const bad: [unknown, RegExp][] = [
    [{ type: "open", url: "javascript:alert(1)" }, /url: must start with http/],
    [{ type: "open", url: "file:///etc/passwd" }, /must start with http/],
    [{ type: "script", code: "1" }, /unknown step type "script"/],
    [
      { type: "click", target: { selectors: [] } },
      /needs at least one selector/,
    ],
    [
      { type: "click", target: { selectors: [{ kind: "js", value: "a" }] } },
      /kind must be/,
    ],
    [
      {
        type: "click",
        target: { selectors: [{ kind: "text", value: "a", tag: "a,b" }] },
      },
      /not a tag name/,
    ],
    [{ type: "wait", ms: -1 }, /whole number/],
    [{ type: "extract", target, from: "text", column: "{{x}}" }, /braces/],
    [
      { type: "extract", target, from: "attribute", column: "x" },
      /attribute: must be text/,
    ],
    ["click", /must be an object/],
    [{ type: "loop" }, /over: must be count, elements or rows/],
    [{ type: "loop", over: "count", times: 0 }, /whole number from 1 to 10000/],
    [{ type: "loop", over: "count", times: 10_001 }, /from 1 to 10000/],
    [
      { type: "loop", over: "elements", target, max: 10_001 },
      /max: must be a whole number/,
    ],
    [
      {
        type: "loop",
        over: "rows",
        table: { columns: ["a"], rows: [["1", "2"]] },
      },
      /rows\[0\]: must have 1 cells/,
    ],
    [
      {
        type: "loop",
        over: "rows",
        table: {
          columns: ["a"],
          rows: [["x".repeat(99_999)]].concat(
            Array(10).fill(["x".repeat(99_999)]),
          ),
        },
      },
      /more than 1000000 characters/,
    ],
    [
      {
        type: "click",
        target: { ...target, within: "l", frames: [target.selectors] },
      },
      /iframe inside the element/,
    ],
  ];
  for (const [value, message] of bad)
    assert.throws(
      () => parseStep(value),
      (error: Error) => {
        assert.ok(error instanceof FormatError);
        assert.match(error.message, message);
        return true;
      },
    );
  assert.throws(
    () => parseWorkflow({ name: "x", steps: [steps[0], steps[0]] }),
    /same id/,
  );
  for (const types of [["loop"], ["end"], ["end", "loop"]])
    assert.throws(
      () =>
        parseWorkflow({
          name: "x",
          steps: types.map((type) => ({ type, over: "count", times: 1 })),
        }),
      /a loop has no end/,
    );
  assert.throws(
    () => fromFile({ format: "tabrote", version: 2, workflows: [] }),
    /version 2/,
  );
  assert.throws(() => fromFile([]), /must be an object/);
  assert.throws(
    () => parseSchedule({ kind: "weekly", days: [1], time: "24:00" }),
    /HH:MM/,
  );
  assert.throws(
    () => parseSchedule({ kind: "weekly", days: [], time: "10:00" }),
    /at least one day/,
  );
});

test("the preview names the sites a workflow opens", () => {
  const workflow = parseWorkflow({
    name: "x",
    steps: [
      { type: "open", url: "https://a.example/x" },
      { type: "open", url: "https://a.example/y" },
      { type: "open", url: "{{address}}" },
    ],
  });
  assert.deepEqual(sitesOf(workflow), [
    "a.example",
    "an address filled in at run time",
  ]);
});
