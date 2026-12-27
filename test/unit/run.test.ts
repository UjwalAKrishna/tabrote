import assert from "node:assert/strict";
import { test } from "node:test";
import type { Step } from "../../src/core/model.ts";
import {
  diagnose,
  type Run,
  type StepResult,
  toRecords,
  toTable,
} from "../../src/core/run.ts";

const extract = (id: string, column: string, all = false): Step => ({
  id,
  type: "extract",
  target: { selectors: [{ kind: "css", value: "p" }] },
  column,
  from: "text",
  ...(all ? { all } : {}),
});
const ok = (stepId: string, ...values: string[]): StepResult => ({
  stepId,
  status: "ok",
  ms: 1,
  values,
});

test("lists are joined by position, single values repeat, a retry replaces", () => {
  const steps = [
    extract("1", "shop"),
    extract("2", "name", true),
    extract("3", "price", true),
  ];
  assert.deepEqual(
    toRecords(steps, [
      ok("1", "old"),
      ok("1", "S"),
      ok("2", "a", "b"),
      ok("3", "9"),
    ]),
    [
      { shop: "S", name: "a", price: "9" },
      { shop: "S", name: "b", price: "" },
    ],
  );
  assert.deepEqual(toRecords(steps, [ok("1", "S")]), [{ shop: "S" }]);
  assert.deepEqual(toRecords(steps, []), []);
});

test("a CSV run keeps failed rows and renames clashing columns", () => {
  const run: Run = {
    id: "r",
    workflowId: "w",
    name: "n",
    trigger: "csv",
    status: "failed",
    startedAt: 0,
    inputColumns: ["name", "status"],
    outputColumns: ["name"],
    rows: [
      {
        input: { name: "a", status: "x" },
        status: "ok",
        records: [{ name: "1" }, { name: "2" }],
        steps: [],
      },
      {
        input: { name: "b", status: "y" },
        status: "failed",
        error: "Step 1: no",
        records: [],
        steps: [],
      },
    ],
  };
  const table = toTable(run);
  assert.deepEqual(table.columns, [
    "name",
    "status",
    "name (2)",
    "status (2)",
    "error",
  ]);
  assert.deepEqual(
    table.rows.map((r) => Object.values(r).join("|")),
    ["a|x|1|ok|", "a|x|2|ok|", "b|y||failed|Step 1: no"],
  );
});

test("a diagnosis has one line per selector", () => {
  const selectors = [
    { kind: "css", value: "#a" },
    { kind: "text", value: "Send" },
    { kind: "xpath", value: "//[" },
  ] as const;
  const { summary, selectors: lines } = diagnose([...selectors], {
    ok: false,
    obstacle: { kind: "none" },
    found: [
      { count: 0, visible: 0 },
      { count: 3, visible: 1 },
      { count: 0, visible: 0, error: "not valid" },
    ],
  });
  assert.match(summary, /No selector matches exactly one element/);
  assert.deepEqual(
    lines.map((l) => l.result),
    ["no match", "3 matches, 2 not visible", "invalid: not valid"],
  );
});
