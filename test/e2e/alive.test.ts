import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { SessionData } from "../../src/core/messages.ts";
import {
  launchExtension,
  sleep,
  until,
  workflow,
} from "../support/chromium.ts";

const DEBUG_PORT = 18890;

/**
 * Browsers stop an idle extension worker after 30 seconds, except while a debugger is attached
 * to it, which Playwright always does. Here only the editor page is attached.
 */
test("a pause longer than the idle limit does not lose the run", async () => {
  const known = await launchExtension();
  const { url } = known;
  await known.close();

  const extension = fileURLToPath(
    new URL("../../dist/extension", import.meta.url),
  );
  const profile = await mkdtemp(path.join(tmpdir(), "tabrote-alive-"));
  const browser = spawn(
    chromium.executablePath(),
    [
      "--headless=new",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--no-first-run",
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  try {
    const devtools = `http://127.0.0.1:${DEBUG_PORT}/json`;
    await until("the extension", async () => {
      const list = await fetch(`${devtools}/list`).catch(() => undefined);
      const targets = (await list?.json()) as { url: string }[] | undefined;
      return targets?.some((t) => t.url.startsWith(url));
    });
    const opened = await fetch(`${devtools}/new?${url}editor.html`, {
      method: "PUT",
    });
    const page = (await opened.json()) as { webSocketDebuggerUrl: string };
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve) =>
      socket.addEventListener("open", resolve, { once: true }),
    );
    let calls = 0;
    const evaluate = (expression: string) =>
      new Promise<unknown>((resolve) => {
        const id = ++calls;
        const listener = (event: MessageEvent) => {
          const reply = JSON.parse(String(event.data));
          if (reply.id !== id) return;
          socket.removeEventListener("message", listener);
          resolve(reply.result?.result?.value);
        };
        socket.addEventListener("message", listener);
        socket.send(
          JSON.stringify({
            id,
            method: "Runtime.evaluate",
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      });
    const ask = async (message: object) => {
      const request = JSON.stringify({ from: "ui", ...message });
      const reply = await evaluate(`chrome.runtime.sendMessage(${request})`);
      assert.deepEqual(reply && { ...reply, value: undefined }, {
        ok: true,
        value: undefined,
      });
    };
    const live = async () =>
      (
        (await evaluate("chrome.storage.session.get()")) as
          | SessionData
          | undefined
      )?.live;

    const flow = workflow([
      { type: "wait", ms: 1 },
      { type: "wait", ms: 2 },
    ]);
    await until(
      "the editor",
      async () =>
        (await evaluate("typeof chrome.storage?.session")) === "object",
    );
    await ask({ type: "save", workflow: flow });
    await ask({
      type: "run",
      options: { workflowId: flow.id, inputs: {}, debug: true },
    });
    await until("the pause", async () => (await live())?.phase === "paused");
    await sleep(45_000);
    await ask({ type: "command", command: "next", breakpoints: [] });
    await until(
      "the next step",
      async () => (await live())?.stepId === "s1",
      5000,
    );
    socket.close();
  } finally {
    browser.kill();
    await sleep(500);
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 300,
    });
  }
});
