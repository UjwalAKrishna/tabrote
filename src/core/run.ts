import type { Table } from "./csv.ts";
import type { Selector, Step } from "./model.ts";

/** What one selector found in the page. */
export interface Found {
  count: number;
  visible: number;
  /** The selector could not be evaluated. */
  error?: string;
}

/** Why an element could not be used, as seen by the code in the page. */
export type Obstacle =
  | { kind: "none" }
  | { kind: "hidden" }
  | { kind: "disabled" }
  | { kind: "readonly" }
  | { kind: "covered"; by: string }
  | { kind: "wrong"; element: string; needs: string }
  | { kind: "option"; wanted: string; available: string[] }
  | { kind: "unchanged" }
  | { kind: "present" }
  /** The list of a loop is not the one it started with. */
  | { kind: "changed"; before: number; now: number };

/** The element of a loop pass, for finding it again in the page. */
export interface Item {
  /** Id of the loop step. */
  loop: string;
  selectors: Selector[];
  index: number;
  /** Elements the loop found when it started. */
  count: number;
}

/** One attempt at a step, reported by the code in the page. */
export type Attempt =
  | {
      ok: true;
      used: number;
      values?: string[];
      count?: number;
      /** The page ends before the position to scroll to. Holds its present height. */
      short?: number;
    }
  | { ok: false; found: Found[]; obstacle: Obstacle };

export interface Diagnosis {
  summary: string;
  /** One line per selector of the step. */
  selectors: { selector: Selector; result: string }[];
}

export type StepStatus = "running" | "ok" | "failed" | "ignored" | "skipped";

export interface StepResult {
  stepId: string;
  status: StepStatus;
  ms: number;
  /** Position of the selector that worked. Above 0 means a fallback was needed. */
  used?: number;
  values?: string[];
  diagnosis?: Diagnosis;
  /** Passes a loop makes. */
  passes?: number;
  /** Elements a loop found. It may use fewer. */
  found?: number;
  /** How often a step inside a loop has run, and how many of its failures were passed over. */
  runs?: number;
  ignored?: number;
}

/** Where a run is in a loop. Passes count from 1. */
export interface PassState {
  stepId: string;
  pass: number;
  total: number;
}

export interface RowResult {
  /** Input cells of a CSV run, without the secret ones. */
  input: Record<string, string>;
  status: "ok" | "failed" | "stopped";
  error?: string;
  records: Record<string, string>[];
  /** Kept for rows that failed or needed a fallback, and for runs without a CSV. */
  steps: StepResult[];
}

export type RunStatus = "running" | "ok" | "failed" | "stopped" | "interrupted";

export interface Run {
  id: string;
  workflowId: string;
  name: string;
  trigger: "manual" | "csv" | "schedule";
  status: RunStatus;
  startedAt: number;
  finishedAt?: number;
  error?: string;
  inputColumns: string[];
  outputColumns: string[];
  rows: RowResult[];
}

/** The state of the run in progress, for the editor. */
export interface Live {
  runId: string;
  workflowId: string;
  phase: "running" | "paused";
  /** The step that runs next or is running. */
  stepId?: string;
  debug: boolean;
  row: number;
  rowCount: number;
  failedRows: number;
  /** The loops being run, outermost first. */
  passes: PassState[];
  steps: StepResult[];
}

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

function describeFound(found: Found, tried: boolean): string {
  if (found.error) return `invalid: ${found.error}`;
  if (found.count === 0) return "no match";
  const hidden = found.count - found.visible;
  if (found.count === 1)
    return hidden
      ? "1 match, not visible"
      : tried
        ? "1 match, chosen"
        : "1 match";
  return hidden
    ? `${found.count} matches, ${hidden} not visible`
    : `${found.count} matches`;
}

function summarize(found: Found[], obstacle: Obstacle): string {
  switch (obstacle.kind) {
    case "hidden":
      return "The element is on the page but not visible.";
    case "disabled":
      return "The element is disabled.";
    case "readonly":
      return "The field is read-only.";
    case "covered":
      return `Another element covers it: ${obstacle.by}.`;
    case "wrong":
      return `The selector leads to ${obstacle.element}, but this step needs ${obstacle.needs}.`;
    case "option":
      return `There is no option "${obstacle.wanted}". Available: ${obstacle.available.join(", ") || "none"}.`;
    case "unchanged":
      return "The box was clicked but did not change.";
    case "present":
      return "The element is still visible.";
    case "changed":
      return `The loop started with ${plural(obstacle.before, "element")} and the page has ${obstacle.now} now, so the element of this pass cannot be told apart.`;
    case "none":
  }
  if (found.every((f) => f.error)) return "No selector is valid.";
  if (found.some((f) => f.count > 1))
    return "No selector matches exactly one element, so it is not clear which one is meant.";
  return "No selector matches anything on the page.";
}

export function diagnose(
  selectors: Selector[],
  attempt: Extract<Attempt, { ok: false }>,
): Diagnosis {
  const chosen =
    attempt.obstacle.kind === "none"
      ? -1
      : attempt.found.findIndex((f) => f.count === 1);
  return {
    summary: summarize(attempt.found, attempt.obstacle),
    selectors: attempt.found.flatMap((found, i) => {
      const selector = selectors[i];
      return selector
        ? [{ selector, result: describeFound(found, i === chosen) }]
        : [];
    }),
  };
}

interface Scope {
  single: Record<string, string>;
  lists: Record<string, string[]>;
  /** Records of the loop passes inside this scope. */
  rows: Record<string, string>[];
}

const newScope = (): Scope => ({ single: {}, lists: {}, rows: [] });

function recordsOf({ single, lists, rows }: Scope): Record<string, string>[] {
  const length = Math.max(0, ...Object.values(lists).map((v) => v.length));
  const joined = Array.from({ length }, (_, i) =>
    Object.fromEntries(
      Object.entries(lists).map(([name, values]) => [name, values[i] ?? ""]),
    ),
  );
  const all = [...joined, ...rows].map((row) => ({ ...single, ...row }));
  return all.length === 0 && Object.keys(single).length > 0 ? [single] : all;
}

/**
 * Combines extracted columns into records. Lists are matched up by position, every pass of a loop
 * adds records of its own, and a single value is repeated on all records of its loop or run.
 */
export class Records {
  private readonly scopes: Scope[] = [newScope()];

  add(step: Extract<Step, { type: "extract" }>, values: string[]): void {
    const scope = this.scopes.at(-1) as Scope;
    if (step.all) scope.lists[step.column] = values;
    else scope.single[step.column] = values[0] ?? "";
  }

  enterPass(): void {
    this.scopes.push(newScope());
  }

  leavePass(): void {
    const scope = this.scopes.pop() as Scope;
    const outer = this.scopes.at(-1) as Scope;
    for (const row of recordsOf(scope)) outer.rows.push(row);
  }

  /** Everything so far, with passes that have not ended. */
  all(): Record<string, string>[] {
    let inner: Record<string, string>[] = [];
    for (const scope of this.scopes.toReversed())
      inner = recordsOf({ ...scope, rows: scope.rows.concat(inner) });
    return inner;
  }
}

export function outputColumns(steps: Step[]): string[] {
  return [
    ...new Set(
      steps.flatMap((step) => (step.type === "extract" ? [step.column] : [])),
    ),
  ];
}

/** The result file: input cells, extracted columns, then status and error of each CSV row. */
export function toTable(run: Run): Table {
  const taken = new Set(run.inputColumns);
  const fresh = (name: string) => {
    let result = name;
    for (let i = 2; taken.has(result); i++) result = `${name} (${i})`;
    taken.add(result);
    return result;
  };
  const outputs = run.outputColumns.map((name) => [name, fresh(name)] as const);
  const withStatus = run.trigger === "csv";
  const status = withStatus ? fresh("status") : "";
  const error = withStatus ? fresh("error") : "";
  const rows = run.rows.flatMap((row) => {
    const records =
      row.records.length > 0 ? row.records : withStatus ? [{}] : [];
    return records.map((record: Record<string, string>) => ({
      ...row.input,
      ...Object.fromEntries(
        outputs.map(([from, to]) => [to, record[from] ?? ""]),
      ),
      ...(withStatus ? { [status]: row.status, [error]: row.error ?? "" } : {}),
    }));
  });
  return {
    columns: [
      ...run.inputColumns,
      ...outputs.map(([, to]) => to),
      ...(withStatus ? [status, error] : []),
    ],
    rows,
  };
}

export function describeRun(run: Run): string {
  const records = run.rows.reduce((sum, row) => sum + row.records.length, 0);
  const failed = run.rows.filter((row) => row.status === "failed").length;
  const pieces = [];
  if (run.trigger === "csv") {
    pieces.push(plural(run.rows.length, "row"));
    if (failed > 0) pieces.push(`${failed} failed`);
  }
  if (run.outputColumns.length > 0) pieces.push(plural(records, "record"));
  return pieces.join(", ");
}
