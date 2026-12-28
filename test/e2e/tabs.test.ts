import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import type { Step, Workflow } from "../../src/core/model.ts";
import {
  css,
  type Extension,
  launchExtension,
  until,
  workflow,
} from "../support/chromium.ts";
import { execute, removeScripts } from "../support/script.ts";
import { SITE, type Site, startSite } from "../support/site.ts";

let ext: Extension;
let site: Site;
before(async () => {
  site = await startSite();
  ext = await launchExtension();
});
after(async () => {
  await ext?.close();
  await site?.close();
  await removeScripts();
});
beforeEach(() => ext.tidy());

const open = (path: string, newTab = false) =>
  ({ type: "open", url: SITE + path, ...(newTab ? { newTab } : {}) }) as const;
const click = (selector: string) =>
  ({ type: "click", target: css(selector) }) as const;
const read = (selector: string, column: string) =>
  ({ type: "extract", target: css(selector), column, from: "text" }) as const;

/** What the extension and the exported script read, which has to be the same. */
async function both(flow: Workflow) {
  const run = await ext.run(flow);
  assert.equal(run.status, "ok", JSON.stringify(run, null, 1));
  const records = run.rows[0]?.records;
  assert.deepEqual(await execute(flow), records);
  return records;
}
const openPaths = () =>
  ext.context
    .pages()
    .map((p) => p.url())
    .filter((url) => url.startsWith(SITE))
    .map((url) => url.slice(SITE.length));

describe("tabs", () => {
  test("found by number, address and title, and closed", async () => {
    const records = await both(
      workflow([
        open("/opener", true),
        click("#one"),
        { type: "tab", title: "Child *" },
        read("#child", "a"),
        { type: "tab", index: 0 },
        click("#two"),
        { type: "tab", url: "*/child?n=2" },
        read("#child", "b"),
        // Back to the opener, which was used before.
        { type: "close" },
        read("#here", "c"),
        open("/done?name=x", true),
        // The numbers count open tabs: opener, first child, this one.
        { type: "tab", index: 1 },
        read("#child", "d"),
        { type: "close", index: 0 },
        read("#child", "e"),
        { type: "close", url: `${SITE}/child*` },
        read("#result", "f"),
      ]),
    );
    assert.deepEqual(records, [
      {
        a: "child 1",
        b: "child 2",
        c: "opener",
        d: "child 1",
        e: "child 1",
        f: "Welcome x",
      },
    ]);
    assert.deepEqual(openPaths(), ["/done?name=x"]);
  });

  test("a step closes every tab that matches, even the last", async () => {
    const records = await both(
      workflow([
        open("/child?n=1"),
        open("/child?n=2", true),
        { type: "close", title: "Child*" },
        open("/child?n=3", true),
        read("#child", "a"),
        { type: "close" },
        open("/tabs"),
        read("#here", "b"),
      ]),
    );
    assert.deepEqual(records, [{ a: "child 3", b: "first" }]);
    assert.deepEqual(openPaths(), ["/tabs"]);
  });

  test("in a loop, each pass in a tab of its own", async () => {
    const records = await both(
      workflow([
        open("/opener"),
        { type: "loop", over: "count", times: 3 },
        open("/child?n=5", true),
        read("#child", "a"),
        { type: "close" },
        { type: "end" },
        read("#here", "b"),
      ]),
    );
    assert.equal(records?.length, 3);
    assert.deepEqual(openPaths(), ["/opener"]);
  });

  test("a tab that closes itself", async () => {
    const steps = [
      open("/opener"),
      click("#one"),
      { type: "tab", index: 1 },
      click("button"),
    ] as const;
    const done = await ext.run(
      workflow([...steps, { type: "close" }, read("#here", "a")]),
    );
    assert.equal(done.status, "ok", JSON.stringify(done, null, 1));
    assert.deepEqual(done.rows[0]?.records, [{ a: "opener" }]);
    const failed = await ext.run(workflow([...steps, read("#here", "a")]));
    assert.match(
      failed.rows[0]?.steps.at(-1)?.diagnosis?.summary ?? "",
      /^The tab was closed/,
    );
  });

  test("a tab that is not there is explained with those that are", async () => {
    const why = async (step: Parameters<typeof workflow>[0][number]) =>
      (
        await ext.run(workflow([open("/tabs"), step], { timeoutMs: 300 }))
      ).rows[0]?.steps.at(-1)?.diagnosis?.summary;
    assert.equal(
      await why({ type: "tab", url: "https://none.test/*" }),
      `The run did not open the tab with the address https://none.test/*. Its tabs: ${SITE}/tabs.`,
    );
    assert.equal(
      await why({ type: "close", title: "None" }),
      'The run did not open the tab with the title "None". Its tabs: "Tabs".',
    );
  });

  test("the debugger pauses at them and steps over them", async () => {
    const flow = workflow([
      open("/opener"),
      open("/child?n=1", true),
      { type: "close" },
      { type: "scroll", by: { x: 0, y: 10 } },
      read("#here", "a"),
    ]);
    await ext.save(flow);
    const id = await ext.start(flow, { debug: true });
    await ext.paused();
    await ext.command("continue", ["s2"]);
    await ext.paused((l) => l.stepId === "s2");
    assert.ok(openPaths().includes("/child?n=1"));
    await ext.command("next");
    await ext.paused((l) => l.stepId === "s3");
    assert.deepEqual(openPaths(), ["/opener"]);
    await ext.command("next");
    await ext.paused((l) => l.stepId === "s4");
    await ext.command("continue");
    assert.equal((await ext.finished(id)).status, "ok");
  });
});

describe("scrolling", () => {
  test("to a position, by a distance, to an element, in an element", async () => {
    const box = css("#box");
    const records = await both(
      workflow([
        open("/tall"),
        { type: "scroll", to: { x: 0, y: 700 } },
        read("#at", "to"),
        { type: "scroll", by: { x: 0, y: 250 } },
        { type: "scroll", by: { x: 0, y: -50 } },
        read("#at", "by"),
        { type: "scroll", target: box, to: { x: 0, y: 300 } },
        { type: "scroll", target: box, by: { x: 0, y: 20 } },
        read("#in", "inside"),
        { type: "scroll", target: css("body"), to: { x: 0, y: 5 } },
        read("#at", "body"),
      ]),
    );
    assert.deepEqual(records, [
      { to: "700", by: "900", inside: "320", body: "5" },
    ]);
  });

  test("a position beyond the end is reached as the page grows", async () => {
    const flow = workflow(
      [
        open("/feed"),
        { type: "scroll", to: { x: 0, y: 4600 } },
        read("li:nth-child(4) button", "a"),
      ],
      { timeoutMs: 8000 },
    );
    assert.deepEqual(await both(flow), [{ a: "4" }]);
  });
});

describe("recording", () => {
  const plain = (steps: Step[]) =>
    steps.map((s) => {
      if (s.type === "scroll") return { type: s.type, to: s.to };
      if (s.type !== "tab" && s.type !== "close") return s.type;
      const { id: _, ...rest } = s;
      return rest;
    });
  const replayed = async (recorded: Workflow, selector: string) => {
    const run = await ext.run({
      ...recorded,
      timeoutMs: 6000,
      steps: [...recorded.steps, { id: "r", ...read(selector, "a") }],
    });
    assert.equal(run.status, "ok", JSON.stringify(run, null, 1));
    return run.rows[0]?.records[0]?.a;
  };

  test("closed tabs, the current one and one in the background", async () => {
    const recorded = await ext.record(`${SITE}/opener`, async (page) => {
      const child = async (selector: string) => {
        const opening = page.context().waitForEvent("page");
        await page.locator(selector).click();
        const tab = await opening;
        await tab.locator("tabrote-bar").waitFor({ state: "attached" });
        return tab;
      };
      const one = await child("#one");
      await one.locator("#child").click();
      await one.close();
      await page.bringToFront();
      const two = await child("#two");
      await page.bringToFront();
      await page.locator("#here").click();
      await two.close();
    });
    assert.deepEqual(plain(recorded.steps), [
      "open",
      "click",
      { type: "tab", index: 1 },
      "click",
      { type: "close" },
      "click",
      "click",
      { type: "close", index: 1 },
    ]);
    assert.equal(await replayed(recorded, "#here"), "opener");
  });

  test("a scrolled page and a scrolled element, once each", async () => {
    const recorded = await ext.record(`${SITE}/tall`, async (page) => {
      const at = (selector: string, value: string) =>
        until(
          `${selector} at ${value}`,
          async () => (await page.locator(selector).innerText()) === value,
        );
      await page.mouse.move(100, 100);
      await page.mouse.wheel(0, 200);
      await at("#in", "200");
      await page.waitForTimeout(400);
      await page.mouse.move(600, 300);
      await page.mouse.wheel(0, 300);
      await at("#at", "300");
      await page.waitForTimeout(400);
      await page.mouse.wheel(0, 300);
      await at("#at", "600");
      await page.waitForTimeout(400);
    });
    assert.deepEqual(plain(recorded.steps), [
      "open",
      { type: "scroll", to: { x: 0, y: 200 } },
      { type: "scroll", to: { x: 0, y: 600 } },
    ]);
    assert.equal(await replayed(recorded, "#at"), "600");
  });

  test("scrolling on the way to a click is left out, unless it loaded something", async () => {
    const tall = await ext.record(`${SITE}/tall`, async (page) => {
      await page.mouse.move(600, 300);
      await page.mouse.wheel(0, 3900);
      await page.waitForTimeout(800);
      await page.locator("#far").click();
    });
    assert.deepEqual(plain(tall.steps), ["open", "click"]);
    const feed = await ext.record(`${SITE}/feed`, async (page) => {
      await page.mouse.move(600, 300);
      for (const n of [2, 3]) {
        await page.mouse.wheel(0, 5000);
        await page
          .locator("li")
          .nth(n - 1)
          .waitFor();
        await page.waitForTimeout(500);
      }
      await page.getByText("3", { exact: true }).click();
    });
    assert.equal(feed.steps.map((s) => s.type).join(" "), "open scroll click");
    assert.equal(await replayed(feed, "li:nth-child(3) button"), "3");
  });

  test("scrolling to a row that a list draws only then is kept", async () => {
    const recorded = await ext.record(`${SITE}/rows`, async (page) => {
      await page.mouse.move(150, 150);
      await page.mouse.wheel(0, 1200);
      await page.getByText("Row 22").waitFor();
      await page.waitForTimeout(400);
      await page.getByText("Row 22").click();
    });
    assert.equal(
      recorded.steps.map((s) => s.type).join(" "),
      "open scroll click",
    );
    assert.equal(await replayed(recorded, "#out"), "Row 22");
  });

  test("scrolling by the page itself is not recorded", async () => {
    const recorded = await ext
      .record(`${SITE}/tall`, async (page) => {
        await page.evaluate(() => scrollTo(0, 800));
        await page.waitForTimeout(400);
      })
      .catch((error) => error);
    // Without another step only the page is saved.
    if (recorded instanceof Error) throw recorded;
    assert.deepEqual(plain(recorded.steps), ["open"]);
  });
});
