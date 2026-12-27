import assert from "node:assert/strict";
import { test } from "node:test";
import {
  finishRecording,
  recordEvent,
  recordOpen,
  startRecording,
} from "../../src/core/recording.ts";

const target = { selectors: [{ kind: "css", value: "#a" }] };
const click = (key: string) =>
  ({ kind: "step", key, step: { type: "click", target } }) as const;
const typed = (key: string, value: string, secret?: string) =>
  ({
    kind: "step",
    key,
    step: { type: "type", target, value },
    ...(secret ? { secret } : {}),
  }) as const;
const types = (r: ReturnType<typeof startRecording>) =>
  r.steps.map((s) => s.type).join(" ");

test("keystrokes become one step, and typing again after something else is a new one", () => {
  const r = startRecording(1, "https://x.test/", "X");
  for (const event of [
    click("a"),
    typed("a", "h"),
    typed("a", "hi"),
    click("b"),
    typed("a", "hi!"),
  ])
    recordEvent(r, 1, event, []);
  assert.equal(types(r), "open type click type");
  assert.equal(r.steps[1]?.type === "type" && r.steps[1].value, "hi");
});

test("two private fields get two inputs, one field keeps its input", () => {
  const r = startRecording(1, "https://x.test/", "X");
  recordEvent(r, 1, typed("a", "", "password"), []);
  recordEvent(r, 1, typed("a", "", "password"), []);
  recordEvent(r, 1, typed("b", "", "password"), []);
  assert.deepEqual(
    r.inputs.map((i) => i.name),
    ["password", "password 2"],
  );
  assert.equal(r.steps.length, 3);
});

test("only a pair of clicks on one element becomes a double click", () => {
  const r = startRecording(1, "https://x.test/", "X");
  for (const event of [
    click("a"),
    click("b"),
    { kind: "dblclick", key: "b" } as const,
  ])
    recordEvent(r, 1, event, []);
  assert.equal(types(r), "open click click");
  recordEvent(r, 1, click("b"), []);
  recordEvent(r, 1, { kind: "dblclick", key: "b" }, []);
  assert.equal(types(r), "open click dblclick");
});

test("addresses: the last of several counts, braces are not placeholders, other schemes are left out", () => {
  const r = startRecording(1, "chrome://newtab/", "");
  assert.equal(r.steps.length, 0);
  recordOpen(r, 1, "https://x.test/");
  recordOpen(r, 1, "https://x.test/?q={{a}}");
  assert.equal(r.steps.length, 1);
  assert.equal(
    r.steps[0]?.type === "open" && r.steps[0].url,
    "https://x.test/?q=%7B%7Ba%7D%7D",
  );
  assert.equal(finishRecording(r).name, "Recording");
});

test("tabs are numbered in the order they opened, frames are kept, bad steps refused", () => {
  const r = startRecording(7, "https://x.test/", "X");
  r.tabs.push(9);
  recordEvent(r, 9, click("a"), [[{ kind: "css", value: "iframe" }]]);
  recordEvent(r, 7, click("b"), []);
  assert.equal(types(r), "open tab click tab click");
  assert.deepEqual(r.steps[1]?.type === "tab" && r.steps[1].index, 1);
  assert.deepEqual(r.steps[2]?.type === "click" && r.steps[2].target.frames, [
    [{ kind: "css", value: "iframe" }],
  ]);
  assert.throws(() =>
    recordEvent(r, 7, { kind: "step", key: "", step: { type: "eval" } }, []),
  );
});
