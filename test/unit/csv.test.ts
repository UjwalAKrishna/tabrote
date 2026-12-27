import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv, toCsv } from "../../src/core/csv.ts";

test("quotes, line breaks in cells, CRLF, a byte order mark and short rows", () => {
  const table = parseCsv(
    '\uFEFFname, note\r\n"Desk, oak","say ""hi""\nthere"\r\nLamp\r\n\r\n',
  );
  assert.deepEqual(table, {
    columns: ["name", "note"],
    rows: [
      { name: "Desk, oak", note: 'say "hi"\nthere' },
      { name: "Lamp", note: "" },
    ],
  });
});

test("semicolons, tabs and old Mac line ends", () => {
  assert.deepEqual(parseCsv("a;b\n1,5;2").rows, [{ a: "1,5", b: "2" }]);
  assert.deepEqual(parseCsv('"x,y"\tb\n1\t2').columns, ["x,y", "b"]);
  assert.deepEqual(parseCsv("a,b\r1,2\r").rows, [{ a: "1", b: "2" }]);
});

test("problems are named", () => {
  const bad: [string, RegExp][] = [
    ["", /empty/],
    ["a,b\n", /no rows/],
    ["a,a\n1,2", /Two columns are called a/],
    ["a,\n1,2", /Column 2 has no name/],
    ["a\n1,2", /Row 1 has 2 cells, the header has 1/],
    ['a\n1\n"open', /line 3 is never closed/],
    ["{{a}}\n1", /braces/],
  ];
  for (const [text, message] of bad)
    assert.throws(() => parseCsv(text), message);
});

test("extracted text cannot become a formula, numbers stay numbers", () => {
  const table = {
    columns: ["v"],
    rows: ["=1+1", "@x", "-5.20", "+49 30 1", "-cmd", "\t=1", "ok"].map(
      (v) => ({ v }),
    ),
  };
  assert.equal(
    toCsv(table),
    "v\r\n'=1+1\r\n'@x\r\n-5.20\r\n+49 30 1\r\n'-cmd\r\n\"'\t=1\"\r\nok\r\n",
  );
  assert.ok(toCsv(table, { guardFormulas: false }).includes("\r\n=1+1\r\n"));
});

test("what is written can be read back", () => {
  const table = { columns: ["a", "b,c"], rows: [{ a: ' x"\n', "b,c": "" }] };
  assert.deepEqual(parseCsv(toCsv(table)), table);
});
