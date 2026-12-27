import type { Command, RunOptions } from "../core/messages.ts";
import type { Step, Workflow } from "../core/model.ts";
import {
  type Diagnosis,
  diagnose,
  type Live,
  outputColumns,
  type RowResult,
  type Run,
  type StepResult,
  toRecords,
} from "../core/run.ts";
import { fillStep, missingInputs, type Values } from "../core/template.ts";
import {
  act,
  findFrame,
  follow,
  loadOf,
  NoAnswer,
  sleep,
  unfollow,
} from "./pages.ts";
import { getWorkflow, saveRun, setSession } from "./store.ts";

const POLL = 100;
/** Opening a page may take longer than finding an element in it. */
const PAGE_TIMEOUT = 30_000;
/** Time for a click to start a page load before the next step looks at the page. */
const SETTLE = 80;

class Stopped extends Error {}

class StepError extends Error {
  readonly diagnosis: Diagnosis;
  constructor(diagnosis: Diagnosis | string) {
    const full =
      typeof diagnosis === "string"
        ? { summary: diagnosis, selectors: [] }
        : diagnosis;
    super(full.summary);
    this.diagnosis = full;
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export type Trigger = Run["trigger"];

export class Runner {
  readonly run: Run;
  readonly live: Live;
  private workflow: Workflow;
  private readonly options: RunOptions;
  private windowId: number | undefined;
  /** Tabs of the run in the order they opened. */
  private tabs: number[] = [];
  private tab = 0;
  private stopReason: string | undefined;
  private stepping: boolean;
  private breakpoints: Set<string>;
  private resume: ((command: Command) => void) | undefined;
  private savedAt = 0;

  constructor(workflow: Workflow, options: RunOptions, trigger: Trigger) {
    this.workflow = workflow;
    this.options = options;
    this.stepping = options.debug === true && !options.breakpoints?.length;
    this.breakpoints = new Set(options.breakpoints);
    this.run = {
      id: crypto.randomUUID(),
      workflowId: workflow.id,
      name: workflow.name,
      trigger,
      status: "running",
      startedAt: Date.now(),
      inputColumns: [],
      outputColumns: outputColumns(workflow.steps),
      rows: [],
    };
    this.live = {
      runId: this.run.id,
      workflowId: workflow.id,
      phase: "running",
      debug: options.debug === true,
      row: 0,
      rowCount: options.csv?.rows.length ?? 1,
      failedRows: 0,
      steps: [],
    };
  }

  /** The tab the run is acting in, for choosing an element while paused. */
  get activeTab(): number {
    return this.tab;
  }
  get paused(): boolean {
    return this.live.phase === "paused";
  }

  stop(reason = "Stopped."): void {
    this.stopReason ??= reason;
    this.resume?.("stop");
  }

  command(command: Command, breakpoints: string[]): void {
    this.breakpoints = new Set(breakpoints);
    if (command === "stop") this.stop();
    else this.resume?.(command);
  }

  tabOpened(source: number, tabId: number): void {
    if (!this.tabs.includes(source)) return;
    this.tabs.push(tabId);
    follow(tabId);
  }

  tabClosed(tabId: number): void {
    if (tabId === this.tab) this.stop("The tab of the run was closed.");
  }

  async start(): Promise<Run> {
    // Extension calls keep the worker alive through long waits and pauses.
    const heartbeat = setInterval(
      () => void chrome.runtime.getPlatformInfo(),
      20_000,
    );
    const { csv, inputs } = this.options;
    const secret = new Set(
      this.workflow.inputs.filter((i) => i.secret).map((i) => i.name),
    );
    try {
      this.checkInputs();
      this.run.inputColumns = (csv?.columns ?? []).filter(
        (c) => !secret.has(c),
      );
      await saveRun(this.run);
      await this.publish();
      await this.openWindow();
      for (const [i, row] of (csv?.rows ?? [{}]).entries()) {
        this.live.row = i;
        this.live.steps = [];
        if (i > 0) await this.closeExtraTabs();
        const result = await this.runRow({ ...inputs, ...row });
        result.input = Object.fromEntries(
          this.run.inputColumns.map((name) => [name, row[name] ?? ""]),
        );
        this.run.rows.push(result);
        if (result.status === "failed") this.live.failedRows++;
        if (result.status === "stopped") throw new Stopped();
        if (result.status === "failed" && !this.options.keepGoing) break;
        if (csv && Date.now() - this.savedAt > 2000) {
          await saveRun(this.run);
          this.savedAt = Date.now();
        }
      }
      const failed = this.run.rows.find((row) => row.status === "failed");
      this.run.status = failed ? "failed" : "ok";
      if (failed?.error) this.run.error = failed.error;
    } catch (error) {
      this.run.status = this.stopReason === undefined ? "failed" : "stopped";
      this.run.error = this.stopReason ?? messageOf(error);
    } finally {
      this.run.finishedAt = Date.now();
      clearInterval(heartbeat);
      for (const tabId of this.tabs) unfollow(tabId);
      // A single run leaves its window open, so that the outcome can be seen.
      if (this.windowId !== undefined && this.run.trigger !== "manual")
        await chrome.windows.remove(this.windowId).catch(() => {});
      await saveRun(this.run).catch((error) => {
        console.error("The run could not be saved.", error);
      });
      await setSession({ live: undefined });
    }
    return this.run;
  }

  private checkInputs(): void {
    const { csv, inputs } = this.options;
    const missing = missingInputs(this.workflow).filter(
      (name) => !Object.hasOwn(inputs, name) && !csv?.columns.includes(name),
    );
    if (missing.length > 0)
      throw new Error(
        `There is no value for ${missing.map((n) => `{{${n}}}`).join(", ")}.`,
      );
  }

  private async openWindow(): Promise<void> {
    const window = await chrome.windows.create({
      url: "about:blank",
      focused: this.run.trigger !== "schedule",
    });
    const tabId = window?.tabs?.[0]?.id;
    if (window?.id === undefined || tabId === undefined)
      throw new Error("The browser did not open a window for the run.");
    this.windowId = window.id;
    this.tabs = [tabId];
    this.tab = tabId;
    // The empty page is loaded like any other. An address given to the tab before that has
    // finished can be dropped by the browser.
    const deadline = Date.now() + 5000;
    for (;;) {
      const tab = await chrome.tabs.get(tabId);
      if (
        (tab.status === "complete" && !tab.pendingUrl) ||
        Date.now() > deadline
      )
        break;
      await sleep(20);
    }
    follow(tabId);
  }

  private async closeExtraTabs(): Promise<void> {
    const [first, ...others] = this.tabs as [number, ...number[]];
    this.tab = first;
    this.tabs = [first];
    for (const tabId of others) {
      unfollow(tabId);
      await chrome.tabs.remove(tabId).catch(() => {});
    }
  }

  private publish(): Promise<void> {
    return setSession({ live: this.live });
  }

  private async runRow(given: Values): Promise<RowResult> {
    const results = this.live.steps;
    const extracted: Values = {};
    const finish = (status: RowResult["status"], error?: string): RowResult => {
      const notable =
        !this.options.csv ||
        status !== "ok" ||
        results.some((r) => r.used || r.status !== "ok");
      return {
        input: {},
        status,
        ...(error ? { error } : {}),
        records: toRecords(this.workflow.steps, results),
        steps: notable ? results.map(({ values: _, ...rest }) => rest) : [],
      };
    };
    let index = 0;
    /** The user has just asked for this step, so it is not held up again. */
    let asked = false;
    try {
      for (;;) {
        this.throwIfStopped();
        let step = this.workflow.steps[index];
        if (!step) break;
        this.live.stepId = step.id;
        if (
          !asked &&
          this.options.debug &&
          (this.stepping || this.breakpoints.has(step.id))
        ) {
          const command = await this.pause(this.values(given, extracted));
          [index, step] = await this.reload(index, step.id);
          if (!step) break;
          if (command === "skip") {
            results.push({ stepId: step.id, status: "skipped", ms: 0 });
            index++;
            continue;
          }
        }
        asked = false;
        const result = await this.runStep(step, this.values(given, extracted));
        // A stopped step has no outcome of its own.
        this.throwIfStopped();
        results[results.length - 1] = result;
        if (result.status === "ok" && step.type === "extract")
          extracted[step.column] = result.values?.[0] ?? "";
        if (result.status !== "failed") {
          index++;
          continue;
        }
        const error = `Step ${index + 1}: ${result.diagnosis?.summary ?? "failed"}`;
        if (!this.options.debug) return finish("failed", error);
        const command = await this.pause(this.values(given, extracted));
        [index, step] = await this.reload(index, step.id);
        if (command === "skip") index++;
        else asked = true;
        // Every other command tries the step again, with whatever was changed in it.
      }
      return finish("ok");
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
      return finish("stopped", this.stopReason);
    }
  }

  private values(given: Values, extracted: Values): Values {
    const stored = this.workflow.inputs.flatMap((i) =>
      i.value === undefined ? [] : [[i.name, i.value] as const],
    );
    return { ...Object.fromEntries(stored), ...given, ...extracted };
  }

  /** Reads the workflow again, because it can be edited during a pause. */
  private async reload(
    index: number,
    stepId: string,
  ): Promise<[number, Step | undefined]> {
    this.workflow = await getWorkflow(this.workflow.id);
    this.run.outputColumns = outputColumns(this.workflow.steps);
    const found = this.workflow.steps.findIndex((s) => s.id === stepId);
    const next = found < 0 ? index : found;
    return [next, this.workflow.steps[next]];
  }

  private async pause(values: Values): Promise<Command> {
    this.throwIfStopped();
    this.live.phase = "paused";
    const answer = new Promise<Command>((resolve) => {
      this.resume = resolve;
    });
    await this.publish();
    await this.highlight(values);
    const command = await answer;
    this.resume = undefined;
    this.live.phase = "running";
    this.throwIfStopped();
    this.stepping = command !== "continue";
    await this.clearHighlight();
    return command;
  }

  private marked: { tabId: number; frameId: number } | undefined;

  /** Shows the element of the next step. This is a help, so problems with it are not errors. */
  private async highlight(values: Values): Promise<void> {
    const step = this.workflow.steps.find((s) => s.id === this.live.stepId);
    if (!step || !("target" in step) || !step.target) return;
    try {
      const filled = fillStep(step, values);
      const target = "target" in filled ? filled.target : undefined;
      const place = await findFrame(this.tab, target);
      if (!("frameId" in place)) return;
      this.marked = { tabId: this.tab, frameId: place.frameId };
      await act(this.tab, place.frameId, "highlight", target, 1000);
    } catch {
      this.marked = undefined;
    }
  }

  private async clearHighlight(): Promise<void> {
    if (!this.marked) return;
    const { tabId, frameId } = this.marked;
    this.marked = undefined;
    await act(tabId, frameId, "highlight", undefined, 1000).catch(() => {});
  }

  private throwIfStopped(): void {
    if (this.stopReason !== undefined) throw new Stopped();
  }

  private async runStep(step: Step, values: Values): Promise<StepResult> {
    const started = performance.now();
    const done = (result: Omit<StepResult, "stepId" | "ms">): StepResult => ({
      stepId: step.id,
      ms: Math.round(performance.now() - started),
      ...result,
    });
    this.live.steps.push({ stepId: step.id, status: "running", ms: 0 });
    await this.publish();
    try {
      return done({ status: "ok", ...(await this.perform(step, values)) });
    } catch (error) {
      const diagnosis =
        error instanceof StepError
          ? error.diagnosis
          : { summary: messageOf(error), selectors: [] };
      return done({ status: step.optional ? "ignored" : "failed", diagnosis });
    }
  }

  private async perform(
    template: Step,
    values: Values,
  ): Promise<{ used?: number; values?: string[] }> {
    const step = fillStep(template, values);
    const timeout =
      step.timeoutMs ??
      Math.max(
        this.workflow.timeoutMs,
        step.type === "open" ? PAGE_TIMEOUT : 0,
      );
    const deadline = Date.now() + timeout;
    switch (step.type) {
      case "open":
        await this.open(step.url, deadline);
        return {};
      case "wait":
        await this.wait(step.ms);
        return {};
      case "tab": {
        await this.until(deadline, () => this.tabs[step.index] !== undefined);
        const tabId = this.tabs[step.index];
        if (tabId === undefined)
          throw new StepError(
            `Tab ${step.index + 1} did not open. The run has ${this.tabs.length}.`,
          );
        this.tab = tabId;
        await chrome.tabs.update(tabId, { active: true });
        await this.settle(deadline);
        return {};
      }
      default:
        return this.inPage(step, deadline);
    }
  }

  /** Tries a step in the page until it works or the time is up. */
  private async inPage(
    step: Step,
    deadline: number,
  ): Promise<{ used?: number; values?: string[] }> {
    const target = "target" in step ? step.target : undefined;
    let problem: Diagnosis = {
      summary: "The page did not become ready.",
      selectors: [],
    };
    for (;;) {
      this.throwIfStopped();
      const limit = Math.max(3000, deadline - Date.now());
      try {
        const place = await findFrame(this.tab, target);
        if ("missing" in place) {
          const inner = diagnose(place.selectors, place.missing);
          problem = {
            summary: `The step is inside an iframe that was not found${place.depth > 0 ? ` (level ${place.depth + 1})` : ""}. ${inner.summary}`,
            selectors: inner.selectors,
          };
        } else {
          const attempt = await act(
            this.tab,
            place.frameId,
            "attempt",
            step,
            limit,
          );
          if (attempt.ok) {
            if (!/^(extract|waitFor|scroll)$/.test(step.type))
              await this.settle(deadline);
            return {
              ...(target ? { used: attempt.used } : {}),
              ...(attempt.values ? { values: attempt.values } : {}),
            };
          }
          problem = diagnose(target?.selectors ?? [], attempt);
        }
      } catch (error) {
        // Repeating an action that may have happened could submit something twice.
        if (error instanceof NoAnswer) throw new StepError(error.message);
        const load = loadOf(this.tab);
        problem = {
          summary:
            load?.phase === "failed"
              ? `The page did not load (${load.error}): ${messageOf(error)}`
              : `The page could not be reached: ${messageOf(error)}`,
          selectors: [],
        };
      }
      if (Date.now() >= deadline) throw new StepError(problem);
      await sleep(POLL);
    }
  }

  private async open(url: string, deadline: number): Promise<void> {
    follow(this.tab).set(this.tab, { phase: "loading" });
    await chrome.tabs.update(this.tab, { url });
    await this.until(deadline, () => loadOf(this.tab)?.phase !== "loading");
    const load = loadOf(this.tab);
    if (load?.phase === "failed")
      throw new StepError(`The page did not load (${load.error}).`);
    if (load?.phase === "loading")
      throw new StepError("The page did not load in time.");
  }

  /** Lets a page load that the last action started get as far as the new document. */
  private async settle(deadline: number): Promise<void> {
    await sleep(SETTLE);
    await this.until(deadline, () => loadOf(this.tab)?.phase !== "loading");
  }

  private async wait(ms: number): Promise<void> {
    await this.until(Date.now() + ms, () => false);
  }

  private async until(deadline: number, test: () => boolean): Promise<void> {
    while (!test() && Date.now() < deadline) {
      this.throwIfStopped();
      await sleep(Math.min(POLL, Math.max(1, deadline - Date.now())));
    }
  }
}
