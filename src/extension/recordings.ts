import type {
  PageMessage,
  RecorderMode,
  RecorderState,
  ToPage,
} from "../core/messages.ts";
import { DEFAULT_TIMEOUT, type Selector } from "../core/model.ts";
import {
  finishRecording,
  type Recording,
  recordClose,
  recordEvent,
  recordOpen,
  startRecording,
} from "../core/recording.ts";
import { pathToFrame } from "./pages.ts";
import { setSession, updateWorkflows } from "./store.ts";

interface Saved {
  recording: Recording;
  mode: RecorderMode;
}

/** The worker can be stopped at any time, so the recording lives in session storage. */
const KEY = "recorder";
const load = async (): Promise<Saved | undefined> =>
  (await chrome.storage.session.get(KEY))[KEY] as Saved | undefined;

async function save(saved: Saved): Promise<void> {
  const { steps, notices } = saved.recording;
  await chrome.storage.session.set({ [KEY]: saved });
  await setSession({ recording: { steps, notices } });
}

/** Events are handled strictly in the order they arrive. */
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch((error) => console.error("Recording:", error));
  return result;
}

const stateOf = ({ recording, mode }: Saved): RecorderState => ({
  mode,
  steps: recording.steps.length,
});

async function tell(tabId: number, state: RecorderState): Promise<void> {
  const message: ToPage = { to: "page", ...state };
  await chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

const tellAll = (saved: Saved, state = stateOf(saved)) =>
  Promise.all(saved.recording.tabs.map((tabId) => tell(tabId, state)));

/** Puts the recorder into a frame, or all frames of a tab. Pages that do not allow it are left out. */
export async function injectRecorder(
  tabId: number,
  frameId?: number,
): Promise<void> {
  await chrome.scripting
    .executeScript({
      target:
        frameId === undefined
          ? { tabId, allFrames: true }
          : { tabId, frameIds: [frameId] },
      files: ["recorder.js"],
      injectImmediately: true,
    })
    .catch(() => {});
}

async function showBadge(on: boolean): Promise<void> {
  await chrome.action.setBadgeBackgroundColor({ color: "#e5484d" });
  await chrome.action.setBadgeText({ text: on ? "REC" : "" });
}

export const beginRecording = (): Promise<void> =>
  inOrder(async () => {
    if (await load()) throw new Error("A recording is already running.");
    const [tab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    if (tab?.id === undefined) throw new Error("There is no tab to record.");
    const url = tab.url ?? "";
    if (url.startsWith("https://chromewebstore.google.com/"))
      throw new Error("The browser does not let extensions run on its store.");
    const recording = startRecording(tab.id, url, tab.title ?? "");
    await save({ recording, mode: "record" });
    await showBadge(true);
    await injectRecorder(tab.id);
  });

/** Saves the recording as a workflow and gives its id, or undefined if it is empty. */
export const endRecording = (): Promise<string | undefined> =>
  inOrder(async () => {
    const saved = await load();
    if (!saved) return undefined;
    await chrome.storage.session.remove(KEY);
    await setSession({ recording: undefined });
    await showBadge(false);
    await tellAll(saved, { mode: "off", steps: 0 });
    if (saved.recording.steps.length === 0) return undefined;
    const workflow = {
      ...finishRecording(saved.recording),
      timeoutMs: DEFAULT_TIMEOUT,
    };
    await updateWorkflows((all) => {
      all[workflow.id] = workflow;
    });
    return workflow.id;
  });

const framePaths = new Map<string, Selector[][]>();

async function pathOf(tabId: number, frameId: number, documentId: string) {
  if (frameId === 0) return [];
  const known = framePaths.get(documentId);
  if (known) return known;
  const path = await pathToFrame(tabId, frameId).catch(() => undefined);
  if (path) framePaths.set(documentId, path);
  return path;
}

type FromPage = Exclude<PageMessage, { type: "picked" | "stop" }>;

/** Handles a message of the recorder. The answer to "hello" tells the page what to do. */
export const onRecorderMessage = (
  message: FromPage,
  tabId: number,
  frameId: number,
  documentId: string,
): Promise<RecorderState> =>
  inOrder(async () => {
    const saved = await load();
    if (!saved?.recording.tabs.includes(tabId))
      return { mode: "off", steps: 0 };
    if (message.type === "hello") {
      // Known early, because the parent page may be gone when the first step arrives.
      await pathOf(tabId, frameId, documentId);
      return stateOf(saved);
    }
    if (message.type === "mode") saved.mode = message.mode;
    else {
      const path = await pathOf(tabId, frameId, documentId);
      recordEvent(
        saved.recording,
        tabId,
        path
          ? message.event
          : {
              kind: "notice",
              text: "A step in an iframe was left out, because the iframe could not be identified.",
            },
        path ?? [],
      );
    }
    await save(saved);
    const state = stateOf(saved);
    // Every frame has to know the mode; the step count is only shown in the top one.
    await tellAll(saved, state);
    return state;
  });

export function listenToRecordedTabs(): void {
  const { webNavigation } = chrome;
  chrome.tabs.onRemoved.addListener((tabId) => {
    void inOrder(async () => {
      const saved = await load();
      if (!saved?.recording.tabs.includes(tabId)) return;
      recordClose(saved.recording, tabId);
      await save(saved);
      await tellAll(saved);
    });
  });
  webNavigation.onCommitted.addListener((details) => {
    const { tabId, frameId, url, transitionType, transitionQualifiers } =
      details;
    void inOrder(async () => {
      const saved = await load();
      if (!saved?.recording.tabs.includes(tabId)) return;
      const byUser =
        transitionQualifiers.some((q) =>
          /^(from_address_bar|forward_back)$/.test(q),
        ) ||
        /^(typed|generated|keyword|auto_bookmark|reload)$/.test(transitionType);
      if (frameId === 0 && byUser) {
        recordOpen(saved.recording, tabId, url);
        await save(saved);
      }
      await injectRecorder(tabId, frameId);
    });
  });
  webNavigation.onCreatedNavigationTarget.addListener(
    ({ sourceTabId, tabId }) => {
      void inOrder(async () => {
        const saved = await load();
        if (!saved?.recording.tabs.includes(sourceTabId)) return;
        if (!saved.recording.tabs.includes(tabId))
          saved.recording.tabs.push(tabId);
        await save(saved);
        await injectRecorder(tabId);
      });
    },
  );
}
