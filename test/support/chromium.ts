import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BrowserContext,
  chromium,
  type Page,
  type Worker,
} from "playwright";
import type {
  Command,
  LocalData,
  Reply,
  RunOptions,
  SessionData,
  UiMessage,
} from "../../src/core/messages.ts";
import type { Step, Workflow } from "../../src/core/model.ts";
import type { Live, Run } from "../../src/core/run.ts";

type LaunchOptions = Parameters<typeof chromium.launchPersistentContext>[1];

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function until<T>(
  what: string,
  test: () => Promise<T | undefined | false>,
  ms = 20_000,
): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`Timed out: ${what}`);
}

export interface Extension {
  context: BrowserContext;
  /** The editor, kept open so that messages reach the worker as they do in real use. */
  editor: Page;
  url: string;
  worker: () => Promise<Worker>;
  local: () => Promise<LocalData>;
  session: () => Promise<SessionData>;
  /** Sends a message the way the editor does and gives the raw reply. */
  send: (message: UiMessage) => Promise<Reply>;
  ask: (message: UiMessage) => Promise<unknown>;
  save: (workflow: Workflow) => Promise<Workflow>;
  /** Starts a run and waits for its end. */
  run: (workflow: Workflow, options?: Partial<RunOptions>) => Promise<Run>;
  start: (workflow: Workflow, options?: Partial<RunOptions>) => Promise<string>;
  finished: (id: string) => Promise<Run>;
  paused: (test?: (live: Live) => boolean) => Promise<Live>;
  command: (command: Command, breakpoints?: string[]) => Promise<void>;
  /** Records what `act` does in a new tab and gives the workflow. */
  record: (
    url: string,
    act: (page: Page) => Promise<void>,
  ) => Promise<Workflow>;
  /** Closes the browser and starts it again with the same profile. */
  restart: (closedFor: number) => Promise<Extension>;
  /** Closes every page except the editor. */
  tidy: () => Promise<void>;
  close: () => Promise<void>;
}

/** Starts Chromium with the built extension, exactly as it ships. */
export async function launchExtension(
  options: LaunchOptions = {},
  used?: string,
): Promise<Extension> {
  const dir = fileURLToPath(new URL("../../dist/extension", import.meta.url));
  const profile =
    used ?? (await mkdtemp(path.join(tmpdir(), "tabrote-profile-")));
  const context = await chromium.launchPersistentContext(profile, {
    channel: process.env.CHANNEL ?? "chromium",
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
    timeout: 90_000,
    ...options,
  });
  const worker = async () =>
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 90_000 }));
  let url: string;
  let editor: Page;
  try {
    url = (await worker()).url().replace(/background\.js$/, "");
    editor = await context.newPage();
    await editor.goto(`${url}editor.html`);
  } catch (error) {
    // An open browser would keep the test process alive.
    await context.close();
    throw error;
  }

  const local = () =>
    editor.evaluate(() => chrome.storage.local.get()) as Promise<LocalData>;
  const session = () =>
    editor.evaluate(() => chrome.storage.session.get()) as Promise<SessionData>;
  const send = (message: UiMessage) =>
    editor.evaluate(
      (m) => chrome.runtime.sendMessage(m),
      message,
    ) as Promise<Reply>;
  const ask = async (message: UiMessage) => {
    const reply = await send(message);
    if (!reply.ok) throw new Error(reply.error);
    return reply.value;
  };
  const extension: Extension = {
    context,
    editor,
    url,
    worker,
    local,
    session,
    send,
    ask,
    async save(workflow) {
      await ask({ from: "ui", type: "save", workflow });
      return workflow;
    },
    async start(workflow, more = {}) {
      return (await ask({
        from: "ui",
        type: "run",
        options: { workflowId: workflow.id, inputs: {}, ...more },
      })) as string;
    },
    finished: (id) =>
      until(
        "the run to end",
        async () => {
          const run = (await local()).runs?.find((r) => r.id === id);
          return (
            run && run.status !== "running" && !(await session()).live && run
          );
        },
        40_000,
      ),
    async run(workflow, more) {
      await extension.save(workflow);
      return extension.finished(await extension.start(workflow, more));
    },
    paused: (test = () => true) =>
      until("the run to pause", async () => {
        const { live } = await session();
        return live?.phase === "paused" && test(live) && live;
      }),
    async command(command, breakpoints = []) {
      await ask({ from: "ui", type: "command", command, breakpoints });
    },
    async record(address, act) {
      const page = await context.newPage();
      await page.goto(address);
      await page.bringToFront();
      const before = new Set(Object.keys((await local()).workflows ?? {}));
      await ask({ from: "ui", type: "record" });
      await page.locator("tabrote-bar").waitFor({ state: "attached" });
      await act(page);
      await sleep(300);
      const editorTab = context.waitForEvent("page");
      await ask({ from: "ui", type: "stop-recording" });
      await (await editorTab).close();
      const all = Object.values((await local()).workflows ?? {});
      const workflow = all.find((w) => !before.has(w.id));
      if (!workflow) throw new Error("Nothing was recorded");
      return workflow;
    },
    async tidy() {
      for (const page of context.pages()) {
        // Edge opens a page of its own after a download, which cannot be closed.
        if (page !== editor && !page.url().startsWith("edge:"))
          await page.close();
      }
    },
    async restart(closedFor) {
      await context.close();
      await sleep(closedFor);
      return launchExtension(options, profile);
    },
    async close() {
      await context.close();
      await rm(profile, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    },
  };
  return extension;
}

let count = 0;
type Loose<T> = T extends unknown ? Omit<T, "id"> & { id?: string } : never;

export function workflow(
  steps: Loose<Step>[],
  more: Partial<Workflow> = {},
): Workflow {
  count++;
  return {
    id: `w${count}`,
    name: `Workflow ${count}`,
    steps: steps.map((step, i) => ({ id: `s${i}`, ...step }) as Step),
    inputs: [],
    timeoutMs: 1500,
    updatedAt: 0,
    ...more,
  };
}

export const css = (...values: string[]) => ({
  selectors: values.map((value) => ({ kind: "css" as const, value })),
});

/** The last page the run used. */
export const lastPage = (context: BrowserContext): Page =>
  context.pages().at(-1) as Page;
