import type {
  PageMessage,
  Reply,
  RunOptions,
  UiMessage,
} from "../core/messages.ts";
import { parseWorkflow } from "../core/model.ts";
import type { Run } from "../core/run.ts";
import { nextRun } from "../core/schedule.ts";
import { act, listenToLoads, pathToFrame } from "./pages.ts";
import {
  beginRecording,
  endRecording,
  injectRecorder,
  listenToRecordedTabs,
  onRecorderMessage,
} from "./recordings.ts";
import { Runner, type Trigger } from "./runner.ts";
import {
  getDue,
  getWorkflow,
  getWorkflows,
  setDue,
  setSession,
  updateRuns,
  updateWorkflows,
} from "./store.ts";

const EDITOR = "editor.html";
const ALARM = "schedule:";

let runner: Runner | undefined;
/** The tab in which the user is choosing an element for the paused step. */
let picking: number | undefined;
const waiting: string[] = [];

async function launch(options: RunOptions, trigger: Trigger): Promise<string> {
  if (runner) throw new Error("Another run is in progress.");
  const workflow = await getWorkflow(options.workflowId);
  if (workflow.steps.length === 0)
    throw new Error("The workflow has no steps.");
  if (runner) throw new Error("Another run is in progress.");
  const current = new Runner(workflow, options, trigger);
  runner = current;
  void current
    .start()
    .catch((error) => console.error("Run:", error))
    .finally(() => {
      runner = undefined;
      picking = undefined;
      const next = waiting.shift();
      if (next !== undefined) runScheduled(next);
    });
  return current.run.id;
}

function runScheduled(workflowId: string): void {
  launch({ workflowId, inputs: {} }, "schedule").catch((error) =>
    console.error("Scheduled run:", error),
  );
}

function runWhenFree(workflowId: string): void {
  if (!runner) runScheduled(workflowId);
  else if (!waiting.includes(workflowId)) waiting.push(workflowId);
}

async function setAlarm(id: string): Promise<void> {
  const { schedule } = (await getWorkflows())[id] ?? {};
  await chrome.alarms.clear(ALARM + id);
  const when = schedule && nextRun(schedule, new Date());
  await setDue(id, when);
  if (when) await chrome.alarms.create(ALARM + id, { when });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith(ALARM)) return;
  const id = alarm.name.slice(ALARM.length);
  void (async () => {
    await recovered;
    await setAlarm(id);
    if ((await getWorkflows())[id]?.schedule) runWhenFree(id);
  })();
});

/** Runs once each time the worker starts. Whatever was running then ended with the old worker. */
async function recover(): Promise<void> {
  await setSession({ live: undefined });
  await updateRuns((runs) =>
    runs.map(
      (run): Run =>
        run.status === "running" && run.id !== runner?.run.id
          ? {
              ...run,
              status: "interrupted",
              error: "The browser stopped the extension during this run.",
            }
          : run,
    ),
  );
  for (const { id, schedule } of Object.values(await getWorkflows())) {
    if (!schedule || (await chrome.alarms.get(ALARM + id))) continue;
    const due = await getDue(id);
    if (due === undefined) await setAlarm(id);
    // A time that passed while the browser was closed is made up for now.
    else
      await chrome.alarms.create(ALARM + id, {
        when: Math.max(due, Date.now()),
      });
  }
}
const recovered = recover().catch((error) => console.error("Start:", error));

async function openEditor(id: string | undefined): Promise<void> {
  const url = chrome.runtime.getURL(EDITOR) + (id ? `#${id}` : "");
  await chrome.tabs.create({ url });
}

async function handleUi(message: UiMessage): Promise<unknown> {
  await recovered;
  switch (message.type) {
    case "record":
      return beginRecording();
    case "stop-recording":
      return openEditor(await endRecording());
    case "save": {
      const workflow = parseWorkflow(message.workflow);
      await updateWorkflows((all) => {
        all[workflow.id] = { ...workflow, updatedAt: Date.now() };
      });
      return setAlarm(workflow.id);
    }
    case "delete":
      if (runner?.run.workflowId === message.id)
        throw new Error("Stop the run before deleting its workflow.");
      await updateWorkflows((all) => {
        delete all[message.id];
      });
      await updateRuns((runs) =>
        runs.filter((run) => run.workflowId !== message.id),
      );
      return setAlarm(message.id);
    case "run":
      return launch(message.options, message.options.csv ? "csv" : "manual");
    case "command":
      await cancelPicking();
      return runner?.command(message.command, message.breakpoints);
    case "pick": {
      if (!runner?.paused)
        throw new Error("An element can be chosen while a run is paused.");
      picking = runner.activeTab;
      await act(picking, 0, "highlight", undefined, 1000).catch(() => {});
      await injectRecorder(picking);
      const tab = await chrome.tabs.update(picking, { active: true });
      if (tab) await chrome.windows.update(tab.windowId, { focused: true });
      return undefined;
    }
    case "clear-runs":
      return updateRuns((runs) =>
        runs.filter(
          (run) =>
            run.workflowId !== message.workflowId || run.status === "running",
        ),
      );
  }
}

async function cancelPicking(): Promise<void> {
  if (picking === undefined) return;
  const tabId = picking;
  picking = undefined;
  await chrome.tabs
    .sendMessage(tabId, { to: "page", mode: "off", steps: 0 })
    .catch(() => {});
}

/** Puts the chosen element into the step the run is paused at. */
async function onPicked(
  { selectors, within }: Extract<PageMessage, { type: "picked" }>,
  tabId: number,
  frameId: number,
): Promise<void> {
  if (tabId !== picking || !runner) return;
  const { workflowId, stepId } = runner.live;
  await cancelPicking();
  const frames = await pathToFrame(tabId, frameId);
  if (!frames) throw new Error("The iframe could not be identified.");
  const workflow = await getWorkflow(workflowId);
  const changed = parseWorkflow({
    ...workflow,
    updatedAt: Date.now(),
    steps: workflow.steps.map((step) =>
      step.id === stepId && "target" in step
        ? {
            ...step,
            target: { selectors, ...(within ? { within } : { frames }) },
          }
        : step,
    ),
  });
  await updateWorkflows((all) => {
    all[workflowId] = changed;
  });
}

async function handlePage(
  message: PageMessage,
  tabId: number,
  frameId: number,
  documentId: string,
): Promise<unknown> {
  if (message.type === "stop") return openEditor(await endRecording());
  if (message.type === "picked") return onPicked(message, tabId, frameId);
  if (message.type === "hello" && tabId === picking)
    return runner?.choosing ?? { mode: "off", steps: 0 };
  return onRecorderMessage(message, tabId, frameId, documentId);
}

chrome.runtime.onMessage.addListener(
  (message: UiMessage | PageMessage, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message.from === "ui") {
      // Pages can only send messages through the code injected into them, which is never "ui".
      if (!sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
      handleUi(message).then(
        (value) => reply({ ok: true, value } satisfies Reply),
        (error) =>
          reply({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          } satisfies Reply),
      );
      return true;
    }
    const { tab, frameId, documentId } = sender;
    if (
      message.from !== "page" ||
      tab?.id === undefined ||
      frameId === undefined
    )
      return false;
    handlePage(message, tab.id, frameId, documentId ?? "").then(
      reply,
      (error) => {
        console.error("Page message:", error);
        reply(undefined);
      },
    );
    return true;
  },
);

chrome.webNavigation.onCreatedNavigationTarget.addListener(
  ({ sourceTabId, tabId }) => runner?.tabOpened(sourceTabId, tabId),
);
chrome.tabs.onRemoved.addListener((tabId) => runner?.tabClosed(tabId));
listenToLoads();
listenToRecordedTabs();
