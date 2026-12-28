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
    ["click", "scroll", "press", "loop", "click", "end"],
  );
  const [click] = workflow.steps;
  assert.deepEqual(
    click?.type === "click" && click.target.frames?.flat().map((s) => s.value),
    ["#outer", "iframe[name=inner]"],
  );
  assert.deepEqual(
    skipped.map((s) => `${s.block}: ${s.reason}`),
    [
      "press-key: presses more than one key",
      "forms: uses the expression {{loopData@rows.name}}",
      "event-click: was switched off in Automa",
    ],
  );
  assert.equal(notes.length, 2);
  assert.match(notes.join(" "), /specific-day.*Add an Open step/);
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

/** A straight path of blocks after a trigger. Each is [type, data] or [type, data, output 2 leads to]. */
function path(...blocks: [string, object?, number?][]) {
  const all = [["trigger"] as [string], ...blocks];
  return fromAutoma({
    name: "Path",
    drawflow: {
      nodes: all.map(([label, data = {}], i) => ({ id: `n${i}`, label, data })),
      edges: all.flatMap(([, , back], i) => [
        ...(i + 1 < all.length
          ? [
              {
                source: `n${i}`,
                target: `n${i + 1}`,
                sourceHandle: `n${i}-output-1`,
              },
            ]
          : []),
        ...(back === undefined
          ? []
          : [
              {
                source: `n${i}`,
                target: `n${back}`,
                sourceHandle: `n${i}-output-2`,
              },
            ]),
      ]),
    },
  });
}
const shown = ({ workflow }: ReturnType<typeof fromAutoma>) =>
  workflow.steps.map(({ id: _, ...step }) => step);
const reasons = ({ skipped }: ReturnType<typeof fromAutoma>) =>
  skipped.map((s) => `${s.block}: ${s.reason}`);

test("a loop over elements, with selectors inside the element", () => {
  const result = path(
    ["loop-elements", { loopId: "row", selector: "li", maxLoop: "3" }],
    ["event-click", { selector: "{{loopData@row}}" }],
    ["get-text", { selector: "{{ loopData.row }} > a:is(.x, .y)" }],
    ["event-click", { selector: "{{loopData@row}} + li" }],
    ["event-click", { selector: "{{loopData@row}} a, b" }],
    ["event-click", { selector: "{{loopData@row}}.on" }],
    ["forms", { type: "text-field", selector: "p", value: "{{loopData@row}}" }],
    ["loop-breakpoint", { loopId: "row" }],
    ["event-click", { selector: "{{loopData@row}} a" }],
    ["event-click", { selector: "#after" }],
  );
  const id = result.workflow.steps[0]?.id;
  const inside = (value: string) => ({
    selectors: [{ kind: "css", value }],
    first: true,
    within: id,
  });
  assert.deepEqual(shown(result), [
    {
      type: "loop",
      over: "elements",
      target: { selectors: [{ kind: "css", value: "li" }], first: true },
      max: 3,
    },
    { type: "click", target: inside(":scope") },
    {
      type: "extract",
      target: inside(":scope > a:is(.x, .y)"),
      column: "value",
      from: "text",
    },
    { type: "end" },
    {
      type: "click",
      target: { selectors: [{ kind: "css", value: "#after" }], first: true },
    },
  ]);
  assert.deepEqual(reasons(result), [
    "event-click: uses the selector {{loopData@row}} + li",
    "event-click: uses the selector {{loopData@row}} a, b",
    "event-click: uses the selector {{loopData@row}}.on",
    "forms: uses the expression {{loopData@row}}",
    "event-click: uses the expression {{loopData@row}}",
  ]);
});

test("loops over numbers and over data in the block", () => {
  const end = (loopId: string) =>
    ["loop-breakpoint", { loopId }] as [string, object];
  const result = path(
    [
      "loop-data",
      {
        loopId: "n",
        loopThrough: "numbers",
        fromNumber: 2,
        toNumber: "9",
        maxLoop: 4,
      },
    ],
    [
      "loop-data",
      {
        loopId: "who",
        loopThrough: "custom-data",
        startIndex: "1",
        loopData: '[{"a":1},{"a":"x","b":{"c":1}},{"d":true}]',
      },
    ],
    ["new-tab", { url: "https://e.example/{{loopData@n}}/{{loopData.who.a}}" }],
    ["new-tab", { url: "https://e.example/{{loopData.who.b}}" }],
    end("who"),
    end("n"),
    [
      "loop-data",
      {
        loopId: "s",
        loopThrough: "custom-data",
        reverseLoop: true,
        loopData: '["p","q"]',
      },
    ],
    end("s"),
  );
  assert.deepEqual(shown(result), [
    { type: "loop", name: "n", over: "count", times: 4, from: 2 },
    {
      type: "loop",
      over: "rows",
      table: {
        columns: ["who.a", "who.d"],
        rows: [
          ["x", ""],
          ["", "true"],
        ],
      },
    },
    { type: "open", url: "https://e.example/{{n}}/{{who.a}}" },
    { type: "end" },
    { type: "end" },
    {
      type: "loop",
      over: "rows",
      table: { columns: ["s"], rows: [["q"], ["p"]] },
    },
    { type: "end" },
  ]);
  assert.deepEqual(reasons(result), [
    "new-tab: uses the expression {{loopData.who.b}}",
  ]);
  assert.deepEqual(result.workflow.inputs, []);
});

test("a repeated task becomes a loop around the blocks it leads back to", () => {
  const click = (selector: string) =>
    ["event-click", { selector }] as [string, object];
  const result = path(
    click("a"),
    click("b"),
    ["repeat-task", { repeatFor: "3" }, 2],
    ["repeat-task", { repeatFor: 2 }, 1],
    click("c"),
  );
  assert.deepEqual(
    result.workflow.steps.map((s) =>
      s.type === "loop" && s.over === "count" ? s.times : s.type,
    ),
    [2, "click", 3, "click", "end", "end", "click"],
  );
  assert.deepEqual(result.skipped, []);
  assert.match(result.notes.join(" "), /3 passes in total. Check the number/);
});

test("loops without an equivalent end the conversion and say why", () => {
  const click: [string, object] = ["event-click", { selector: "a" }];
  const loop = (data: object, id = "x") =>
    reasons(
      path(["loop-data", { loopId: id, ...data }], click, [
        "loop-breakpoint",
        { loopId: "x" },
      ]),
    );
  const custom = { loopThrough: "custom-data", loopData: "[1]" };
  for (const [data, reason] of [
    [{ loopThrough: "google-sheets" }, /does not have \(google-sheets\)/],
    [
      { ...custom, maxLoop: "{{variables@n}}" },
      /takes the limit from a variable/,
    ],
    [{ ...custom, loopData: "{" }, /data that is not a list/],
    [{ ...custom, loopData: "[]" }, /empty list/],
    [{ ...custom, startIndex: 4 }, /empty list/],
    [{ ...custom, resumeLastWorkflow: true }, /last run stopped/],
    [{ loopThrough: "numbers", fromNumber: 3, toNumber: 1 }, /count upwards/],
    [
      { loopThrough: "elements", elementSelector: "a", startIndex: 1 },
      /in order/,
    ],
  ] as const) {
    const found = loop(data);
    assert.match(found[0] ?? "", reason);
    assert.equal(found.length, 3);
  }
  assert.match(loop(custom, "y")[0] ?? "", /has no Loop breakpoint/);
  assert.match(
    reasons(
      path(click, ["repeat-task", { repeatFor: "{{variables@n}}" }, 1]),
    )[0] ?? "",
    /number of passes from a variable/,
  );
  const cut = path(
    ["loop-elements", { loopId: "x", selector: "li" }],
    click,
    ["conditions"],
    click,
    ["loop-breakpoint", { loopId: "x" }],
  );
  assert.deepEqual(
    cut.workflow.steps.map((s) => s.type),
    ["loop", "click", "end"],
  );
  assert.match(cut.notes.join(" "), /loop "x" repeats only the blocks up to/);
});

test("values without a name get a column each", () => {
  const read = (description: string) =>
    ["get-text", { selector: "a", description }] as [string, object];
  const { workflow } = path(read("ip"), read("port"), read(""), read(""));
  assert.deepEqual(
    workflow.steps.map((s) => s.type === "extract" && s.column),
    ["ip", "port", "value", "value 2"],
  );
});

/** A workflow that runs through these blocks in order. */
const chain = (...blocks: [string, object][]) =>
  fromAutoma({
    drawflow: {
      nodes: [["trigger", {}] as [string, object], ...blocks].map(
        ([label, data], i) => ({ id: `n${i}`, label, data }),
      ),
      edges: blocks.map((_, i) => ({
        source: `n${i}`,
        target: `n${i + 1}`,
        sourceHandle: `n${i}-output-1`,
      })),
    },
  });
const plain = (steps: { id: string }[]) => steps.map(({ id: _, ...s }) => s);
const page = (url: string, data = {}): [string, object] => [
  "new-tab",
  { url, updatePrevTab: false, ...data },
];

test("tabs are opened, found and closed", () => {
  const { workflow, skipped, notes } = chain(
    page("https://a.test/"),
    page("https://b.test/"),
    page("https://c.test/", { updatePrevTab: true }),
    [
      "switch-tab",
      { findTabBy: "match-patterns", matchPattern: "*://*.a.test/*" },
    ],
    ["switch-tab", { findTabBy: "tab-title", tabTitle: "C" }],
    ["close-tab", { activeTab: true, closeType: "tab" }],
    ["close-tab", { activeTab: false, url: "https://a.test/*" }],
  );
  assert.deepEqual(skipped, []);
  assert.deepEqual(plain(workflow.steps), [
    { type: "open", url: "https://a.test/" },
    { type: "open", url: "https://b.test/", newTab: true },
    { type: "open", url: "https://c.test/" },
    { type: "tab", url: "*://*a.test/*" },
    { type: "tab", title: "C" },
    { type: "close" },
    { type: "close", url: "https://a.test/*" },
  ]);
  assert.match(notes.join(), /only tabs of the run/);
});

test("one tab is enough when no block tells them apart", () => {
  const { workflow, notes } = chain(
    page("https://a.test/"),
    page("https://b.test/"),
  );
  assert.ok(workflow.steps.every((s) => s.type === "open" && !s.newTab));
  assert.match(notes.join(), /same tab/);
});

test("tab blocks without an equivalent are listed", () => {
  const to = { findTabBy: "match-patterns", matchPattern: "https://a.test/*" };
  const reasons = (...blocks: [string, object][]) =>
    chain(...blocks).skipped.map((s) => s.reason);
  assert.deepEqual(reasons(["switch-tab", to]), [
    "switches to a tab that the run did not open",
  ]);
  assert.deepEqual(
    reasons(
      page("https://a.test/"),
      ["switch-tab", { findTabBy: "next-tab" }],
      ["switch-tab", { ...to, createIfNoMatch: true, url: "https://a.test/" }],
      ["close-tab", { closeType: "window", activeTab: true }],
      ["close-tab", { activeTab: false, url: "" }],
      ["link", { selector: "a", openInNewTab: true }],
    ),
    [
      "switches to the next or previous tab",
      "opens a page when no tab fits",
      "closes a window",
      "has no address",
      "opens its link in a new tab",
    ],
  );
  const first = chain([
    "switch-tab",
    { ...to, createIfNoMatch: true, url: "https://a.test/x" },
  ]);
  assert.deepEqual(plain(first.workflow.steps), [
    { type: "open", url: "https://a.test/x" },
  ]);
});

test("scrolling to a position, by a distance and inside an element", () => {
  const scroll = (data: object): [string, object] => [
    "element-scroll",
    { selector: "html", scrollX: 0, scrollY: 0, ...data },
  ];
  const { workflow, skipped } = chain(
    scroll({ scrollY: 482.6 }),
    scroll({ scrollY: 300, incY: true }),
    scroll({ scrollY: 300, incY: true, selector: ".list" }),
    scroll({ scrollX: 5, scrollY: 300, incY: true }),
    scroll({ scrollY: "{{variables@y}}" }),
  );
  const list = { selectors: [{ kind: "css", value: ".list" }], first: true };
  assert.deepEqual(plain(workflow.steps), [
    { type: "scroll", to: { x: 0, y: 483 } },
    { type: "scroll", by: { x: 0, y: 300 } },
    { type: "scroll", target: list, by: { x: 0, y: 300 } },
  ]);
  assert.deepEqual(
    skipped.map((s) => s.reason),
    [
      "scrolls by a distance one way and to a position the other",
      "takes the distance from a variable",
    ],
  );
});
