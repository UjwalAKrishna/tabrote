import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, describe, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type { Page } from "playwright";
import { fromAutoma } from "../../src/core/automa.ts";
import { toFile, type Workflow } from "../../src/core/model.ts";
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
  ui.on(
    "console",
    (message) => message.type() === "error" && problems.push(message.text()),
  );
});
after(async () => {
  await ext?.close();
  await site?.close();
});
beforeEach(() => ext.tidy());

const open = (path: string) => ({ type: "open", url: SITE + path }) as const;
const file = (name: string, text: string) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(text),
});
const button = (name: string) => ui.getByRole("button", { name, exact: true });
async function show(flow: Workflow) {
  await ext.save(flow);
  await ui.goto(`${ext.url}editor.html#${flow.id}`);
  await ui.getByLabel("Workflow name").waitFor();
}
const stored = async (flow: Workflow) =>
  (await ext.local()).workflows?.[flow.id];
async function downloadText(name: string) {
  const [download] = await Promise.all([
    ui.waitForEvent("download"),
    button(name).click(),
  ]);
  return {
    name: download.suggestedFilename(),
    text: await readFile(await download.path(), "utf8"),
  };
}

describe("the editor", () => {
  test("adds, edits, moves and deletes steps", async () => {
    const flow = workflow([open("/form")]);
    await show(flow);
    await ui.getByLabel("Add step").selectOption("type");
    await ui.getByLabel("Text", { exact: true }).fill("Ada");
    await ui.keyboard.press("Tab");
    await ui.getByLabel("Selector 1", { exact: true }).fill("#full-name");
    await ui.getByLabel("Note").fill("The name");
    await ui.keyboard.press("Tab");
    await button("Add selector").click();
    await ui.getByLabel("Kind of selector 2").selectOption("label");
    await ui.getByLabel("Selector 2", { exact: true }).fill("Full name");
    await button("Move selector 2 up").click();
    await until("the selectors to be saved", async () => {
      const step = (await stored(flow))?.steps[1];
      return (
        step?.type === "type" && step.target.selectors[0]?.kind === "label"
      );
    });
    const step = (await stored(flow))?.steps[1];
    assert.deepEqual(step, {
      id: step?.id,
      note: "The name",
      type: "type",
      target: {
        selectors: [
          { kind: "label", value: "Full name" },
          { kind: "css", value: "#full-name" },
        ],
      },
      value: "Ada",
    });
    await button("Move step 2 up").click();
    await until(
      "the move",
      async () => (await stored(flow))?.steps[0]?.type === "type",
    );
    await button("Delete step 2").click();
    await until(
      "the deletion",
      async () => (await stored(flow))?.steps.length === 1,
    );
  });

  test("sets which tab is meant and how far to scroll", async () => {
    const flow = workflow([{ ...open("/form"), id: "first" }]);
    await show(flow);
    const saved = async (at: number, expected: object) => {
      let step: object | undefined;
      await until(
        `step ${at + 1} to be ${JSON.stringify(expected)}`,
        async () => {
          const { id: _, ...rest } = (await stored(flow))?.steps[at] ?? {
            id: "",
          };
          step = rest;
          return isDeepStrictEqual(rest, expected);
        },
      ).catch(() => assert.deepEqual(step, expected));
    };
    const list = (name: string) =>
      ui.getByRole("combobox", { name, exact: true }).last();
    const fill = async (label: string, text: string) => {
      await ui.getByLabel(label, { exact: true }).last().fill(text);
      await ui.keyboard.press("Tab");
    };
    await ui.locator(".summary").click();
    await ui.getByLabel("In a new tab").check();
    await saved(0, { type: "open", url: `${SITE}/form`, newTab: true });

    await ui.getByLabel("Add step").selectOption("tab");
    await saved(1, { type: "tab", index: 1 });
    await list("Tab").selectOption("title");
    await fill("Title", "Order *");
    await saved(1, { type: "tab", title: "Order *" });

    await ui.getByLabel("Add step").selectOption("close");
    await saved(2, { type: "close" });
    await list("Tab").selectOption("url");
    await fill("Address", "https://a.test/*");
    await saved(2, { type: "close", url: "https://a.test/*" });
    await list("Tab").selectOption("current");
    await saved(2, { type: "close" });

    await ui.getByLabel("Add step").selectOption("scroll");
    await saved(3, { type: "scroll" });
    await list("Scroll").selectOption("by");
    await fill("Pixels down", "-250");
    await saved(3, { type: "scroll", by: { x: 0, y: -250 } });
    await list("Scroll").selectOption("to");
    await ui.getByLabel("Inside one element, not the page").check();
    await fill("Selector 1", "#box");
    await saved(3, {
      type: "scroll",
      target: css("#box"),
      to: { x: 0, y: 0 },
    });
  });

  test("typed text survives a redraw, and a slow click still counts", async () => {
    const flow = workflow([open("/form"), { type: "wait", ms: 1 }]);
    await show(flow);
    const name = ui.getByLabel("Workflow name");
    await name.fill("");
    await name.pressSequentially("Typed");
    await ui.evaluate(() => chrome.storage.session.set({ redraw: 1 }));
    await sleep(300);
    assert.equal(await name.inputValue(), "Typed");
    // A hand holds the button long enough for the field to be saved and drawn in between.
    await ui.getByLabel("Delete step 2").click({ delay: 400 });
    await until("both changes", async () => {
      const now = await stored(flow);
      return now?.name === "Typed" && now.steps.length === 1;
    });
    await ui.getByLabel("Delete step 2").waitFor({ state: "detached" });

    await ui.getByLabel("Add step").selectOption("type");
    await ui.getByLabel("Selector 1", { exact: true }).fill("#a");
    await button("Add selector").click({ delay: 400 });
    await until("the typed and the new selector", async () => {
      const step = (await stored(flow))?.steps[1];
      return (
        step?.type === "type" &&
        step.target.selectors.length === 2 &&
        step.target.selectors[0]?.value === "#a"
      );
    });
  });

  test("a refused change is explained and taken back", async () => {
    const flow = workflow([open("/form")]);
    await show(flow);
    await ui.locator(".summary").click();
    await ui.getByLabel("Address").fill("javascript:alert(1)");
    await ui.keyboard.press("Tab");
    await ui.getByText("must start with http:// or https://").waitFor();
    assert.equal(await ui.getByLabel("Address").inputValue(), `${SITE}/form`);
  });

  test("runs, shows a fallback and puts it first", async () => {
    const flow = workflow([
      open("/changed"),
      { type: "click", target: css("#old-id", "#new-id") },
    ]);
    await show(flow);
    await button("Run").click();
    await ui.getByText("Needed a fallback:").waitFor();
    await button("Use it first").click();
    await until("the new order", async () => {
      const step = (await stored(flow))?.steps[1];
      return (
        step?.type === "click" && step.target.selectors[0]?.value === "#new-id"
      );
    });
  });

  test("debugs: explains a failure next to the step, and retries after an edit", async () => {
    const flow = workflow(
      [
        open("/changed"),
        { type: "click", target: css("#old-id") },
        {
          type: "extract",
          target: css("#out"),
          column: "answer",
          from: "text",
        },
      ],
      { timeoutMs: 200 },
    );
    await show(flow);
    await button("Breakpoint at step 2").click();
    await button("Debug").click();
    await ui.getByText("Paused before step 2.").waitFor();
    await button("Next step").click();
    await ui.getByText("Step 2 failed.").waitFor();
    assert.equal(
      await ui.locator('[data-step="s1"] .diagnosis').innerText(),
      "No selector matches anything on the page.\n\n#old-id\nno match",
    );
    await ui.locator('[data-step="s1"] .summary').click();
    await ui.getByLabel("Selector 1", { exact: true }).fill("#new-id");
    await ui.keyboard.press("Tab");
    await button("Retry").click();
    await ui.getByText("Paused before step 3.").waitFor();
    await button("Continue").click();
    await until("the run to end", async () => !(await ext.session()).live);
    await button("Results").click();
    await ui.locator("table td").first().waitFor();
    assert.deepEqual(
      await ui.locator("table").first().locator("th, td").allInnerTexts(),
      ["answer", "sent"],
    );
  });

  test("asks for missing values and does not keep them", async () => {
    const flow = workflow(
      [{ type: "open", url: `${SITE}/done?name={{code}}` }],
      {
        inputs: [{ name: "code", secret: true }],
      },
    );
    await show(flow);
    await button("Run").click();
    const field = ui.getByLabel("code");
    assert.equal(await field.getAttribute("type"), "password");
    await field.fill("hush-hush");
    await button("Start").click();
    await until("the run to end", async () => {
      const run = (await ext.local()).runs?.find(
        (r) => r.workflowId === flow.id,
      );
      return run && run.status !== "running";
    });
    assert.equal(lastPage(ext.context).url(), `${SITE}/done?name=hush-hush`);
    assert.ok(
      !JSON.stringify([await ext.local(), await ext.session()]).includes(
        "hush-hush",
      ),
    );
  });

  test("runs over a CSV file and downloads the results", async () => {
    const flow = workflow(
      [
        { type: "open", url: `${SITE}/done?name={{who}}` },
        {
          type: "extract",
          target: css("#result"),
          column: "greeting",
          from: "text",
        },
        {
          type: "extract",
          target: css("[data-testid=got-name]"),
          column: "raw",
          from: "text",
        },
      ],
      { timeoutMs: 300 },
    );
    await show(flow);
    const [chooser] = await Promise.all([
      ui.waitForEvent("filechooser"),
      button("Run over CSV").click(),
    ]);
    await chooser.setFiles(file("people.csv", "who;note\nann;x\n=1+1;y\n"));
    await ui.getByText("2 rows, one run each. Used columns: who.").waitFor();
    await button("Start").click();
    await button("Download CSV").waitFor();
    await until("the run to end", async () => !(await ext.session()).live);
    const { name, text } = await downloadText("Download CSV");
    assert.match(name, /^workflow-\d+-results\.csv$/);
    assert.equal(
      text,
      "\uFEFFwho,note,greeting,raw,status,error\r\nann,x,Welcome ann,ann,ok,\r\n'=1+1,y,Welcome =1+1,'=1+1,ok,\r\n",
    );
  });

  test("sets a schedule and warns about values it cannot ask for", async () => {
    const flow = workflow([{ type: "open", url: `${SITE}/done?name={{who}}` }]);
    await show(flow);
    await button("Schedule").click();
    await ui.getByLabel("Run by itself").selectOption("weekly");
    await ui.getByLabel("Sat").check();
    await ui.getByText("Mon, Tue, Wed, Thu, Fri, Sat at 09:00").waitFor();
    await ui
      .getByText("A scheduled run cannot ask for values. Set who")
      .waitFor();
    await until(
      "the schedule",
      async () => (await stored(flow))?.schedule?.kind === "weekly",
    );
    await button("Inputs").click();
    await ui.getByLabel("who").fill("ann");
    await ui.keyboard.press("Tab");
    await button("Schedule").click();
    await until(
      "the warning to go",
      async () => (await ui.locator(".view .error").count()) === 0,
    );
  });

  test("deletes after asking", async () => {
    const flow = workflow([open("/form")]);
    await show(flow);
    await button("Delete").click();
    await ui.locator("dialog").getByRole("button", { name: "Delete" }).click();
    await ui.getByText("Record a task, then replay it").waitFor();
    assert.equal(await stored(flow), undefined);
  });
});

describe("files", () => {
  const importFile = (name: string, text: string) =>
    ui.locator("#import-file").setInputFiles(file(name, text));

  test("export and import of JSON", async () => {
    const flow = workflow([
      open("/form"),
      { type: "click", target: css("button") },
    ]);
    flow.name = "Round trip";
    await show(flow);
    const { name, text } = await downloadText("Export JSON");
    assert.equal(name, "tabrote-round-trip.json");
    assert.equal(text, toFile([flow]));
    await importFile(name, text);
    await ui.getByText("Opens 127.0.0.1:18800.").waitFor();
    await ui.locator("dialog").getByRole("button", { name: "Import" }).click();
    await until(
      "the copy",
      async () =>
        Object.values((await ext.local()).workflows ?? {}).filter(
          (w) => w.name === "Round trip",
        ).length === 2,
    );
  });

  test("files that are not workflows are refused", async () => {
    await importFile("x.json", "{");
    await ui.getByText("x.json is not a JSON file.").waitFor();
    await importFile("y.json", '{"format":"other"}');
    await ui.getByText("is not a tabrote export").waitFor();
  });

  test("an Automa workflow is previewed, imported and runs", async () => {
    const source = new URL("../fixtures/automa-form.json", import.meta.url);
    await importFile("a.json", await readFile(source, "utf8"));
    await ui.getByText("1 block not converted").waitFor();
    assert.match(
      await ui.locator(".skipped").innerText(),
      /javascript-code "Clean up" has no equivalent/,
    );
    await ui.locator("dialog").getByRole("button", { name: "Import" }).click();
    const flow = await until("the import", async () =>
      Object.values((await ext.local()).workflows ?? {}).find(
        (w) => w.name === "Automa sign up",
      ),
    );
    const run = await ext.finished(await ext.start(flow));
    assert.equal(run.status, "ok", run.error);
    assert.deepEqual(
      run.rows[0]?.records.map((r) => r.field),
      [
        "got-name",
        "got-email",
        "got-password",
        "got-plan",
        "got-news",
        "got-note",
      ],
    );
    assert.equal(run.rows[0]?.records[0]?.mail, "ada@example.com");
  });
});

describe("the exported Playwright script", () => {
  after(removeScripts);

  test("does what the extension does with a recorded form", async () => {
    const recorded = await ext.record(`${SITE}/form`, async (page) => {
      await page.getByLabel("Full name").pressSequentially("Ada");
      await page.getByLabel("Password").pressSequentially("pw");
      await page.getByText("Newsletter").click();
      await page.locator("button").click();
      await page.waitForURL("**/done**");
    });
    recorded.steps.push({
      id: "x",
      type: "extract",
      target: css("dd"),
      column: "sent",
      from: "text",
      all: true,
    });
    const run = await ext.run(recorded, { inputs: { password: "pw" } });
    const records = await execute(recorded, { password: "pw" });
    assert.deepEqual(records, run.rows[0]?.records);
    assert.ok(records.length >= 5);
    await assert.rejects(execute(recorded), /There is no value for password/);
  });

  test("fallbacks, iframes, shadow roots, new tabs, keys and waits", async () => {
    const inFrame = {
      ...css("button"),
      frames: [css("#gone", "#outer").selectors, css("iframe").selectors],
    };
    const flow = workflow(
      [
        open("/frames"),
        { type: "click", target: inFrame, note: "In\na frame" },
        {
          type: "extract",
          target: { ...inFrame, ...css("#out") },
          column: "frame",
          from: "text",
        },
        open("/shadow"),
        {
          type: "type",
          target: css("my-panel:nth-of-type(2) >>> my-field >>> input"),
          value: "{{frame}}!",
        },
        {
          type: "click",
          target: css("my-panel:nth-of-type(2) >>> my-field >>> button"),
        },
        {
          type: "extract",
          target: css("my-panel:nth-of-type(2) >>> my-field >>> output"),
          column: "shadow",
          from: "text",
        },
        open("/form"),
        { type: "select", target: css("select"), options: ["Large"] },
        { type: "check", target: css("[value=bill]"), checked: true },
        { type: "click", target: css("#gone"), optional: true, timeoutMs: 100 },
        {
          type: "type",
          target: { selectors: [{ kind: "label", value: "Full name" }] },
          value: "Bo",
        },
        { type: "press", target: css("#full-name"), key: "Enter" },
        { type: "waitFor", target: css("form"), state: "hidden" },
        {
          type: "extract",
          target: css("[data-testid=got-plan]"),
          column: "plan",
          from: "text",
        },
        { type: "scroll" },
        open("/tabs"),
        {
          type: "click",
          target: {
            selectors: [{ kind: "text", value: "Open  details", tag: "a" }],
          },
        },
        { type: "tab", index: 1 },
        {
          type: "waitFor",
          target: { selectors: [{ kind: "text", value: "Welcome second" }] },
          state: "visible",
        },
        {
          type: "extract",
          target: css("#result"),
          column: "tab",
          from: "attribute",
          attribute: "id",
        },
        { type: "wait", ms: 10 },
      ],
      { timeoutMs: 3000 },
    );
    const expected = [
      { frame: "deep", shadow: "applied deep!", plan: "l", tab: "result" },
    ];
    const run = await ext.run(flow);
    assert.deepEqual(run.rows[0]?.records, expected, run.error);
    assert.deepEqual(await execute(flow), expected);
  });

  test("an imported Automa workflow", async () => {
    const source = new URL("../fixtures/automa-form.json", import.meta.url);
    const { workflow: flow } = fromAutoma(
      JSON.parse(await readFile(source, "utf8")),
    );
    const records = await execute(flow);
    assert.equal(records?.[0]?.mail, "ada@example.com");
  });
});

describe("the popup", () => {
  test("starts and stops a recording, runs a workflow", async () => {
    const page = await ext.context.newPage();
    await page.goto(`${SITE}/form`);
    // The real popup, which Playwright does not offer as a page, so it is driven over CDP.
    const cdp = await ext.context.newCDPSession(page);
    const popup = async (expression: string) => {
      await page.bringToFront();
      await (await ext.worker()).evaluate(() => chrome.action.openPopup());
      const target = await until("the popup", async () =>
        (await cdp.send("Target.getTargets")).targetInfos.find((t) =>
          t.url.endsWith("/popup.html"),
        ),
      );
      const { sessionId } = await cdp.send("Target.attachToTarget", {
        targetId: target.targetId,
      });
      await sleep(400);
      const message = JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression },
      });
      await cdp.send("Target.sendMessageToTarget", { sessionId, message });
      await until("the popup to close", async () =>
        (await cdp.send("Target.getTargets")).targetInfos.every(
          (t) => !t.url.endsWith("/popup.html"),
        ),
      );
    };
    await popup("document.getElementById('record').click()");
    await page.locator("tabrote-bar").waitFor({ state: "attached" });
    await page.getByLabel("Full name").pressSequentially("Pop");
    const editor = ext.context.waitForEvent("page");
    await popup("document.getElementById('stop').click()");
    await (await editor).waitForURL(/editor\.html#\w+/);
    const flow = Object.values((await ext.local()).workflows ?? {}).find((w) =>
      w.steps.some((s) => s.type === "type" && s.value === "Pop"),
    );
    assert.ok(flow);
    await popup("document.querySelector('.quick button').click()");
    await until("the run", async () =>
      (await ext.local()).runs?.some((r) => r.workflowId === flow.id),
    );
    await until("its end", async () => !(await ext.session()).live);
  });

  test("no page of the extension logged an error", () => {
    assert.deepEqual(problems, []);
  });
});
