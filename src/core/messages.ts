import type { Conversion } from "./automa.ts";
import type { Selector, Step, Workflow } from "./model.ts";
import type { RecorderEvent } from "./recording.ts";
import type { Live } from "./run.ts";
import type { Values } from "./template.ts";

export type RecorderMode =
  "record" | "extract" | "list" | "pick" | "pick-list" | "off";

export interface RecorderState {
  mode: RecorderMode;
  steps: number;
  /** While choosing: the loop element around the step. */
  item?: { loop: string; index: number };
}

/** From the code in a page to the worker. */
export type PageMessage =
  | { from: "page"; type: "hello" }
  | { from: "page"; type: "event"; event: RecorderEvent }
  | { from: "page"; type: "mode"; mode: RecorderMode }
  | { from: "page"; type: "picked"; selectors: Selector[]; within?: string }
  | { from: "page"; type: "stop" };

/** From the worker to the code in a page. */
export type ToPage = { to: "page" } & RecorderState;

export type Command = "next" | "continue" | "retry" | "skip" | "stop";

export interface RunOptions {
  workflowId: string;
  inputs: Values;
  csv?: { columns: string[]; rows: Values[] };
  /** Go on with the next row after one has failed. */
  keepGoing?: boolean;
  debug?: boolean;
  breakpoints?: string[];
}

/** From the popup and the editor to the worker. */
export type UiMessage =
  | { from: "ui"; type: "record" }
  | { from: "ui"; type: "stop-recording" }
  | { from: "ui"; type: "save"; workflow: Workflow }
  | { from: "ui"; type: "delete"; id: string }
  | { from: "ui"; type: "run"; options: RunOptions }
  | { from: "ui"; type: "command"; command: Command; breakpoints: string[] }
  | { from: "ui"; type: "pick" }
  | { from: "ui"; type: "clear-runs"; workflowId: string };

export type Reply<T = unknown> =
  { ok: true; value: T } | { ok: false; error: string };

/** What the editor and the popup read from storage. */
export interface LocalData {
  workflows?: Record<string, Workflow>;
  runs?: import("./run.ts").Run[];
  /** When each schedule is due next. Browsers may forget alarms when they close. */
  due?: Record<string, number>;
}
export interface SessionData {
  recording?: { steps: Step[]; notices: string[] };
  live?: Live;
}

export type { Conversion };
