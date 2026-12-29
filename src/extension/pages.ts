/** Everything the worker does in tabs: running the page code and following page loads. */
import type { Selector, Target } from "../core/model.ts";
import type { Attempt } from "../core/run.ts";
import type { Actor } from "../page/actor.ts";

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The page took too long to answer. The action may have been carried out. */
export class NoAnswer extends Error {}

type Answer = { absent: true } | { error: string } | { value: unknown };

function call(name: keyof Actor, argument: unknown): Answer {
  const { tabroteActor } = globalThis as unknown as {
    tabroteActor?: Record<string, (argument: unknown) => unknown>;
  };
  const run = tabroteActor?.[name];
  if (!run) return { absent: true };
  try {
    return { value: run(argument ?? undefined) ?? null };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Calls a function of the actor in one frame. Rejects while the frame is being replaced. */
export async function act<K extends keyof Actor>(
  tabId: number,
  frameId: number,
  name: K,
  argument: Parameters<Actor[K]>[0],
  limit = 10_000,
): Promise<ReturnType<Actor[K]>> {
  const target = { tabId, frameIds: [frameId] };
  const ask = async (): Promise<Answer> => {
    const [result] = await chrome.scripting.executeScript({
      target,
      injectImmediately: true,
      func: call,
      args: [name, argument ?? null],
    });
    if (!result?.result) throw new Error("The frame is gone.");
    return result.result;
  };
  const work = async () => {
    let answer = await ask();
    if ("absent" in answer) {
      await chrome.scripting.executeScript({
        target,
        injectImmediately: true,
        files: ["actor.js"],
      });
      answer = await ask();
    }
    if ("absent" in answer) throw new Error("The page code did not start.");
    if ("error" in answer) throw new Error(answer.error);
    return answer.value as ReturnType<Actor[K]>;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new NoAnswer(
            "The page did not answer. A dialog such as alert() or confirm() may be open in it.",
          ),
        ),
      limit,
    );
  });
  try {
    return await Promise.race([work(), late]);
  } finally {
    clearTimeout(timer);
  }
}

export type Place =
  | { frameId: number }
  | {
      missing: Extract<Attempt, { ok: false }>;
      selectors: Selector[];
      depth: number;
    };

const positionOf = (tabId: number, frameId: number): Promise<number> =>
  act(tabId, frameId, "frameIndex", undefined, 3000).catch(() => -1);

/** Walks from the top frame through the iframes of a target. */
export async function findFrame(
  tabId: number,
  target: Target | undefined,
): Promise<Place> {
  let frameId = 0;
  for (const [depth, selectors] of (target?.frames ?? []).entries()) {
    const step = await act(tabId, frameId, "enterFrame", {
      selectors,
      ...(target?.first ? { first: true } : {}),
    });
    if ("ok" in step) return { missing: step, selectors, depth };
    const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
    const children = frames.filter((f) => f.parentFrameId === frameId);
    const positions = await Promise.all(
      children.map((f) => positionOf(tabId, f.frameId)),
    );
    const child = children[positions.indexOf(step.index)];
    if (!child) throw new Error("the iframe has not loaded");
    frameId = child.frameId;
  }
  return { frameId };
}

/** Selectors of the iframes around a frame, outermost first, or undefined if one is unknown. */
export async function pathToFrame(
  tabId: number,
  frameId: number,
): Promise<Selector[][] | undefined> {
  const path: Selector[][] = [];
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
  for (let id = frameId; id !== 0; ) {
    const parent = frames.find((f) => f.frameId === id)?.parentFrameId;
    if (parent === undefined || parent < 0) return undefined;
    const index = await positionOf(tabId, id);
    const selectors =
      index < 0 ? undefined : await act(tabId, parent, "describeFrame", index);
    if (!selectors || selectors.length === 0) return undefined;
    path.unshift(selectors);
    id = parent;
  }
  return path;
}

interface Load {
  phase: "loading" | "ready" | "failed";
  error?: string;
}

/** The state of the latest page load in the top frame of each followed tab. */
const loads = new Map<number, Load>();

export const follow = (tabId: number) => loads.set(tabId, { phase: "ready" });
export const unfollow = (tabId: number) => loads.delete(tabId);
export const loadOf = (tabId: number) => loads.get(tabId);

const topFrame =
  (load: Load | ((details: { error?: string }) => Load)) =>
  (details: { tabId: number; frameId: number; error?: string }) => {
    if (details.frameId === 0 && loads.has(details.tabId))
      loads.set(
        details.tabId,
        typeof load === "function" ? load(details) : load,
      );
  };

export function listenToLoads(): void {
  const { webNavigation } = chrome;
  webNavigation.onBeforeNavigate.addListener(topFrame({ phase: "loading" }));
  webNavigation.onDOMContentLoaded.addListener(topFrame({ phase: "ready" }));
  webNavigation.onReferenceFragmentUpdated.addListener(
    topFrame({ phase: "ready" }),
  );
  webNavigation.onErrorOccurred.addListener(
    topFrame((details) => ({
      phase: "failed",
      error: details.error ?? "unknown error",
    })),
  );
}
