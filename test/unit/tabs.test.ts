import assert from "node:assert/strict";
import { test } from "node:test";
import { describeStep } from "../../src/core/describe.ts";
import { parseStep } from "../../src/core/model.ts";
import { fits, matchTabs } from "../../src/core/tabs.ts";
import { fillStep, neededInputs } from "../../src/core/template.ts";

test("a star stands for any text, everything else for itself", () => {
  for (const [text, pattern, expected] of [
    ["abc", "abc", true],
    ["abc", "ab", false],
    ["abc", "a*", true],
    ["abc", "*c", true],
    ["abc", "*b*", true],
    ["abc", "a*c*", true],
    ["abc", "*", true],
    ["", "*", true],
    ["aba", "ab*ba", false],
    ["a.c", "a.c", true],
    ["abc", "a.c", false],
    ["a?b(1)", "a?b(*)", true],
    ["xaxbx", "*a*b", false],
  ] as const)
    assert.equal(fits(text, pattern), expected, `${text} ${pattern}`);
});

const tabs = [
  { url: "https://a.test/", title: " Home " },
  { url: "https://a.test/list#top", title: "List" },
  { url: "https://b.test/", title: "Home" },
];

test("tabs by number, address and title", () => {
  assert.deepEqual(matchTabs({ index: 2 }, tabs), [2]);
  assert.deepEqual(matchTabs({ index: 3 }, tabs), []);
  assert.deepEqual(matchTabs({ url: "https://a.test/*" }, tabs), [0, 1]);
  assert.deepEqual(matchTabs({ url: "https://a.test/list" }, tabs), [1]);
  assert.deepEqual(matchTabs({ url: "https://a.test/list#end" }, tabs), []);
  assert.deepEqual(matchTabs({ title: "Home" }, tabs), [0, 2]);
});

test("placeholders in a tab step are inputs, encoded in an address", () => {
  const url = parseStep({ type: "tab", url: "https://a.test/?q={{q}}" });
  const title = parseStep({ type: "close", title: "{{who}}: *" });
  assert.deepEqual(neededInputs({ steps: [url, title] }), ["q", "who"]);
  const values = { q: "a b", who: "Ada B" };
  assert.deepEqual(fillStep(url, values), {
    ...url,
    url: "https://a.test/?q=a%20b",
  });
  assert.deepEqual(fillStep(title, values), { ...title, title: "Ada B: *" });
});

test("tab and scroll steps read as sentences", () => {
  const target = { selectors: [{ kind: "css", value: ".list" }] };
  const texts = [
    { type: "open", url: "https://a.test/", newTab: true },
    { type: "tab", index: 0 },
    { type: "tab", title: "Home" },
    { type: "close" },
    { type: "close", url: "https://a.test/*" },
    { type: "scroll", to: { y: 900 } },
    { type: "scroll", by: { y: -900 }, target },
    { type: "scroll", by: { x: 20 } },
  ].map((s) => describeStep(parseStep(s)));
  assert.deepEqual(texts, [
    "https://a.test/ in a new tab",
    "the first tab",
    'the tab with the title "Home"',
    "the current tab",
    "every tab with the address https://a.test/*",
    "to 900 px",
    "900 px up in .list",
    "20 px right",
  ]);
  assert.throws(
    () => parseStep({ type: "scroll", to: { y: 1 }, by: { y: 1 } }),
    /cannot/,
  );
  assert.throws(() => parseStep({ type: "tab" }), /index/);
  assert.throws(() => parseStep({ type: "close", url: " " }), /empty/);
});
