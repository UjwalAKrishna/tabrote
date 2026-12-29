import assert from "node:assert/strict";
import { test } from "node:test";
import type { Step } from "../../src/core/model.ts";
import { diagnose, Records, type Run, toTable } from "../../src/core/run.ts";

type Extract1 = Extract<Step, { type: "extract" }>;
const extract = (column: string, all = false): Extract1 => ({
  id: column,
  type: "extract",
  target: { selectors: [{ kind: "css", value: "p" }] },
  column,
  from: "text",
  ...(all ? { all } : {}),
});

test("lists are joined by position, single values repeat, a retry replaces", () => {
  const records = new Records();
  assert.deepEqual(records.all(), []);
  records.add(extract("shop"), ["old"]);
  records.add(extract("shop"), ["S"]);
  assert.deepEqual(records.all(), [{ shop: "S" }]);
  records.add(extract("name", true), ["a", "b"]);
  records.add(extract("price", true), ["9"]);
  assert.deepEqual(records.all(), [
    { shop: "S", name: "a", price: "9" },
    { shop: "S", name: "b", price: "" },
  ]);
});

test("every pass of a loop adds its own records, also in nested loops", () => {
  const records = new Records();
  records.add(extract("shop"), ["S"]);
  for (const page of ["1", "2"]) {
    records.enterPass();
    records.add(extract("page"), [page]);
    for (const name of ["a", "b"]) {
      records.enterPass();
      records.add(extract("name"), [name + page]);
      records.leavePass();
    }
    records.leavePass();
  }
  records.enterPass();
  // A pass that reads nothing adds nothing.
  records.leavePass();
  records.enterPass();
  records.add(extract("name"), ["open"]);
  records.add(extract("end"), ["x"]);
  assert.deepEqual(records.all(), [
    { shop: "S", page: "1", name: "a1" },
    { shop: "S", page: "1", name: "b1" },
    { shop: "S", page: "2", name: "a2" },
    { shop: "S", page: "2", name: "b2" },
    { shop: "S", name: "open", end: "x" },
  ]);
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
