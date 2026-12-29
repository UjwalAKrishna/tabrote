import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Step, Workflow } from "../../src/core/model.ts";
import {
  css,
  type Extension,
  launchExtension,
  sleep,
} from "../support/chromium.ts";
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
});

const outline = (w: Workflow) =>
  w.steps.map((s) => (s.type === "type" ? `type ${s.value}` : s.type));
const firstSelector = (step: Step | undefined) =>
  step && "target" in step ? step.target?.selectors[0] : undefined;

/** Replays a recording with an added step that reads the outcome. */
async function replay(
  recorded: Workflow,
  read: string,
  inputs = {},
  frames?: string[],
) {
  const target = {
    ...css(read),
    ...(frames ? { frames: frames.map((f) => css(f).selectors) } : {}),
  };
  const run = await ext.run(
    {
      ...recorded,
      timeoutMs: 4000,
      steps: [
        ...recorded.steps,
        { id: "read", type: "extract", target, column: "out", from: "text" },
      ],
    },
    { inputs },
  );
  assert.equal(run.status, "ok", JSON.stringify(run, null, 1));
  return run.rows[0]?.records[0]?.out;
}

describe("recording and replay", () => {
  test("a form with every kind of field", async () => {
    const recorded = await ext.record(`${SITE}/form`, async (page) => {
      await page.getByLabel("Full name").click();
      await page.getByLabel("Full name").pressSequentially("Ada L");
      await page.getByLabel("Email").pressSequentially("ada@example.com");
      await page.getByLabel("Password").pressSequentially("s3cret!");
      // selectOption() makes script events, which are not recorded.
      await page.getByLabel("Plan").focus();
      await page.keyboard.press("ArrowDown");
      await page.getByText("Newsletter").click();
      await page.getByLabel("Invoice").check();
      await page.getByLabel("Note").pressSequentially("one\ntwo");
      await page.locator("button b").click();
      await page.waitForURL("**/done**");
    });
    assert.deepEqual(outline(recorded), [
      "open",
      "type Ada L",
      "type ada@example.com",
      "type {{password}}",
      "select",
      "check",
      "check",
      "type one\ntwo",
      "click",
    ]);
    assert.ok(!JSON.stringify(await ext.local()).includes("s3cret!"));
    assert.deepEqual(recorded.inputs, [{ name: "password", secret: true }]);
    const email = recorded.steps[2];
    assert.ok(email?.type === "type" && email.target.selectors.length >= 4);
    assert.deepEqual(email.target.selectors.slice(0, 3), [
      { kind: "css", value: "#mail" },
      { kind: "css", value: 'input[name="email"]' },
      { kind: "label", value: "Email" },
    ]);
    await replay(recorded, "#result", { password: "s3cret!" });
    const sent = new URL(site.requests.at(-1) ?? "", SITE).searchParams;
    assert.deepEqual(Object.fromEntries(sent), {
      name: "Ada L",
      email: "ada@example.com",
      password: "s3cret!",
      plan: "l",
      news: "yes",
      pay: "bill",
      note: "one\r\ntwo",
    });
  });

  test("Enter in a field, once, although the browser also clicks the button", async () => {
    const recorded = await ext.record(`${SITE}/search`, async (page) => {
      await page.getByLabel("Search").fill("");
      await page.getByLabel("Search").pressSequentially("green tea");
      await page.keyboard.press("Enter");
      await page.waitForURL("**/search?q=**");
    });
    assert.deepEqual(outline(recorded), ["open", "type green tea", "press"]);
    assert.equal(await replay(recorded, "#echo"), "green tea");
  });

  test("links that lead to pages with the same link", async () => {
    const recorded = await ext.record(`${SITE}/shop`, async (page) => {
      await page.getByText("Next").click();
      await page.waitForURL("**page=2**");
      await page.getByText("Next").click();
      await page.waitForURL("**/done**");
    });
    assert.deepEqual(outline(recorded), ["open", "click", "click"]);
    const from = site.requests.length;
    assert.equal(await replay(recorded, "#result"), "Welcome end");
    assert.deepEqual(site.requests.slice(from), [
      "/shop",
      "/shop?page=2&slow=400",
      "/done?name=end",
    ]);
  });

  test("an address typed during the recording", async () => {
    const recorded = await ext.record(`${SITE}/tabs`, async (page) => {
      await page.locator("#here").click();
      await page.goto(`${SITE}/search?q=x`);
    });
    assert.deepEqual(outline(recorded), ["open", "click", "open"]);
  });

  test("double clicks and editable text", async () => {
    const recorded = await ext.record(`${SITE}/clicks`, async (page) => {
      await page.getByText("Double").dblclick();
      await page.locator("#editor").click();
      await page.keyboard.type("hello there");
    });
    assert.deepEqual(outline(recorded), [
      "open",
      "dblclick",
      "type hello there",
    ]);
    assert.equal(await replay(recorded, "#count"), "1");
    const page = ext.context.pages().at(-1);
    assert.equal(await page?.locator("#editor").innerText(), "hello there");
  });

  test("same-origin, cross-origin, nested and inline iframes", async () => {
    const recorded = await ext.record(`${SITE}/frames`, async (page) => {
      const card = page.frameLocator("[title=Card]");
      await card.getByLabel("Holder").pressSequentially("Grace");
      const inner = page.frameLocator("#outer").frameLocator("[name=inner]");
      await inner.getByText("Press").click();
      await page.frameLocator("[title=Inline]").getByText("Inline").click();
    });
    assert.deepEqual(outline(recorded), [
      "open",
      "type Grace",
      "click",
      "click",
    ]);
    const [, card, inner] = recorded.steps;
    assert.ok(card?.type === "type" && inner?.type === "click");
    assert.equal(card.target.frames?.length, 1);
    assert.deepEqual(
      inner.target.frames?.map((f) => f[0]?.value),
      ["#outer", 'iframe[name="inner"]'],
    );
    assert.equal(
      await replay(recorded, "#out", {}, ["#outer", "iframe"]),
      "deep",
    );
    const page = ext.context.pages().at(-1);
    assert.equal(
      await page?.frameLocator("[title=Card]").locator("#seen").innerText(),
      "Grace",
    );
    assert.equal(
      await page?.frameLocator("[title=Inline]").locator("button").innerText(),
      "Inline pressed",
    );
  });

  test("nested open shadow roots, the second of two equal ones", async () => {
    const recorded = await ext.record(`${SITE}/shadow`, async (page) => {
      const second = page.locator("my-panel").nth(1);
      await second.locator("input").pressSequentially("X1");
      await second.locator("button").click();
    });
    assert.deepEqual(outline(recorded), ["open", "type X1", "click"]);
    assert.match(firstSelector(recorded.steps[2])?.value ?? "", / >>> .* >>> /);
    const output = "my-panel:nth-of-type(2) >>> my-field >>> output";
    assert.equal(await replay(recorded, output), "applied X1");
  });

  test("a link that opens a new tab", async () => {
    const recorded = await ext.record(`${SITE}/tabs`, async (page) => {
      const opening = page.context().waitForEvent("page");
      await page.getByText("Open details").click();
      const second = await opening;
      await second.locator("tabrote-bar").waitFor({ state: "attached" });
      await second.locator("#result").click();
    });
    assert.deepEqual(outline(recorded), ["open", "click", "tab", "click"]);
    assert.equal(await replay(recorded, "#result"), "Welcome second");
  });

  test("reading text and lists with the bar", async () => {
    const recorded = await ext.record(`${SITE}/shop`, async (page) => {
      // The bar is in a closed shadow root, so its buttons are found by position.
      const press = async (x: number) => {
        const bar = page.viewportSize() ?? { width: 0, height: 0 };
        await page.mouse.click(bar.width / 2 + x, bar.height - 36);
        await sleep(200);
      };
      await press(20);
      await page.locator("#page").click();
      await sleep(200);
      await press(105);
      await page.locator("#products td").nth(3).hover();
      assert.equal(await page.locator("tabrote-mark").count(), 3);
      await page.locator("#products td").nth(3).click();
      await sleep(200);
    });
    assert.deepEqual(outline(recorded), ["open", "extract", "extract"]);
    const run = await ext.run(recorded);
    assert.deepEqual(run.rows[0]?.records, [
      { page: "1", value: "Kettle" },
      { page: "1", value: "Lamp" },
      { page: "1", value: "Desk, oak" },
    ]);
  });

  test("events made by a page script are not recorded", async () => {
    const recorded = await ext.record(`${SITE}/form`, async (page) => {
      await page.evaluate(() =>
        document.querySelector<HTMLElement>("h1")?.click(),
      );
      await page.getByLabel("Card").check();
    });
    assert.deepEqual(outline(recorded), ["open", "check"]);
  });

  test("no code of the extension runs in a tab that is not recorded", async () => {
    const other = await ext.context.newPage();
    await other.goto(`${SITE}/form`);
    await ext.record(`${SITE}/form`, async (page) => {
      await other.reload();
      await other.getByLabel("Full name").fill("private");
      await page.bringToFront();
      await page.getByLabel("Card").check();
    });
    assert.equal(await other.locator("tabrote-bar").count(), 0);
    assert.ok(!JSON.stringify(await ext.local()).includes("private"));
  });

  test("a second recording is refused, an empty one is not saved", async () => {
    const page = await ext.context.newPage();
    await page.goto("about:blank");
    await page.bringToFront();
    const count = Object.keys((await ext.local()).workflows ?? {}).length;
    await ext.ask({ from: "ui", type: "record" });
    const second = await ext.send({ from: "ui", type: "record" });
    assert.deepEqual(second, {
      ok: false,
      error: "A recording is already running.",
    });
    await ext.ask({ from: "ui", type: "stop-recording" });
    assert.equal(
      Object.keys((await ext.local()).workflows ?? {}).length,
      count,
    );
  });
});
