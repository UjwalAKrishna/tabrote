import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import type { Page } from "playwright";
import { fromAutoma } from "../../src/core/automa.ts";
import type { Workflow } from "../../src/core/model.ts";
import type { Run } from "../../src/core/run.ts";
import {
  css,
  type Extension,
  lastPage,
  launchExtension,
  sleep,
  until,
  workflow,
} from "../support/chromium.ts";
import { execute, removeScripts } from "../support/script.ts";
import { SITE, type Site, startSite } from "../support/site.ts";

let ext: Extension;
let ui: Page;
let site: Site;
const problems: string[] = [];
before(async () => {
  site = await startSite();
  ext = await launchExtension({ viewport: { width: 1200, height: 900 } });
  ui = ext.editor;
  ui.on("pageerror", (error) => problems.push(String(error)));
});
after(async () => {
  await ext?.close();
  await site?.close();
  await removeScripts();
});
beforeEach(() => ext.tidy());

const open = (path: string) => ({ type: "open", url: SITE + path }) as const;
const end = { type: "end" } as const;
const every = (selector: string, more: object = {}) =>
  ({
    id: "loop",
    type: "loop",
    over: "elements",
    target: css(selector),
    ...more,
  }) as const;
const inside = (selector: string, within = "loop") => ({
  ...css(selector),
  within,
});
const read = (column: string, target: object, more: object = {}) =>
  ({ type: "extract", target, column, from: "text", ...more }) as never;
const records = (run: Run) => run.rows[0]?.records;

/** Runs a workflow in the extension and as an exported script, which must give the same. */
async function both(flow: Workflow, expected: Record<string, string>[]) {
  const run = await ext.run(flow);
  assert.equal(run.status, "ok", run.error);
  assert.deepEqual(records(run), expected);
  assert.deepEqual(await execute(flow), expected);
  return run;
}

describe("loops over elements", () => {
  test("reads from every element, relative to it", async () => {
    const run = await both(
      workflow([
        open("/shop"),
        read("page", css("#page")),
        every("#gone, #products tr", { name: "n" }),
        read("name", inside("td:first-child")),
        read("price", {
          selectors: [{ kind: "xpath", value: "//td[2]" }],
          within: "loop",
        }),
        read("link", {
          selectors: [{ kind: "text", value: "View", tag: "a" }],
          within: "loop",
        }),
        end,
      ]),
      [
        { page: "1", name: "Kettle", price: "24.00", link: "View" },
        { page: "1", name: "Lamp", price: "39.50", link: "View" },
        { page: "1", name: "Desk, oak", price: "180.00", link: "View" },
      ],
    );
    const steps = run.rows[0]?.steps ?? [];
    // One result for each step, not one for each pass.
    assert.equal(steps.length, 6);
    assert.equal(steps.find((s) => s.stepId === "loop")?.passes, 3);
    assert.equal(steps.at(-1)?.runs, 3);
  });

  test("goes on correctly when a pass removes its element", async () => {
    await both(
      workflow([
        open("/todo"),
        every("li"),
        read("task", inside("span")),
        { type: "click", target: inside("button") },
        { type: "waitFor", target: inside(":scope"), state: "hidden" },
        end,
        read("log", css("#log")),
      ]),
      ["wash", "iron", "fold", "store"].map((task) => ({
        log: "wash iron fold store",
        task,
      })),
    );
  });

  test("clicks the element itself, and keeps it when it no longer matches", async () => {
    await both(
      workflow([
        open("/todo"),
        every("li.open", { max: 2 }),
        { type: "click", target: inside(":scope") },
        read("state", inside(":scope", "loop"), {
          from: "attribute",
          attribute: "class",
        }),
        end,
      ]),
      [{ state: "closed" }, { state: "closed" }],
    );
  });

  test("finds its place again after leaving the page and coming back", async () => {
    await both(
      workflow([
        open("/shop"),
        every("#products tr"),
        { type: "click", target: inside("a") },
        read("seen", css("#result")),
        open("/shop?slow=100"),
        end,
      ]),
      [
        { seen: "Welcome Kettle" },
        { seen: "Welcome Lamp" },
        { seen: "Welcome Desk, oak" },
      ],
    );
  });

  test("fails rather than guess when the list has changed", async () => {
    const flow = workflow(
      [
        open("/shop"),
        every("#products tr"),
        read("name", inside("td:first-child")),
        open("/shop?page=2"),
        end,
      ],
      { timeoutMs: 400 },
    );
    const run = await ext.run(flow);
    assert.equal(
      run.error,
      "Step 3 (pass 2 of 3): The loop started with 3 elements and the page has 2 now, so the element of this pass cannot be told apart.",
    );
    assert.deepEqual(records(run), [{ name: "Kettle" }]);
    await assert.rejects(execute(flow), /started with 3 elements/);
  });

  test("nested loops, also inside an iframe", async () => {
    const frames = [css("iframe").selectors];
    await both(
      workflow([
        open("/framed-table"),
        every("tr", { target: { ...css("tr"), frames } }),
        {
          id: "cells",
          type: "loop",
          over: "elements",
          name: "column",
          target: inside("td"),
        },
        read("cell", inside(":scope", "cells")),
        {
          type: "extract",
          target: inside("td:first-child"),
          column: "first",
          from: "text",
        },
        end,
        end,
      ]),
      [
        { cell: "a1", first: "a1" },
        { cell: "a2", first: "a1" },
        { cell: "b1", first: "b1" },
        { cell: "b2", first: "b1" },
      ],
    );
  });

  test("nothing found is a failure, or passed over when the loop is optional", async () => {
    const steps = (optional: object) =>
      workflow(
        [
          open("/todo"),
          every(".none", optional),
          { type: "click", target: inside("button") },
          end,
          read("first", css("li:first-child span")),
        ],
        { timeoutMs: 200 },
      );
    assert.match(
      (await ext.run(steps({}))).error ?? "",
      /^Step 2: No selector/,
    );
    await both(steps({ optional: true }), [{ first: "wash" }]);
  });

  test("a step that left its loop says so", async () => {
    const flow = workflow([
      open("/todo"),
      every("li"),
      end,
      { type: "click", target: inside("button") },
    ]);
    assert.match(
      (await ext.run(flow)).error ?? "",
      /^Step 4: .*it is not in that loop/,
    );
    await assert.rejects(execute(flow), /it is not in that loop/);
  });
});

describe("loops over numbers and rows", () => {
  test("fill in their values, and a pass starts without those of the last", async () => {
    const flow = workflow(
      [
        {
          type: "loop",
          over: "rows",
          table: {
            columns: ["who", "sel"],
            rows: [
              ["ann", "#result"],
              ["b&b", "#none"],
            ],
          },
        },
        { type: "loop", over: "count", times: 2, from: 7, name: "n" },
        { type: "open", url: `${SITE}/done?name={{who}}{{n}}` },
        end,
        read("greeting", css("{{sel}}"), { optional: true, timeoutMs: 100 }),
        {
          type: "open",
          url: `${SITE}/search?q={{greeting}}`,
          optional: true,
        },
        read("echo", css("#echo"), { optional: true, timeoutMs: 100 }),
        end,
      ],
      { timeoutMs: 1000 },
    );
    const run = await both(flow, [
      { greeting: "Welcome ann8", echo: "Welcome ann8" },
    ]);
    const last = run.rows[0]?.steps.find((s) => s.stepId === "s5");
    assert.match(last?.diagnosis?.summary ?? "", /no value for {{greeting}}/);
    assert.deepEqual([last?.runs, last?.ignored], [2, 1]);
  });

  test("a CSV run repeats the whole loop for each of its rows", async () => {
    const run = await ext.run(
      workflow([
        { type: "loop", over: "count", times: 2, name: "n" },
        { type: "open", url: `${SITE}/done?name={{who}}{{n}}` },
        read("greeting", css("#result")),
        end,
      ]),
      { csv: { columns: ["who"], rows: [{ who: "a" }, { who: "b" }] } },
    );
    assert.deepEqual(
      run.rows.map((r) => r.records.map((x) => x.greeting)),
      [
        ["Welcome a1", "Welcome a2"],
        ["Welcome b1", "Welcome b2"],
      ],
    );
  });

  test("a loop without a CSV says so", async () => {
    const flow = workflow([
      { type: "loop", over: "rows", table: { columns: [], rows: [] } },
      end,
    ]);
    assert.equal(
      (await ext.run(flow)).error,
      "Step 1: No CSV is attached to this loop.",
    );
  });
});

describe("a loop cannot run away", () => {
  test("the passes of all loops together are limited", async () => {
    const flow = workflow([
      { type: "loop", over: "count", times: 2000 },
      { type: "loop", over: "count", times: 5000, optional: true },
      { type: "loop", over: "count", times: 5000 },
      end,
      end,
      end,
    ]);
    const run = await ext.run(flow);
    assert.equal(
      run.error,
      "Step 3 (pass 1 of 2000, inner pass 1 of 5000): With this loop the run would make 12000 passes. The limit is 10000.",
    );
    await assert.rejects(execute(flow), /would make 12000 passes/);
  });

  test("the editor shows the pass and stops the loop at once", async () => {
    const flow = workflow([
      open("/clicks"),
      { type: "loop", over: "count", times: 10_000 },
      { type: "click", target: css("#double") },
      read("n", css("#count")),
      end,
    ]);
    await ext.save(flow);
    await ui.goto(`${ext.url}editor.html#${flow.id}`);
    await ui.getByRole("button", { name: "Run", exact: true }).click();
    await ui.getByText(/^step \d of 5, pass ([3-9]|\d\d+) of 10000$/).waitFor();
    const asked = Date.now();
    await ui.getByRole("button", { name: "Stop", exact: true }).click();
    const run = await until("the run to end", async () =>
      (await ext.local()).runs?.find(
        (r) => r.workflowId === flow.id && r.status !== "running",
      ),
    );
    assert.ok(Date.now() - asked < 3000);
    assert.equal(run.status, "stopped");
    // What was read until then is kept.
    assert.ok((records(run)?.length ?? 0) >= 2);
    assert.ok((run.rows[0]?.steps.length ?? 99) <= 4);
  });
});

describe("debugging a loop", () => {
  test("steps through passes, skips a whole loop, survives an edit", async () => {
    const flow = await ext.save(
      workflow([
        open("/todo"),
        every("li", { max: 2 }),
        { type: "click", target: inside("button") },
        end,
        { id: "second", type: "loop", over: "count", times: 3 },
        { id: "never", type: "click", target: css("#none") },
        end,
        { id: "last", type: "wait", ms: 1 },
      ]),
    );
    const id = await ext.start(flow, { debug: true });
    const at = (stepId: string, pass?: number) =>
      ext.paused(
        (live) => live.stepId === stepId && live.passes[0]?.pass === pass,
      );
    await at("s0");
    await ext.command("next");
    await at("loop");
    await ext.command("next");
    await at("s2", 1);
    await ext.command("next");
    await at("s2", 2);
    const page = lastPage(ext.context);
    assert.equal(await page.locator("#log").innerText(), "wash");
    // The step is taken out of the loop while the loop runs.
    const [a, b, c, d, ...rest] = flow.steps as [never, never, never, never];
    await ext.save({ ...flow, steps: [a, b, d, c, ...rest] });
    await ext.command("skip");
    await at("second");
    await ext.command("skip");
    await at("last");
    await ext.command("next");
    const run = await ext.finished(id);
    assert.equal(run.status, "ok", run.error);
    assert.equal(await page.locator("#log").innerText(), "wash");
  });

  test("choosing an element inside the current one gives relative selectors", async () => {
    const flow = await ext.save(
      workflow(
        [
          open("/todo"),
          every("body"),
          { type: "click", target: css("li:first-child button") },
          read("log", css("#log")),
          end,
        ],
        { timeoutMs: 500 },
      ),
    );
    const id = await ext.start(flow, {
      debug: true,
      breakpoints: ["loop", "s2"],
    });
    const choose = async (selector: string, marked: number) => {
      const page = lastPage(ext.context);
      const element = page.locator(selector);
      await ext.ask({ from: "ui", type: "pick" });
      await until("the mark", async () => {
        await page.mouse.move(1, 1);
        await element.hover();
        return (await page.locator("tabrote-mark").count()) === marked;
      });
      await element.click();
    };
    const target = async (stepId: string) => {
      const step = (await ext.local()).workflows?.[flow.id]?.steps.find(
        (s) => s.id === stepId,
      );
      return step && "target" in step ? step.target : undefined;
    };
    await ext.paused((live) => live.stepId === "loop");
    await choose("li:nth-child(2) span", 4);
    const list = await until("the list", async () => {
      const now = await target("loop");
      return now?.selectors[0]?.value !== "body" && now;
    });
    assert.deepEqual(list.selectors, [
      { kind: "css", value: "#tasks > li.open" },
    ]);
    await ext.command("continue", ["s2"]);
    await ext.paused((live) => live.stepId === "s2");
    await choose("li:nth-child(1) button", 1);
    const button = await until("the button", async () => {
      const now = await target("s2");
      return now?.within === "loop" && now;
    });
    assert.deepEqual(button.selectors[0], {
      kind: "css",
      value: "button.done",
    });
    await ext.command("continue", []);
    const run = await ext.finished(id);
    assert.equal(run.status, "ok", run.error);
    assert.deepEqual(
      records(run)?.map((r) => r.log),
      ["wash", "wash iron", "wash iron fold", "wash iron fold store"],
    );
  });
});

describe("the editor", () => {
  const button = (name: string) =>
    ui.getByRole("button", { name, exact: true });

  test("builds a loop and attaches a CSV", async () => {
    const flow = workflow([open("/form")]);
    await ext.save(flow);
    await ui.goto(`${ext.url}editor.html#${flow.id}`);
    const now = async () => (await ext.local()).workflows?.[flow.id]?.steps;
    await ui.getByLabel("Add step", { exact: true }).selectOption("loop");
    await ui.getByLabel("Repeat for").selectOption("count");
    await ui.getByRole("spinbutton", { name: "Times" }).fill("3");
    await ui.getByLabel("Name for the pass number").fill("n");
    await ui.keyboard.press("Tab");
    await ui.getByLabel("Add step to the loop of step 2").selectOption("wait");
    await until("the step in the loop", async () => {
      const [, loop, wait, last] = (await now()) ?? [];
      return (
        loop?.type === "loop" &&
        loop.over === "count" &&
        loop.times === 3 &&
        loop.name === "n" &&
        wait?.type === "wait" &&
        last?.type === "end"
      );
    });
    await ui.getByLabel("Repeat for").selectOption("rows");
    const [chooser] = await Promise.all([
      ui.waitForEvent("filechooser"),
      button("Attach CSV").click(),
    ]);
    await chooser.setFiles({
      name: "people.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("who;note\nann;x\nbo;y\n"),
    });
    await ui.getByText("2 rows. Use {{who}}, {{note}}").waitFor();
    await button("Move step 3 down").click();
    await until(
      "the step to leave the loop",
      async () => (await now())?.[3]?.type === "wait",
    );
    await until("the button to be redrawn", () =>
      button("Move step 3 up").isDisabled(),
    );
    await button("Delete step 2").click();
    await until(
      "the loop and its end to go",
      async () =>
        ((await now()) ?? []).map((s) => s.type).join() === "open,wait",
    );
  });

  test("offers the loop element as the place to look in", async () => {
    const flow = workflow([
      open("/todo"),
      every("li"),
      { id: "click", type: "click", target: css("button") },
      end,
    ]);
    await ext.save(flow);
    await ui.goto(`${ext.url}editor.html#${flow.id}`);
    await ui.locator('[data-step="click"] .summary').click();
    await ui.getByLabel("Look in").selectOption("loop");
    await until("the place", async () => {
      const step = (await ext.local()).workflows?.[flow.id]?.steps[2];
      return step?.type === "click" && step.target.within === "loop";
    });
    await button("Run").click();
    await ui.getByText("4 passes").waitFor();
    assert.equal(
      await lastPage(ext.context).locator("#log").innerText(),
      "wash iron fold store",
    );
  });

  test("an imported Automa loop runs here and as a script", async () => {
    const block = (id: string, label: string, data: object) => ({
      id,
      label,
      data,
    });
    const nodes = [
      block("t", "trigger", {}),
      block("o", "new-tab", { url: `${SITE}/todo` }),
      block("l", "loop-elements", { loopId: "x", selector: "li" }),
      block("g", "get-text", {
        selector: "{{loopData@x}} span",
        assignVariable: true,
        variableName: "task",
      }),
      block("c", "event-click", { selector: "{{loopData@x}} button" }),
      block("b", "loop-breakpoint", { loopId: "x" }),
    ];
    const { workflow: flow, skipped } = fromAutoma({
      name: "Loop",
      drawflow: {
        nodes,
        edges: nodes.slice(1).map((node, i) => ({
          source: nodes[i]?.id,
          target: node.id,
          sourceHandle: `${nodes[i]?.id}-output-1`,
        })),
      },
    });
    assert.deepEqual(skipped, []);
    await both(
      flow,
      ["wash", "iron", "fold", "store"].map((task) => ({ task })),
    );
  });

  test("the popup can stop a run", async () => {
    const id = await ext.start(
      await ext.save(
        workflow([
          { type: "loop", over: "count", times: 500 },
          { type: "wait", ms: 50 },
          end,
        ]),
      ),
    );
    const popup = await ext.context.newPage();
    await popup.goto(`${ext.url}popup.html`);
    await popup.getByRole("button", { name: "Stop the run" }).click();
    assert.equal((await ext.finished(id)).status, "stopped");
    await sleep(100);
    assert.deepEqual(problems, []);
  });
});
