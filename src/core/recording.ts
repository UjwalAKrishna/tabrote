import {
  type Input,
  newId,
  parseStep,
  type Selector,
  type Step,
  type Workflow,
} from "./model.ts";

/** What the code in a page reports while a recording is on. */
export type RecorderEvent =
  | {
      kind: "step";
      /** Identifies the element for as long as the page lives. */
      key: string;
      step: Record<string, unknown>;
      /** The element was there before the last scrolling, so the step finds it without. */
      unscroll?: boolean;
      /** The typed value is private. Holds the name for the input that replaces it. */
      secret?: string;
    }
  | { kind: "dblclick"; key: string }
  | { kind: "notice"; text: string };

export interface Recording {
  title: string;
  /** Ids of the open browser tabs in the order they joined the recording. */
  tabs: number[];
  currentTab: number;
  /** Tabs used before the current one, latest last. */
  before: number[];
  steps: Step[];
  /** The element key of each step, "" where there is none. */
  keys: string[];
  inputs: Input[];
  /** Element key to the name of the input that stands for its private value. */
  secrets: Record<string, string>;
  notices: string[];
}

export function startRecording(
  tabId: number,
  url: string,
  title: string,
): Recording {
  const recording: Recording = {
    title,
    tabs: [tabId],
    currentTab: tabId,
    before: [],
    steps: [],
    keys: [],
    inputs: [],
    secrets: {},
    notices: [],
  };
  recordOpen(recording, tabId, url);
  return recording;
}

function push(recording: Recording, step: Step, key = ""): void {
  recording.steps.push(step);
  recording.keys.push(key);
}

function enterTab(recording: Recording, tabId: number): void {
  if (recording.currentTab === tabId) return;
  recording.before = [
    ...recording.before.filter((id) => id !== tabId),
    recording.currentTab,
  ];
  recording.currentTab = tabId;
  push(recording, {
    id: newId(),
    type: "tab",
    index: recording.tabs.indexOf(tabId),
  });
}

/** A recorded tab was closed, by the user or by its page. */
export function recordClose(recording: Recording, tabId: number): void {
  const index = recording.tabs.indexOf(tabId);
  if (index < 0) return;
  recording.tabs.splice(index, 1);
  recording.before = recording.before.filter((id) => id !== tabId);
  const current = tabId === recording.currentTab;
  // With the last tab the task is over.
  if (recording.tabs.length === 0) return;
  push(recording, {
    id: newId(),
    type: "close",
    ...(current ? {} : { index }),
  });
  // A replay goes on in the same tab, see Runner.leaveClosedTab.
  if (current)
    recording.currentTab =
      recording.before.pop() ?? (recording.tabs.at(-1) as number);
}

/** An address the user went to, as opposed to one that a click led to. */
export function recordOpen(
  recording: Recording,
  tabId: number,
  url: string,
): void {
  if (!/^https?:\/\//i.test(url)) return;
  enterTab(recording, tabId);
  // A literal address: braces would be read as a placeholder.
  const step: Step = {
    id: newId(),
    type: "open",
    url: url.replaceAll("{", "%7B").replaceAll("}", "%7D"),
  };
  if (recording.steps.at(-1)?.type === "open") {
    recording.steps.pop();
    recording.keys.pop();
  }
  push(recording, step);
}

function unique(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  let result = name;
  for (let i = 2; used.has(result); i++) result = `${name} ${i}`;
  return result;
}

export function recordEvent(
  recording: Recording,
  tabId: number,
  event: RecorderEvent,
  frames: Selector[][],
): void {
  if (event.kind === "notice") {
    const text = String(event.text).slice(0, 300);
    if (!recording.notices.includes(text)) recording.notices.push(text);
    return;
  }
  const { steps, keys } = recording;
  if (event.kind === "dblclick") {
    // The two clicks that make up a double click were recorded one by one.
    const [first, second] = steps.slice(-2);
    if (
      first?.type === "click" &&
      second?.type === "click" &&
      keys.slice(-2).every((k) => k === event.key)
    ) {
      steps.splice(-2, 2, { ...first, type: "dblclick" });
      keys.splice(-2, 2, event.key);
    }
    return;
  }

  const raw = { ...event.step, id: newId() } as Record<string, unknown>;
  if (frames.length > 0 && raw.target)
    raw.target = { ...(raw.target as object), frames };
  if (event.secret !== undefined) {
    let name = recording.secrets[event.key];
    if (!name) {
      name = unique(
        event.secret,
        recording.inputs.map((i) => i.name),
      );
      recording.secrets[event.key] = name;
      recording.inputs.push({ name, secret: true });
    }
    raw.value = `{{${name}}}`;
  }
  if (raw.type === "extract")
    raw.column = unique(
      String(raw.column),
      steps.flatMap((s) => (s.type === "extract" ? [s.column] : [])),
    );
  const step = parseStep(raw);
  enterTab(recording, tabId);
  const last = steps.at(-1);
  // Of several scrollings in a row the last position counts.
  if (
    last?.type === "scroll" &&
    (event.unscroll || (step.type === "scroll" && keys.at(-1) === event.key))
  ) {
    steps.pop();
    keys.pop();
  }
  if (step.type === "type" || step.type === "select") {
    // Typing arrives once per keystroke; a click that only gave the field focus adds nothing.
    while (
      keys.at(-1) === event.key &&
      (steps.at(-1)?.type === step.type || steps.at(-1)?.type === "click")
    ) {
      steps.pop();
      keys.pop();
    }
  }
  push(recording, step, event.key);
}

export function finishRecording(
  recording: Recording,
): Omit<Workflow, "timeoutMs"> {
  return {
    id: newId(),
    name: recording.title.trim().slice(0, 200) || "Recording",
    steps: recording.steps,
    inputs: recording.inputs,
    updatedAt: Date.now(),
  };
}
