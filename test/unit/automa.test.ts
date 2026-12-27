import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fromAutoma, looksLikeAutoma } from "../../src/core/automa.ts";
import { FormatError } from "../../src/core/model.ts";

const fixture = async (name: string) =>
  JSON.parse(
    await readFile(
      new URL(`../fixtures/automa-${name}.json`, import.meta.url),
      "utf8",
    ),
  );

test("a straight path of supported blocks", async () => {
  const { workflow, converted, skipped, notes } = fromAutoma(
    await fixture("form"),
  );
  assert.deepEqual(
    workflow.steps.map((s) => s.type),
    [
      "open",
      "type",
      "type",
      "select",
      "wait",
      "check",
      "click",
      "extract",
      "extract",
      "waitFor",
    ],
  );
  assert.equal(converted, 10);
  assert.deepEqual(skipped, [
    {
      block: "javascript-code",
      label: "Clean up",
      reason: "has no equivalent step",
    },
  ]);
  assert.deepEqual(notes, []);
  const [, name, email, , , , click, mail, fields, exists] = workflow.steps;
  assert.ok(
    name?.type === "type" &&
      name.value === "{{who}}" &&
      name.timeoutMs === 2000,
  );
  assert.ok(email?.type === "type" && email.value === "{{email}}");
  assert.deepEqual(email.target, {
    selectors: [{ kind: "xpath", value: "//input[@type='email']" }],
    first: true,
  });
  assert.equal(click?.optional, true);
  assert.equal(click?.note, "Send");
  assert.ok(mail?.type === "extract" && mail.column === "mail" && !mail.all);
  assert.ok(
    fields?.type === "extract" && fields.column === "field" && fields.all,
  );
  assert.equal(exists?.timeoutMs, 1000);
  assert.deepEqual(workflow.inputs, [
    { name: "who", value: "Ada" },
    { name: "email", value: "ada@example.com" },
  ]);
});

test("everything that is not converted is listed", async () => {
  const { workflow, skipped, notes } = fromAutoma(await fixture("loop"));
  assert.deepEqual(
    workflow.steps.map((s) => s.type),
    ["click", "press"],
  );
  const [click] = workflow.steps;
  assert.deepEqual(
    click?.type === "click" && click.target.frames?.flat().map((s) => s.value),
    ["#outer", "iframe[name=inner]"],
  );
  assert.deepEqual(
    skipped.map((s) => `${s.block}: ${s.reason}`),
    [
      "element-scroll: scrolls by a number of pixels",
      "press-key: presses more than one key",
      "forms: uses the expression {{loopData@rows.name}}",
      "event-click: was switched off in Automa",
      "loop-data: loops and conditions are not supported",
      "event-click: comes after loop-data",
      "loop-breakpoint: comes after loop-data",
    ],
  );
  assert.equal(notes.length, 3);
  assert.match(
    notes.join(" "),
    /specific-day.*stopped at loop-data. 2 later.*Add an Open step/,
  );
});

test("a missing-element path, a cycle and parallel paths", () => {
  const node = (id: string, label: string, data = {}) => ({
    id,
    label,
    type: "BlockBasic",
    data,
  });
  const edge = (source: string, target: string, out = "1") => ({
    source,
    target,
    sourceHandle: `${source}-output-${out}`,
  });
  const click = { selector: "a", findBy: "cssSelector" };
  const branch = fromAutoma({
    drawflow: {
      nodes: [
        node("t", "trigger"),
        node("e", "element-exists", click),
        node("c", "event-click", click),
      ],
      edges: [edge("t", "e"), edge("e", "c", "2")],
    },
  });
  assert.deepEqual(
    branch.skipped.map((s) => s.block),
    ["element-exists", "event-click"],
  );
  const cycle = fromAutoma({
    drawflow: {
      nodes: [
        node("t", "trigger"),
        node("a", "event-click", click),
        node("b", "event-click", click),
      ],
      edges: [edge("t", "a"), edge("t", "b"), edge("a", "b"), edge("b", "a")],
    },
  });
  assert.equal(cycle.workflow.steps.length, 2);
  assert.match(cycle.notes.join(" "), /2 blocks at once.*led back/);
});

test("files that cannot be read say why", () => {
  assert.equal(looksLikeAutoma({ format: "tabrote" }), false);
  assert.equal(looksLikeAutoma({ drawflow: "" }), true);
  for (const [data, message] of [
    [{ drawflow: "{" }, /not valid JSON/],
    [{ drawflow: { drawflow: { Home: {} } } }, /older layout/],
    [{ drawflow: { nodes: [], edges: [] } }, /no trigger/],
  ] as const)
    assert.throws(
      () => fromAutoma(data),
      (e: Error) => e instanceof FormatError && message.test(e.message),
    );
});
