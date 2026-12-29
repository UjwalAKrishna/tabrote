import { describePasses } from "../core/describe.ts";
import { loopsAround, nextAfter, pairs } from "../core/loops.ts";
import type { Command, RecorderState, RunOptions } from "../core/messages.ts";
import {
  type Loop,
  MAX_PASSES,
  type Selector,
  type Step,
  type TabChoice,
  type Target,
  type Workflow,
} from "../core/model.ts";
import {
  type Diagnosis,
  diagnose,
  type Item,
  type Live,
  outputColumns,
  Records,
  type RowResult,
  type Run,
  type StepResult,
} from "../core/run.ts";
import { choiceOf, describeTab, matchTabs } from "../core/tabs.ts";
import {
  fillStep,
  missingInputs,
  type Values,
  valuesOfPass,
} from "../core/template.ts";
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
/** Time for a page to answer a click or a scroll before the next step looks at it. */
const SETTLE = 80;
/** How long a page that is too short to scroll on may take to load more. */
const GROWTH = 1000;
const LOST =
  "The tab was closed, by the page or by you. Put a Close tab or a Switch tab step after the step that closes it.";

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

/** A loop that has been entered, as it was then. */
interface Running {
  loop: Loop;
  index: number;
  total: number;
  /** For a loop over elements: where they are. */
  item?: Omit<Item, "index">;
  frames?: Selector[][];
  /** Id of the loop whose element this one looks inside. */
  within?: string;
  /** Extracted values when the loop began. Each pass starts with them. */
  before: Values;
}

/** What the page said about a step that worked. */
type Outcome = Pick<StepResult, "used" | "values" | "passes" | "found">;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export type Trigger = Run["trigger"];

export class Runner {
  readonly run: Run;
  readonly live: Live;
  private workflow: Workflow;
  private readonly options: RunOptions;
  private windowId: number | undefined;
  /** Open tabs of the run in the order they opened. */
  private tabs: number[] = [];
  private tab = 0;
  /** Tabs the run was in before the current one, latest last. */
  private before: number[] = [];
  /** Nothing has been opened in the current tab. */
  private blank = true;
  /** The current tab has closed without a step for it. */
  private lost = false;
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
      passes: [],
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
  /** What the page is told when the user chooses an element for the paused step. */
  get choosing(): RecorderState {
    const step = this.workflow.steps.find((s) => s.id === this.live.stepId);
    const inner = this.running.findLast((r) => r.item);
    return {
      mode: step?.type === "loop" ? "pick-list" : "pick",
      steps: 0,
      ...(inner ? { item: { loop: inner.loop.id, index: inner.index } } : {}),
    };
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
    if (!this.tabs.includes(tabId)) return;
    this.forget([tabId]);
    if (this.tabs.length === 0) this.stop("The tab of the run was closed.");
    else if (tabId === this.tab) this.lost = true;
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
        this.run.status = "failed";
        this.run.error = `The results could not be saved: ${messageOf(error)}`;
        this.run.rows = [];
        return saveRun(this.run).catch(() => {});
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
    await this.emptyLoaded(tabId);
  }

  /**
   * Waits for the empty page of a new tab. An address given to the tab before that has loaded can be
   * dropped by the browser.
   */
  private async emptyLoaded(tabId: number): Promise<void> {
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

  private async openTab(): Promise<number> {
    const { id } = await chrome.tabs.create({
      ...(this.windowId === undefined ? {} : { windowId: this.windowId }),
      url: "about:blank",
    });
    if (id === undefined)
      throw new StepError("The browser did not open a tab.");
    this.tabs.push(id);
    await this.emptyLoaded(id);
    return id;
  }

  private forget(tabIds: number[]): void {
    this.tabs = this.tabs.filter((id) => !tabIds.includes(id));
    this.before = this.before.filter((id) => !tabIds.includes(id));
    for (const id of tabIds) unfollow(id);
  }

  private enter(tabId: number): void {
    if (!this.lost && tabId !== this.tab)
      this.before = [...this.before.filter((id) => id !== tabId), this.tab];
    this.tab = tabId;
    this.lost = false;
    this.blank = false;
  }

  /** Goes on in the tab the run was in before the one that closed. */
  private async leaveClosedTab(deadline: number): Promise<void> {
    const next = this.before.pop() ?? this.tabs.at(-1);
    if (next === undefined) return;
    this.tab = next;
    this.lost = false;
    await chrome.tabs.update(next, { active: true });
    await this.settle(deadline);
  }

  private async closeTabs(tabIds: number[], deadline: number): Promise<void> {
    const current = tabIds.includes(this.tab);
    // A window closes with its last tab, so an empty one takes its place.
    const last = this.tabs.every((id) => tabIds.includes(id));
    if (last) await this.openTab();
    this.forget(tabIds);
    if (current) {
      await this.leaveClosedTab(deadline);
      this.blank = last;
    }
    for (const id of tabIds) await chrome.tabs.remove(id).catch(() => {});
  }

  /** Waits until a tab of the run fits. */
  private async tabsFor(
    choice: TabChoice,
    deadline: number,
  ): Promise<[number, ...number[]]> {
    for (;;) {
      this.throwIfStopped();
      const ids = this.tabs;
      const open = await Promise.all(
        ids.map(async (id) => {
          const tab = await chrome.tabs.get(id).catch(() => undefined);
          return { url: tab?.url ?? "", title: tab?.title ?? "" };
        }),
      );
      const [first, ...others] = matchTabs(choice, open).map(
        (i) => ids[i] as number,
      );
      if (first !== undefined) return [first, ...others];
      if (Date.now() >= deadline) {
        if ("index" in choice)
          throw new StepError(
            `Tab ${choice.index + 1} did not open. The run has ${ids.length}.`,
          );
        const seen = open.map(({ url, title }) =>
          "url" in choice ? url : `"${title}"`,
        );
        throw new StepError(
          `The run did not open ${describeTab(choice)}. Its tabs: ${seen.join(", ")}.`,
        );
      }
      await sleep(POLL);
    }
  }

  private async closeExtraTabs(): Promise<void> {
    const [first, ...others] = this.tabs as [number, ...number[]];
    this.tab = first;
    this.tabs = [first];
    this.before = [];
    this.lost = false;
    this.blank = true;
    for (const tabId of others) {
      unfollow(tabId);
      await chrome.tabs.remove(tabId).catch(() => {});
    }
  }

  private publish(): Promise<void> {
    return setSession({ live: this.live });
  }

  /** The state of one run through the steps. */
  private running: Running[] = [];
  private extracted: Values = {};
  private records = new Records();
  private passesUsed = 0;
  /** Results of earlier passes, added up for each step. */
  private tally = new Map<
    string,
    { runs: number; ignored: number; used: number }
  >();

  private async runRow(given: Values): Promise<RowResult> {
    const results = this.live.steps;
    this.running = [];
    this.live.passes = [];
    this.extracted = {};
    this.records = new Records();
    this.passesUsed = 0;
    this.tally.clear();
    const finish = (status: RowResult["status"], error?: string): RowResult => {
      const notable =
        !this.options.csv ||
        status !== "ok" ||
        results.some((r) => r.used || r.ignored || r.status !== "ok");
      return {
        input: {},
        status,
        ...(error ? { error } : {}),
        records: this.records.all(),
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
        if (step.type === "end") {
          index = this.endPass(index);
          continue;
        }
        this.live.stepId = step.id;
        if (
          !asked &&
          this.options.debug &&
          (this.stepping || this.breakpoints.has(step.id))
        ) {
          const command = await this.pause(this.values(given));
          [index, step] = await this.reload(index, step.id);
          if (!step) break;
          if (step.type === "end") continue;
          if (command === "skip") {
            results.push({ stepId: step.id, status: "skipped", ms: 0 });
            index = nextAfter(this.workflow.steps, index);
            continue;
          }
        }
        asked = false;
        const values = this.values(given);
        const result = await this.runStep(step, values);
        // A stopped step has no outcome of its own.
        this.throwIfStopped();
        results[results.length - 1] = this.withTally(result);
        if (result.status === "ok") {
          if (step.type === "extract") {
            this.extracted[step.column] = result.values?.[0] ?? "";
            this.records.add(step, result.values ?? []);
          }
          if (step.type === "loop") this.enterLoop(step, result, values);
          index++;
          continue;
        }
        if (result.status === "ignored") {
          index = nextAfter(this.workflow.steps, index);
          continue;
        }
        const passes = describePasses(this.live.passes);
        const error = `Step ${index + 1}${passes && ` (${passes})`}: ${result.diagnosis?.summary ?? "failed"}`;
        if (!this.options.debug) return finish("failed", error);
        const command = await this.pause(this.values(given));
        [index, step] = await this.reload(index, step.id);
        if (command === "skip") index = nextAfter(this.workflow.steps, index);
        else asked = true;
        // Every other command tries the step again, with whatever was changed in it.
      }
      return finish("ok");
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
      return finish("stopped", this.stopReason);
    }
  }

  private values(given: Values): Values {
    const stored = this.workflow.inputs.flatMap((i) =>
      i.value === undefined ? [] : [[i.name, i.value] as const],
    );
    return Object.assign(
      Object.fromEntries(stored),
      given,
      this.extracted,
      ...this.running.map(({ loop, index }) => valuesOfPass(loop, index)),
    );
  }

  private enterLoop(loop: Loop, result: StepResult, values: Values): void {
    const total = result.passes ?? 0;
    this.passesUsed += total;
    const filled = fillStep(loop, values) as Loop;
    this.running.push({
      loop,
      index: 0,
      total,
      before: { ...this.extracted },
      ...(filled.over === "elements"
        ? {
            item: {
              loop: loop.id,
              selectors: filled.target.selectors,
              count: result.found ?? total,
            },
            ...(filled.target.frames ? { frames: filled.target.frames } : {}),
            ...(filled.target.within ? { within: filled.target.within } : {}),
          }
        : {}),
    });
    this.records.enterPass();
    this.showPasses();
  }

  /** At the end of a loop: the step that comes next. */
  private endPass(index: number): number {
    const { steps } = this.workflow;
    const start = [...(pairs(steps) ?? [])].find(
      ([, end]) => end === index,
    )?.[0];
    const current = this.running.at(-1);
    // The user can move a step into a loop that was never entered.
    if (!current || start === undefined || steps[start]?.id !== current.loop.id)
      return index + 1;
    this.records.leavePass();
    current.index++;
    if (current.index >= current.total) {
      this.running.pop();
      this.showPasses();
      return index + 1;
    }
    // Nothing of the last pass may be taken for a value of this one.
    this.extracted = { ...current.before };
    this.records.enterPass();
    const inside = new Set(steps.slice(start + 1, index).map((s) => s.id));
    const kept = this.live.steps.filter((r) => !inside.has(r.stepId));
    this.live.steps.splice(0, this.live.steps.length, ...kept);
    this.showPasses();
    return start + 1;
  }

  private showPasses(): void {
    this.live.passes = this.running.map(({ loop, index, total }) => ({
      stepId: loop.id,
      pass: index + 1,
      total,
    }));
  }

  /** Adds up what a step inside a loop did in all passes so far. */
  private withTally(result: StepResult): StepResult {
    if (this.running.length === 0 || result.status === "failed") return result;
    const sum = this.tally.get(result.stepId) ?? {
      runs: 0,
      ignored: 0,
      used: 0,
    };
    sum.runs++;
    if (result.status === "ignored") sum.ignored++;
    if (result.used) sum.used = result.used;
    this.tally.set(result.stepId, sum);
    return {
      ...result,
      runs: sum.runs,
      ...(sum.ignored > 0 ? { ignored: sum.ignored } : {}),
      ...(sum.used > 0 ? { used: sum.used } : {}),
    };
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
    // Loops that are no longer around the step have ended.
    const around = loopsAround(this.workflow.steps, next).map(
      (i) => this.workflow.steps[i]?.id,
    );
    const left = this.running.findIndex((r, i) => r.loop.id !== around[i]);
    if (left >= 0) {
      for (const _ of this.running.splice(left)) this.records.leavePass();
      this.showPasses();
    }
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
      if (!target) return;
      const { within, frames } = this.surroundings(target);
      const place = await findFrame(this.tab, frames);
      if (!("frameId" in place)) return;
      this.marked = { tabId: this.tab, frameId: place.frameId };
      await act(this.tab, place.frameId, "highlight", { target, within }, 1000);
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

  /** The loop elements a target looks inside, and the iframes to walk through first. */
  private surroundings(target: Target | undefined): {
    within: Item[];
    frames: Target | undefined;
  } {
    if (!target?.within) return { within: [], frames: target };
    const within: Item[] = [];
    let frames = target;
    for (let id: string | undefined = target.within; id !== undefined; ) {
      const outer = this.running.find((r) => r.loop.id === id);
      if (!outer?.item)
        throw new StepError(
          "The step looks inside the element of a loop, but it is not in that loop. Choose where to look in the step.",
        );
      within.unshift({ ...outer.item, index: outer.index });
      frames = {
        selectors: [],
        ...(outer.frames ? { frames: outer.frames } : {}),
        ...(outer.loop.over === "elements" && outer.loop.target.first
          ? { first: true }
          : {}),
      };
      id = outer.within;
    }
    return { within, frames };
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

  private async perform(template: Step, values: Values): Promise<Outcome> {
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
        if (step.newTab && !this.blank) this.enter(await this.openTab());
        if (this.lost) throw new StepError(LOST);
        this.blank = false;
        await this.open(step.url, deadline);
        return {};
      case "wait":
        await this.wait(step.ms);
        return {};
      case "tab": {
        const choice = choiceOf(step) as TabChoice;
        const [tabId] = await this.tabsFor(choice, deadline);
        this.enter(tabId);
        await chrome.tabs.update(tabId, { active: true });
        await this.settle(deadline);
        return {};
      }
      case "close": {
        const choice = choiceOf(step);
        if (choice)
          await this.closeTabs(await this.tabsFor(choice, deadline), deadline);
        else if (this.lost) await this.leaveClosedTab(deadline);
        else await this.closeTabs([this.tab], deadline);
        return {};
      }
      case "loop":
        return this.beginLoop(step, deadline);
      default:
        return this.inPage(step, deadline);
    }
  }

  private async beginLoop(loop: Loop, deadline: number): Promise<Outcome> {
    let outcome: Outcome = {};
    let passes: number;
    if (loop.over === "elements") {
      outcome = await this.inPage(loop, deadline);
      passes = Math.min(outcome.found ?? 0, loop.max ?? Infinity);
    } else passes = loop.over === "count" ? loop.times : loop.table.rows.length;
    if (passes === 0) throw new StepError("No CSV is attached to this loop.");
    const all = this.passesUsed + passes;
    if (all > MAX_PASSES)
      throw new StepError(
        `With this loop the run would make ${all} passes. The limit is ${MAX_PASSES}.`,
      );
    return { ...outcome, passes };
  }

  /** Tries a step in the page until it works or the time is up. */
  private async inPage(step: Step, deadline: number): Promise<Outcome> {
    const target = "target" in step ? step.target : undefined;
    const { within, frames } = this.surroundings(target);
    let problem: Diagnosis = {
      summary: "The page did not become ready.",
      selectors: [],
    };
    const acts = /^(click|dblclick|press)$/.test(step.type);
    let sent = false;
    let height = 0;
    let grown = 0;
    for (;;) {
      this.throwIfStopped();
      if (this.lost) {
        // The page can close its tab before it has answered.
        if (acts && sent) return {};
        throw new StepError(LOST);
      }
      sent = false;
      const limit = Math.max(3000, deadline - Date.now());
      try {
        const place = await findFrame(this.tab, frames);
        if ("missing" in place) {
          const inner = diagnose(place.selectors, place.missing);
          problem = {
            summary: `The step is inside an iframe that was not found${place.depth > 0 ? ` (level ${place.depth + 1})` : ""}. ${inner.summary}`,
            selectors: inner.selectors,
          };
        } else {
          sent = true;
          const attempt = await act(
            this.tab,
            place.frameId,
            "attempt",
            { step, within },
            limit,
          );
          if (attempt.ok && attempt.short !== undefined) {
            // Lists that load while one scrolls make the page longer.
            if (attempt.short !== height) grown = Date.now();
            height = attempt.short;
            const now = Date.now();
            if (now - grown < GROWTH && now < deadline) {
              await sleep(POLL);
              continue;
            }
          }
          if (attempt.ok) {
            if (!/^(extract|waitFor|loop)$/.test(step.type))
              await this.settle(deadline);
            return {
              ...(target ? { used: attempt.used } : {}),
              ...(attempt.values ? { values: attempt.values } : {}),
              ...(attempt.count ? { found: attempt.count } : {}),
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
