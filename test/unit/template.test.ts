import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWorkflow, type Step } from "../../src/core/model.ts";
import {
  fill,
  fillStep,
  fillUrl,
  missingInputs,
  neededInputs,
} from "../../src/core/template.ts";

test("placeholders are replaced once, not again in the value", () => {
  assert.equal(
    fill("a {{ x }} b {{y}}", { x: "{{y}}", y: "$&" }),
    "a {{y}} b $&",
  );
  assert.throws(() => fill("{{gone}}", {}), /no value for \{\{gone\}\}/);
  assert.throws(() => fill("{{constructor}}", {}), /no value/);
});

test("a value cannot change the shape of an address, unless it is the address", () => {
  assert.equal(
    fillUrl("https://x.test/?q={{q}}", { q: "a&b=c d" }),
    "https://x.test/?q=a%26b%3Dc%20d",
  );
  assert.equal(
    fillUrl("{{url}}", { url: " https://x.test/a?b=c " }),
    "https://x.test/a?b=c",
  );
  assert.throws(
    () => fillUrl("{{url}}", { url: "javascript:alert(1)" }),
    /Not an http/,
  );
  assert.throws(() => fillUrl("{{url}}", { url: "" }), /\(empty\)/);
});

test("selectors, frames, options and text are filled in", () => {
  const step: Step = {
    id: "1",
    type: "select",
    target: {
      selectors: [{ kind: "text", value: "{{a}}", tag: "td" }],
      frames: [[{ kind: "css", value: "#{{a}}" }]],
    },
    options: ["{{a}}!"],
  };
  assert.deepEqual(fillStep(step, { a: "z" }), {
    ...step,
    target: {
      selectors: [{ kind: "text", value: "z", tag: "td" }],
      frames: [[{ kind: "css", value: "#z" }]],
    },
    options: ["z!"],
  });
});

test("inputs are what earlier steps do not extract", () => {
  const target = { selectors: [{ kind: "css", value: "p" }] };
  const workflow = parseWorkflow({
    name: "x",
    inputs: [{ name: "b", value: "" }],
    steps: [
      { type: "type", target, value: "{{a}}{{b}}{{late}}" },
      { type: "extract", target, column: "late", from: "text" },
      { type: "type", target, value: "{{late}}" },
    ],
  });
  assert.deepEqual(neededInputs(workflow), ["a", "b", "late"]);
  assert.deepEqual(missingInputs(workflow), ["a", "late"]);
});
