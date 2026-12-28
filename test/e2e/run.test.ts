import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import type { Dialog } from "playwright";
import type { Target } from "../../src/core/model.ts";
import type { StepResult } from "../../src/core/run.ts";
import {
  css,
  type Extension,
  lastPage,
  launchExtension,
  sleep,
  until,
  workflow,
} from "../support/chromium.ts";
import { OTHER, SITE, type Site, startSite } from "../support/site.ts";

let ext: Extension;
let site: Site;
before(async () => {
  site = await startSite();
  ext = await launchExtension();
});
after(async () => {
  await ext?.close();
  await site?.close();
});
beforeEach(async () => {
  for (const page of ext.context.pages())
    if (page !== ext.editor) await page.close();
});

const open = (path: string) => ({ type: "open", url: SITE + path }) as const;
const click = (target: Target) => ({ type: "click", target }) as const;

/** Runs one step against the page of problems and gives its result. */
async function outcome(
  step: Parameters<typeof workflow>[0][number],
  path = "/trouble",
) {
  const run = await ext.run(workflow([open(path), step], { timeoutMs: 400 }));
  return run.rows[0]?.steps.at(-1) as StepResult;
}
const why = (result: StepResult) => [
  result.diagnosis?.summary,
  ...(result.diagnosis?.selectors.map((s) => s.result) ?? []),
];

describe("why a step failed", () => {
  test("nothing, several, hidden and invalid matches", async () => {
    assert.deepEqual(why(await outcome(click(css("#gone")))), [
      "No selector matches anything on the page.",
      "no match",
    ]);
    assert.deepEqual(
      why(await outcome(click(css("#gone", ".twin", "a[")))).slice(0, 3),
      [
        "No selector matches exactly one element, so it is not clear which one is meant.",
        "no match",
        "2 matches",
      ],
    );
    assert.deepEqual(why(await outcome(click(css("#hidden")))), [
      "The element is on the page but not visible.",
      "1 match, not visible",
    ]);
    const invalid = why(await outcome(click(css("a["))));
    assert.equal(invalid[0], "No selector is valid.");
    assert.match(invalid[1] ?? "", /^invalid: .*not a valid selector/);
  });

  test("disabled, read-only, covered and unsuitable elements", async () => {
    assert.equal(
      why(await outcome(click(css("#off"))))[0],
      "The element is disabled.",
    );
    assert.equal(
      why(
        await outcome({ type: "type", target: css("#locked"), value: "y" }),
      )[0],
      "The field is read-only.",
    );
    assert.deepEqual(
      why(await outcome(click(css("#under")), "/trouble#covered")),
      ["Another element covers it: div#cover.modal.", "1 match, chosen"],
    );
    assert.equal(
      why(
        await outcome({ type: "type", target: css("#under"), value: "y" }),
      )[0],
      "The selector leads to button#under, but this step needs a text field.",
    );
    assert.equal(
      why(
        await outcome({
          type: "select",
          target: css("#size"),
          options: ["Three"],
        }),
      )[0],
      'There is no option "Three". Available: One, Two.',
    );
  });

  test("frames, tabs, pages that do not load, missing values", async () => {
    const framed = {
      ...css("button"),
      frames: [css("#outer").selectors, css("#none").selectors],
    };
    assert.deepEqual(why(await outcome(click(framed), "/frames")), [
      "The step is inside an iframe that was not found (level 2). No selector matches anything on the page.",
      "no match",
    ]);
    const notFrame = { ...css("button"), frames: [css("h1").selectors] };
    assert.match(
      why(await outcome(click(notFrame), "/frames"))[0] ?? "",
      /leads to h1, but this step needs an iframe/,
    );
    assert.equal(
      why(await outcome({ type: "tab", index: 2 }))[0],
      "Tab 3 did not open. The run has 1.",
    );
    const refused = await ext.run(
      workflow([{ type: "open", url: "http://127.0.0.1:18899/" }]),
    );
    assert.equal(
      refused.error,
      "Step 1: The page did not load (net::ERR_CONNECTION_REFUSED).",
    );
    const later = await outcome({
      type: "waitFor",
      target: css("#under"),
      state: "hidden",
    });
    assert.equal(why(later)[0], "The element is still visible.");
    const missing = await ext.run(
      workflow([{ type: "open", url: `${SITE}/done?name={{who}}` }]),
    );
    assert.equal(missing.error, "There is no value for {{who}}.");
    assert.deepEqual(missing.rows, []);
  });

  test("an open dialog ends the step instead of repeating it", async () => {
    const waiting = ext.context.waitForEvent("page");
    const flow = await ext.save(
      workflow([open("/trouble"), click(css("#alerting"))], { timeoutMs: 400 }),
    );
    const id = await ext.start(flow);
    const page = await waiting;
    const dialogs: Dialog[] = [];
    page.on("dialog", (dialog) => dialogs.push(dialog));
    const run = await ext.finished(id);
    assert.match(run.error ?? "", /Step 2: The page did not answer. A dialog/);
    assert.equal(dialogs.length, 1);
    await dialogs[0]?.accept();
    await sleep(300);
    assert.equal(dialogs.length, 1);
  });
});

describe("running", () => {
  test("waits for elements that appear late and for overlays to go", async () => {
    const run = await ext.run(
      workflow([
        open("/trouble"),
        click(css("#late-button")),
        {
          type: "extract",
          target: css("#late"),
          column: "state",
          from: "text",
        },
      ]),
    );
    assert.deepEqual(run.rows[0]?.records, [{ state: "arrived" }]);
  });

  test("uses the next selector when the first no longer matches, and says so", async () => {
    const run = await ext.run(
      workflow([
        open("/changed"),
        click({
          selectors: [
            { kind: "css", value: "#old-id" },
            { kind: "text", value: "Send", tag: "button" },
          ],
        }),
        { type: "extract", target: css("#out"), column: "out", from: "text" },
      ]),
    );
    assert.equal(run.status, "ok");
    assert.equal(run.rows[0]?.steps[1]?.used, 1);
    assert.deepEqual(run.rows[0]?.records, [{ out: "sent" }]);
  });

  test("labels, XPath, attributes, field values, scrolling and optional steps", async () => {
    const run = await ext.run(
      workflow(
        [
          open("/form"),
          {
            type: "type",
            target: { selectors: [{ kind: "label", value: "Full name" }] },
            value: "Eve",
          },
          {
            type: "extract",
            target: {
              selectors: [{ kind: "xpath", value: "//input[@name='name']" }],
            },
            column: "value",
            from: "value",
          },
          {
            type: "extract",
            target: css("#mail"),
            column: "hint",
            from: "attribute",
            attribute: "placeholder",
          },
          {
            type: "click",
            target: css("#cookie-banner"),
            optional: true,
            timeoutMs: 100,
          },
          { type: "scroll" },
          { type: "scroll", target: css("h1") },
          {
            type: "press",
            target: { selectors: [{ kind: "label", value: "Full name" }] },
            key: "Enter",
          },
          { type: "waitFor", target: css("#result"), state: "visible" },
        ],
        { timeoutMs: 1500 },
      ),
    );
    assert.equal(run.status, "ok", run.error);
    assert.deepEqual(run.rows[0]?.records, [
      { value: "Eve", hint: "you@example.com" },
    ]);
    assert.equal(run.rows[0]?.steps[4]?.status, "ignored");
  });

  test("a single run leaves its window open, closing it stops the run", async () => {
    await ext.run(workflow([open("/clicks")]));
    assert.equal(lastPage(ext.context).url(), `${SITE}/clicks`);
    const id = await ext.start(
      await ext.save(workflow([open("/clicks"), { type: "wait", ms: 60_000 }])),
    );
    await until(
      "the wait to start",
      async () => (await ext.session()).live?.stepId === "s1",
    );
    const busy = await ext.send({
      from: "ui",
      type: "run",
      options: { workflowId: "w1", inputs: {} },
    });
    assert.deepEqual(busy, { ok: false, error: "Another run is in progress." });
    await lastPage(ext.context).close();
    const run = await ext.finished(id);
    assert.equal(run.status, "stopped");
    assert.equal(run.error, "The tab of the run was closed.");
  });

  test("stopping a long wait takes effect at once", async () => {
    const id = await ext.start(
      await ext.save(workflow([open("/clicks"), { type: "wait", ms: 60_000 }])),
    );
    await until(
      "the wait to start",
      async () => (await ext.session()).live?.stepId === "s1",
    );
    const asked = Date.now();
    await ext.command("stop");
    assert.equal((await ext.finished(id)).status, "stopped");
    assert.ok(Date.now() - asked < 2000);
  });
});

describe("a CSV run", () => {
  const flow = () =>
    workflow(
      [
        { type: "open", url: `${SITE}/done?name={{name}}&password={{pin}}` },
        { type: "waitFor", target: css("#never"), state: "hidden" },
        {
          type: "extract",
          target: css("#result"),
          column: "greeting",
          from: "text",
        },
        {
          type: "click",
          target: { selectors: [{ kind: "text", value: "Welcome {{must}}" }] },
        },
      ],
      { timeoutMs: 300, inputs: [{ name: "pin", secret: true }] },
    );
  const csv = {
    columns: ["name", "must", "pin"],
    rows: [
      { name: "ann", must: "ann", pin: "1111" },
      { name: "b&b", must: "other", pin: "2222" },
      { name: "cy", must: "cy", pin: "3333" },
    ],
  };

  test("one run per row, failures do not stop the rest, secrets are not stored", async () => {
    const pages = ext.context.pages().length;
    const run = await ext.run(flow(), { csv, keepGoing: true });
    assert.equal(run.status, "failed");
    assert.deepEqual(
      run.rows.map((r) => [r.status, r.records[0]?.greeting]),
      [
        ["ok", "Welcome ann"],
        ["failed", "Welcome b&b"],
        ["ok", "Welcome cy"],
      ],
    );
    assert.match(run.rows[1]?.error ?? "", /^Step 4: No selector matches/);
    assert.deepEqual(run.inputColumns, ["name", "must"]);
    assert.ok(!JSON.stringify(run).includes("2222"));
    assert.deepEqual(run.rows[0]?.steps, []);
    assert.equal(ext.context.pages().length, pages);
  });

  test("stops at the first failure when asked to", async () => {
    const run = await ext.run(flow(), { csv, keepGoing: false });
    assert.deepEqual(
      run.rows.map((r) => r.status),
      ["ok", "failed"],
    );
  });

  test("extra tabs of a row are closed before the next", async () => {
    const run = await ext.run(
      workflow([
        open("/tabs"),
        click({
          selectors: [{ kind: "text", value: "Open details", tag: "a" }],
        }),
        { type: "tab", index: 1 },
        { type: "extract", target: css("#result"), column: "x", from: "text" },
      ]),
      { csv: { columns: ["n"], rows: [{ n: "1" }, { n: "2" }, { n: "3" }] } },
    );
    assert.deepEqual(
      run.rows.map((r) => r.records[0]?.x),
      Array(3).fill("Welcome second"),
    );
  });
});

describe("the debugger", () => {
  test("steps, shows the element, pauses at a failure, retries after a change and skips", async () => {
    const flow = await ext.save(
      workflow(
        [
          open("/changed"),
          click(css("#old-id")),
          { type: "extract", target: css("#out"), column: "out", from: "text" },
          click(css("#gone")),
          { type: "wait", ms: 1 },
        ],
        { timeoutMs: 200 },
      ),
    );
    const id = await ext.start(flow, { debug: true });
    const at = (stepId: string) => ext.paused((live) => live.stepId === stepId);
    assert.deepEqual((await at("s0")).steps, []);
    await ext.command("next");
    await at("s1");
    await ext.command("next");
    const failed = await ext.paused(
      (live) => live.steps.at(-1)?.status === "failed",
    );
    assert.equal(
      failed.steps.at(-1)?.diagnosis?.selectors[0]?.result,
      "no match",
    );
    await ext.save({
      ...flow,
      steps: flow.steps.map((s) =>
        s.id === "s1" ? { ...s, target: css("#new-id") } : s,
      ) as never,
    });
    await ext.command("retry");
    await at("s2");
    const page = lastPage(ext.context);
    await page.locator("tabrote-outline").waitFor({ state: "attached" });
    assert.equal(await page.locator("#out").innerText(), "sent");
    await ext.command("next");
    await at("s3");
    await ext.command("skip");
    await at("s4");
    await ext.command("next");
    const run = await ext.finished(id);
    assert.equal(run.status, "ok");
    assert.deepEqual(run.rows[0]?.records, [{ out: "sent" }]);
    assert.deepEqual(
      run.rows[0]?.steps.map((s) => s.status),
      ["ok", "failed", "ok", "ok", "skipped", "ok"],
    );
    assert.equal(await page.locator("tabrote-outline").count(), 0);
  });

  test("breakpoints, continue and stop", async () => {
    const flow = await ext.save(
      workflow([
        open("/clicks"),
        { type: "wait", ms: 1 },
        { type: "wait", ms: 1 },
        { type: "wait", ms: 1 },
      ]),
    );
    const id = await ext.start(flow, {
      debug: true,
      breakpoints: ["s1", "s3"],
    });
    assert.equal((await ext.paused()).stepId, "s1");
    await ext.command("continue", ["s3"]);
    await ext.paused((live) => live.stepId === "s3");
    await ext.command("stop");
    assert.equal((await ext.finished(id)).status, "stopped");
  });

  test("choosing the right element in the page repairs the step, in an iframe too", async () => {
    const flow = await ext.save(
      workflow([open("/frames"), click(css("#old"))], { timeoutMs: 200 }),
    );
    const id = await ext.start(flow, { debug: true, breakpoints: ["s1"] });
    await ext.paused();
    const page = lastPage(ext.context);
    const button = page
      .frameLocator("#outer")
      .frameLocator("[name=inner]")
      .getByText("Press");
    await button.waitFor();
    await ext.ask({ from: "ui", type: "pick" });
    await until("the mark", async () => {
      await page.mouse.move(1, 1);
      await button.hover();
      return (
        (await page
          .frameLocator("#outer")
          .frameLocator("[name=inner]")
          .locator("tabrote-mark")
          .count()) > 0
      );
    });
    await button.click();
    await until("the step to change", async () =>
      JSON.stringify((await ext.local()).workflows?.[flow.id]).includes(
        "inner",
      ),
    );
    // Choosing must not press the button.
    const out = page
      .frameLocator("#outer")
      .frameLocator("[name=inner]")
      .locator("#out");
    assert.equal(await out.innerText(), "");
    await ext.command("continue");
    assert.equal((await ext.finished(id)).status, "ok");
    assert.equal(await out.innerText(), "deep");
  });
});

describe("schedules", () => {
  test("an alarm is set, runs the workflow in its own window and is set again", async () => {
    const flow = await ext.save(
      workflow(
        [
          open("/clicks"),
          { type: "extract", target: css("#count"), column: "n", from: "text" },
        ],
        {
          schedule: { kind: "interval", minutes: 30 },
        },
      ),
    );
    const alarm = () =>
      ext.editor.evaluate(
        (name) => chrome.alarms.get(name),
        `schedule:${flow.id}`,
      );
    const first = await until("the alarm", alarm);
    const wait = first.scheduledTime - Date.now();
    assert.ok(wait > 29 * 60_000 && wait <= 30 * 60_000);
    // The shortest wait an unpacked extension may ask for, in place of 30 minutes.
    await ext.editor.evaluate(
      (name) => chrome.alarms.create(name, { when: Date.now() + 500 }),
      `schedule:${flow.id}`,
    );
    const run = await until("the scheduled run", async () =>
      (await ext.local()).runs?.find(
        (r) => r.workflowId === flow.id && r.status !== "running",
      ),
    );
    assert.equal(run.trigger, "schedule");
    assert.deepEqual(run.rows[0]?.records, [{ n: "0" }]);
    assert.ok(
      (await until("the next alarm", alarm)).scheduledTime - Date.now() >
        29 * 60_000,
    );
    await ext.ask({ from: "ui", type: "delete", id: flow.id });
    assert.equal(await alarm(), undefined);
  });
});

describe("no server", () => {
  test("the worker and the editor cannot contact one", async () => {
    const worker = await ext.worker();
    const before = site.requests.length;
    const attempt = (url: string) =>
      fetch(url, { mode: "no-cors" }).then(
        () => "sent",
        () => "refused",
      );
    assert.equal(await worker.evaluate(attempt, `${OTHER}/form`), "refused");
    assert.equal(
      await ext.editor.evaluate(attempt, `${OTHER}/form`),
      "refused",
    );
    assert.equal(site.requests.length, before);
  });
});
