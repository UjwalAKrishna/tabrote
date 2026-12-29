/** The workflow format. Everything stored, imported or exported passes through `parseWorkflow`. */

import { pairs } from "./loops.ts";

export type SelectorKind = "css" | "text" | "label" | "xpath";

export interface Selector {
  kind: SelectorKind;
  /** For css, ` >>> ` steps into the open shadow root of the element before it. */
  value: string;
  /** Limits a text selector to one tag name. */
  tag?: string;
}

export interface Target {
  /** Tried in order. */
  selectors: Selector[];
  /** One entry per nested iframe, outermost first: the selectors of the iframe element. */
  frames?: Selector[][];
  /** Take the first match instead of requiring exactly one. */
  first?: boolean;
  /** Id of a loop over elements around the step. The selectors look inside the element of its pass. */
  within?: string;
}

/** Rows that belong to the workflow, read from a CSV file. */
export interface LoopTable {
  columns: string[];
  rows: string[][];
}

/**
 * An open tab of the run: its position in the order they opened, or its whole address or title, in
 * which a star stands for any text.
 */
export type TabChoice = { index: number } | { url: string } | { title: string };

/** Pixels from the left and from the top. */
export interface Point {
  x: number;
  y: number;
}

interface StepBase {
  id: string;
  note?: string;
  timeoutMs?: number;
  /** A failure is recorded, and the run goes on. */
  optional?: boolean;
}

export type Step = StepBase &
  (
    | { type: "open"; url: string; newTab?: boolean }
    | { type: "click" | "dblclick"; target: Target }
    | { type: "type"; target: Target; value: string }
    | { type: "select"; target: Target; options: string[] }
    | { type: "check"; target: Target; checked: boolean }
    | { type: "press"; target?: Target; key: string }
    | {
        type: "extract";
        target: Target;
        column: string;
        from: "text" | "value" | "attribute";
        attribute?: string;
        /** Every match, one result row each, instead of one element. */
        all?: boolean;
      }
    | { type: "wait"; ms: number }
    | { type: "waitFor"; target: Target; state: "visible" | "hidden" }
    | {
        /** With neither `to` nor `by`: to the element, or without one to the end of the page. */
        type: "scroll";
        /** With `to` or `by`: scroll inside this element instead of the page. */
        target?: Target;
        to?: Point;
        by?: Point;
      }
    | ({ type: "tab" } & TabChoice)
    /** Without a choice, the current tab. An address or a title closes every tab that matches. */
    | { type: "close" }
    | ({ type: "close" } & TabChoice)
    | ({
        /** Repeats the steps up to its `end`. */
        type: "loop";
        /** Holds the number of the pass inside the loop. */
        name?: string;
      } & (
        | { over: "count"; times: number; from?: number }
        | { over: "elements"; target: Target; max?: number }
        | { over: "rows"; table: LoopTable }
      ))
    | { type: "end" }
  );

export type Loop = Extract<Step, { type: "loop" }>;

export type StepType = Step["type"];

export interface Input {
  name: string;
  /** Used when a run does not supply the value. */
  value?: string;
  /** Hidden in the editor and in results, and left out of exported files. */
  secret?: boolean;
}

export type Schedule =
  | { kind: "interval"; minutes: number }
  | { kind: "weekly"; days: number[]; time: string };

export interface Workflow {
  id: string;
  name: string;
  steps: Step[];
  inputs: Input[];
  timeoutMs: number;
  schedule?: Schedule;
  updatedAt: number;
}

export const DEFAULT_TIMEOUT = 10_000;
export const MAX_TIMEOUT = 300_000;
export const MAX_WAIT = 600_000;
/** Passes of all loops together in one run. */
export const MAX_PASSES = 10_000;
const MAX_TABLE_TEXT = 1_000_000;

export const newId = (): string => crypto.randomUUID().slice(0, 8);

export class FormatError extends Error {}

type Json = Record<string, unknown>;

const fail = (where: string, problem: string): never => {
  throw new FormatError(`${where}: ${problem}`);
};

function object(value: unknown, where: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return fail(where, "must be an object");
  return value as Json;
}

function text(value: unknown, where: string, max = 100_000): string {
  if (typeof value !== "string") return fail(where, "must be text");
  if (value.length > max) return fail(where, `is longer than ${max}`);
  return value;
}

function filled(value: unknown, where: string, max = 10_000): string {
  const result = text(value, where, max);
  return result.trim() === "" ? fail(where, "is empty") : result;
}

function whole(value: unknown, where: string, min: number, max: number) {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max)
    return fail(where, `must be a whole number from ${min} to ${max}`);
  return Number(value);
}

function list(value: unknown, where: string, max: number): unknown[] {
  if (!Array.isArray(value)) return fail(where, "must be a list");
  if (value.length > max) return fail(where, `has more than ${max} entries`);
  return value;
}

/** True for addresses a workflow may open. Placeholders are checked again when they are filled in. */
export function isWebUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  return /^https?:$/.test(new URL(url).protocol);
}

function parseSelectors(value: unknown, where: string): Selector[] {
  const entries = list(value, where, 20);
  if (entries.length === 0) fail(where, "needs at least one selector");
  return entries.map((entry, i) => {
    const at = `${where}[${i}]`;
    const raw = object(entry, at);
    const kind = raw.kind;
    if (
      kind !== "css" &&
      kind !== "text" &&
      kind !== "label" &&
      kind !== "xpath"
    )
      return fail(at, "kind must be css, text, label or xpath");
    const selector: Selector = {
      kind,
      value: filled(raw.value, `${at}.value`),
    };
    if (raw.tag !== undefined) {
      selector.tag = filled(raw.tag, `${at}.tag`, 100);
      if (!/^[a-z][\w.-]*$/i.test(selector.tag))
        fail(`${at}.tag`, "is not a tag name");
    }
    return selector;
  });
}

function parseTarget(value: unknown, where: string): Target {
  const raw = object(value, where);
  const target: Target = {
    selectors: parseSelectors(raw.selectors, `${where}.selectors`),
  };
  if (raw.frames !== undefined) {
    const frames = list(raw.frames, `${where}.frames`, 10);
    if (frames.length > 0)
      target.frames = frames.map((f, i) =>
        parseSelectors(f, `${where}.frames[${i}]`),
      );
  }
  if (raw.first === true) target.first = true;
  if (raw.within !== undefined) {
    target.within = filled(raw.within, `${where}.within`, 64);
    if (target.frames)
      fail(where, "cannot name an iframe inside the element of a loop");
  }
  return target;
}

function parseTable(value: unknown, where: string): LoopTable {
  const raw = object(value, where);
  const columns = list(raw.columns, `${where}.columns`, 200).map((name, i) =>
    columnName(name, `${where}.columns[${i}]`),
  );
  if (new Set(columns).size !== columns.length)
    fail(`${where}.columns`, "has two columns with the same name");
  let size = 0;
  const rows = list(raw.rows, `${where}.rows`, MAX_PASSES).map((row, i) => {
    const at = `${where}.rows[${i}]`;
    const cells = list(row, at, 200).map((cell) => text(cell, at));
    if (cells.length !== columns.length)
      fail(at, `must have ${columns.length} cells`);
    size += cells.reduce((sum, cell) => sum + cell.length, 0);
    return cells;
  });
  if (size > MAX_TABLE_TEXT)
    fail(where, `has more than ${MAX_TABLE_TEXT} characters`);
  return { columns, rows };
}

function parsePoint(value: unknown, where: string): Point {
  const raw = object(value, where);
  const part = (name: "x" | "y") =>
    raw[name] === undefined
      ? 0
      : whole(raw[name], `${where}.${name}`, -1e9, 1e9);
  return { x: part("x"), y: part("y") };
}

function parseTabChoice(raw: Json, where: string): TabChoice {
  if (raw.url !== undefined)
    return { url: filled(raw.url, `${where}.url`).trim() };
  if (raw.title !== undefined)
    return { title: filled(raw.title, `${where}.title`).trim() };
  return { index: whole(raw.index, `${where}.index`, 0, 50) };
}

function parseLoop(raw: Json, where: string): Omit<Loop, "id"> {
  const shared = {
    type: "loop" as const,
    ...(raw.name === undefined
      ? {}
      : { name: columnName(raw.name, `${where}.name`) }),
  };
  switch (raw.over) {
    case "count":
      return {
        ...shared,
        over: "count",
        times: whole(raw.times, `${where}.times`, 1, MAX_PASSES),
        ...(raw.from === undefined
          ? {}
          : { from: whole(raw.from, `${where}.from`, -1e9, 1e9) }),
      } as Omit<Loop, "id">;
    case "elements":
      return {
        ...shared,
        over: "elements",
        target: parseTarget(raw.target, `${where}.target`),
        ...(raw.max === undefined
          ? {}
          : { max: whole(raw.max, `${where}.max`, 1, MAX_PASSES) }),
      } as Omit<Loop, "id">;
    case "rows":
      return {
        ...shared,
        over: "rows",
        table: parseTable(raw.table, `${where}.table`),
      } as Omit<Loop, "id">;
    default:
      return fail(`${where}.over`, "must be count, elements or rows");
  }
}

export function parseStep(value: unknown, where = "step"): Step {
  const raw = object(value, where);
  const base: StepBase = {
    id: raw.id === undefined ? newId() : filled(raw.id, `${where}.id`, 64),
  };
  if (raw.note) base.note = text(raw.note, `${where}.note`, 1000);
  if (raw.timeoutMs !== undefined)
    base.timeoutMs = whole(raw.timeoutMs, `${where}.timeoutMs`, 0, MAX_TIMEOUT);
  if (raw.optional === true) base.optional = true;
  const target = () => parseTarget(raw.target, `${where}.target`);

  switch (raw.type) {
    case "open": {
      const url = filled(raw.url, `${where}.url`).trim();
      if (!url.startsWith("{{") && !/^https?:\/\//i.test(url))
        fail(`${where}.url`, "must start with http:// or https://");
      return {
        ...base,
        type: "open",
        url,
        ...(raw.newTab === true ? { newTab: true } : {}),
      };
    }
    case "click":
    case "dblclick":
      return { ...base, type: raw.type, target: target() };
    case "type":
      return {
        ...base,
        type: "type",
        target: target(),
        value: text(raw.value, `${where}.value`),
      };
    case "select":
      return {
        ...base,
        type: "select",
        target: target(),
        options: list(raw.options, `${where}.options`, 1000).map((o, i) =>
          text(o, `${where}.options[${i}]`),
        ),
      };
    case "check":
      if (typeof raw.checked !== "boolean")
        fail(`${where}.checked`, "must be true or false");
      return {
        ...base,
        type: "check",
        target: target(),
        checked: raw.checked === true,
      };
    case "press": {
      const key = text(raw.key, `${where}.key`, 40);
      if (key === "") fail(`${where}.key`, "is empty");
      return raw.target === undefined
        ? { ...base, type: "press", key }
        : { ...base, type: "press", key, target: target() };
    }
    case "extract": {
      const from = raw.from;
      if (from !== "text" && from !== "value" && from !== "attribute")
        return fail(`${where}.from`, "must be text, value or attribute");
      return {
        ...base,
        type: "extract",
        target: target(),
        column: columnName(raw.column, `${where}.column`),
        from,
        ...(from === "attribute"
          ? { attribute: filled(raw.attribute, `${where}.attribute`, 200) }
          : {}),
        ...(raw.all === true ? { all: true } : {}),
      };
    }
    case "wait":
      return {
        ...base,
        type: "wait",
        ms: whole(raw.ms, `${where}.ms`, 0, MAX_WAIT),
      };
    case "waitFor":
      if (raw.state !== "visible" && raw.state !== "hidden")
        return fail(`${where}.state`, "must be visible or hidden");
      return { ...base, type: "waitFor", target: target(), state: raw.state };
    case "scroll":
      if (raw.to !== undefined && raw.by !== undefined)
        fail(where, "cannot scroll to a position and by a distance");
      return {
        ...base,
        type: "scroll",
        ...(raw.target === undefined ? {} : { target: target() }),
        ...(raw.to === undefined
          ? {}
          : { to: parsePoint(raw.to, `${where}.to`) }),
        ...(raw.by === undefined
          ? {}
          : { by: parsePoint(raw.by, `${where}.by`) }),
      };
    case "tab":
      return { ...base, type: "tab", ...parseTabChoice(raw, where) };
    case "close":
      return raw.index === undefined &&
        raw.url === undefined &&
        raw.title === undefined
        ? { ...base, type: "close" }
        : { ...base, type: "close", ...parseTabChoice(raw, where) };
    case "loop":
      return { ...base, ...parseLoop(raw, where) } as Step;
    case "end":
      return { id: base.id, type: "end" };
    default:
      return fail(where, `unknown step type ${JSON.stringify(raw.type)}`);
  }
}

function columnName(value: unknown, where: string): string {
  const name = filled(value, where, 200).trim();
  return /[{}]/.test(name) ? fail(where, "cannot contain braces") : name;
}

function parseInputs(value: unknown, where: string): Input[] {
  const seen = new Set<string>();
  return list(value ?? [], where, 200).map((entry, i) => {
    const at = `${where}[${i}]`;
    const raw = object(entry, at);
    const input: Input = { name: columnName(raw.name, `${at}.name`) };
    if (seen.has(input.name)) fail(at, `repeats the name ${input.name}`);
    seen.add(input.name);
    if (raw.value !== undefined) input.value = text(raw.value, `${at}.value`);
    if (raw.secret === true) input.secret = true;
    return input;
  });
}

export function parseSchedule(value: unknown, where = "schedule"): Schedule {
  const raw = object(value, where);
  if (raw.kind === "interval")
    return {
      kind: "interval",
      minutes: whole(raw.minutes, `${where}.minutes`, 1, 43_200),
    };
  if (raw.kind !== "weekly") return fail(where, "unknown kind");
  const days = [
    ...new Set(
      list(raw.days, `${where}.days`, 7).map((d) =>
        whole(d, `${where}.days`, 0, 6),
      ),
    ),
  ].sort();
  if (days.length === 0) fail(`${where}.days`, "needs at least one day");
  const time = text(raw.time, `${where}.time`, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    fail(`${where}.time`, "must be HH:MM");
  return { kind: "weekly", days, time };
}

export function parseWorkflow(value: unknown, where = "workflow"): Workflow {
  const raw = object(value, where);
  const steps = list(raw.steps, `${where}.steps`, 2000).map((s, i) =>
    parseStep(s, `${where}, step ${i + 1}`),
  );
  if (new Set(steps.map((s) => s.id)).size !== steps.length)
    fail(where, "two steps have the same id");
  if (!pairs(steps)) fail(where, "a loop has no end, or an end has no loop");
  const workflow: Workflow = {
    id: raw.id === undefined ? newId() : filled(raw.id, `${where}.id`, 64),
    name: filled(raw.name, `${where}.name`, 200).trim(),
    steps,
    inputs: parseInputs(raw.inputs, `${where}.inputs`),
    timeoutMs: whole(
      raw.timeoutMs ?? DEFAULT_TIMEOUT,
      `${where}.timeoutMs`,
      0,
      MAX_TIMEOUT,
    ),
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
  };
  if (raw.schedule !== undefined)
    workflow.schedule = parseSchedule(raw.schedule, `${where}.schedule`);
  return workflow;
}

/** The text of an export file. Schedules and secret values stay on this device. */
export function toFile(workflows: Workflow[]): string {
  return `${JSON.stringify(
    {
      format: "tabrote",
      version: 1,
      workflows: workflows.map(({ name, steps, inputs, timeoutMs }) => ({
        name,
        timeoutMs,
        inputs: inputs.map((input) =>
          input.secret ? { name: input.name, secret: true } : input,
        ),
        // Stored objects lose their field order. Parsing puts it back, which keeps files comparable.
        steps: steps.map((step) => parseStep(step)),
      })),
    },
    null,
    2,
  )}\n`;
}

/** Reads an export file. Workflows get new ids, so an import never replaces anything. */
export function fromFile(data: unknown): Workflow[] {
  const raw = object(data, "file");
  if (raw.format !== "tabrote") fail("file", "is not a tabrote export");
  if (raw.version !== 1)
    fail("file", `has version ${String(raw.version)}, this release reads 1`);
  return list(raw.workflows, "workflows", 500).map((entry, i) => {
    const { schedule: _, ...workflow } = parseWorkflow(
      { ...object(entry, `workflow ${i + 1}`), id: undefined },
      `workflow ${i + 1}`,
    );
    return { ...workflow, updatedAt: Date.now() };
  });
}

/** The hosts a workflow opens, for the import preview. */
export function sitesOf(workflow: Workflow): string[] {
  const hosts = workflow.steps.flatMap((step) => {
    if (step.type !== "open") return [];
    const host = /^https?:\/\/([^/?#]*)/i.exec(step.url)?.[1];
    return [host || "an address filled in at run time"];
  });
  return [...new Set(hosts)];
}
