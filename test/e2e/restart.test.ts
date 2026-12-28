import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  type Extension,
  launchExtension,
  sleep,
  until,
  workflow,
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

const runsOf = async (id: string) =>
  ((await ext.local()).runs ?? []).filter((run) => run.workflowId === id);

test("closing the browser ends a run, and a time missed while it was closed is made up for once", async () => {
  const open = { type: "open", url: `${SITE}/clicks` } as const;
  const long = await ext.save(workflow([open, { type: "wait", ms: 60_000 }]));
  const missed = await ext.save(
    workflow([open], { schedule: { kind: "interval", minutes: 30 } }),
  );
  await ext.start(long);
  await until(
    "the wait",
    async () => (await ext.session()).live?.stepId === "s1",
  );
  // Due in four seconds in place of 30 minutes. The browser is closed for six.
  await ext.editor.evaluate(async (id) => {
    const when = Date.now() + 4000;
    await chrome.storage.local.set({ due: { [id]: when } });
    await chrome.alarms.create(`schedule:${id}`, { when });
  }, missed.id);
  ext = await ext.restart(6000);

  const [made] = await until("the missed run", async () => {
    const runs = await runsOf(missed.id);
    return runs.some((run) => run.status !== "running") && runs;
  });
  assert.equal(made?.status, "ok");
  assert.equal(made?.trigger, "schedule");
  const [ended] = await runsOf(long.id);
  assert.equal(ended?.status, "interrupted");
  assert.match(ended?.error ?? "", /stopped the extension/);

  await sleep(2000);
  assert.equal((await runsOf(missed.id)).length, 1);
  const alarm = await ext.editor.evaluate(
    (name) => chrome.alarms.get(name),
    `schedule:${missed.id}`,
  );
  assert.ok((alarm?.scheduledTime ?? 0) - Date.now() > 28 * 60_000);
});
