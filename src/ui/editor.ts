import {
  type Conversion,
  fromAutoma,
  looksLikeAutoma,
  type Skipped,
} from "../core/automa.ts";
import { parseCsv, type Table, toCsv } from "../core/csv.ts";
import {
  describeSelector,
  describeStep,
  STEP_NAMES,
} from "../core/describe.ts";
import type {
  Command,
  LocalData,
  RunOptions,
  SessionData,
} from "../core/messages.ts";
import {
  DEFAULT_TIMEOUT,
  fromFile,
  type Input,
  newId,
  type Schedule,
  type Step,
  type StepType,
  sitesOf,
  toFile,
  type Workflow,
} from "../core/model.ts";
import { toPlaywright } from "../core/playwright.ts";
import {
  type Diagnosis,
  describeRun,
  type Live,
  type Run,
  type StepResult,
  toTable,
} from "../core/run.ts";
import { DAYS, describeSchedule, nextRun } from "../core/schedule.ts";
import { missingInputs, neededInputs, type Values } from "../core/template.ts";
import { ask, button, byId, download, h, slug } from "./dom.ts";
import {
  choice,
  convertStep,
  field,
  numberInput,
  stepForm,
  textInput,
  toggle,
} from "./fields.ts";

type View = "steps" | "inputs" | "schedule" | "results";
const VIEWS: Record<View, string> = {
  steps: "Steps",
  inputs: "Inputs",
  schedule: "Schedule",
  results: "Results",
};
/** Rows of a result shown on the page. The file has all of them. */
const PREVIEW = 20;

let workflows: Record<string, Workflow> = {};
let runs: Run[] = [];
let live: Live | undefined;
let view: View = "steps";
let guardFormulas = true;
const opened = new Set<string>();
const breakpoints = new Set<string>();

const main = byId("main");
const dialog = byId<HTMLDialogElement>("dialog");
const currentId = () => location.hash.slice(1);

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string): void {
  byId("toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    byId("toast").textContent = "";
  }, 6000);
}

/** Runs an action of the user and shows its error, if any. */
async function attempt<T>(work: () => Promise<T> | T): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

let edits = 0;
let unsaved = 0;
/** Shows the change at once and saves it. A refused change is taken back. */
function edit(workflow: Workflow): void {
  edits++;
  unsaved++;
  workflows[workflow.id] = workflow;
  waitingToDraw = true;
  setTimeout(render);
  ask({ from: "ui", type: "save", workflow })
    .catch((error) =>
      toast(error instanceof Error ? error.message : String(error)),
    )
    .finally(() => {
      unsaved--;
      void read();
    });
}

function editSteps(id: string, change: (steps: Step[]) => Step[]): void {
  const workflow = workflows[id];
  if (workflow) edit({ ...workflow, steps: change(workflow.steps) });
}

function openDialog(
  title: string,
  ...content: (Node | string | false)[]
): void {
  dialog.replaceChildren(
    h("h2", { text: title }),
    ...content.filter((c) => c !== false),
  );
  dialog.showModal();
}
const cancel = () => button("Cancel", () => dialog.close());
const actions = (...buttons: HTMLElement[]) =>
  h("div", { class: "actions" }, ...buttons);

// Import

function skippedList(skipped: Skipped[]): HTMLElement {
  return h(
    "ul",
    { class: "skipped" },
    ...skipped.map(({ block, label, reason }) =>
      h(
        "li",
        {},
        h("code", { text: block }),
        label ? ` "${label}" ` : " ",
        reason,
      ),
    ),
  );
}

function previewImport(found: Workflow[], conversion?: Conversion): void {
  const skipped = conversion?.skipped ?? [];
  const sites = [...new Set(found.flatMap(sitesOf))];
  openDialog(
    conversion ? "Import from Automa" : "Import workflows",
    h(
      "ul",
      {},
      ...found.map((w) =>
        h("li", { text: `${w.name}: ${w.steps.length} steps` }),
      ),
    ),
    h("p", {
      text:
        sites.length > 0
          ? `Opens ${sites.join(", ")}.`
          : "It does not open an address by itself.",
    }),
    h("p", {
      class: "quiet",
      text: "An imported workflow acts with your logins when you run it. Look through its steps first.",
    }),
    skipped.length > 0 &&
      h("h3", {
        text: `${skipped.length} ${skipped.length === 1 ? "block" : "blocks"} not converted`,
      }),
    skipped.length > 0 && skippedList(skipped),
    (conversion?.notes.length ?? 0) > 0 && h("h3", { text: "Check these" }),
    h("ul", {}, ...(conversion?.notes ?? []).map((text) => h("li", { text }))),
    actions(
      cancel(),
      button(
        "Import",
        () =>
          attempt(async () => {
            for (const workflow of found)
              await ask({ from: "ui", type: "save", workflow });
            dialog.close();
            if (found[0]) location.hash = found[0].id;
          }),
        {
          class: "primary",
          disabled: found.every((w) => w.steps.length === 0),
        },
      ),
    ),
  );
}

async function importFile(file: File): Promise<void> {
  let data: unknown;
  try {
    data = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`${file.name} is not a JSON file.`);
  }
  if (looksLikeAutoma(data)) {
    const conversion = fromAutoma(data);
    previewImport([conversion.workflow], conversion);
  } else previewImport(fromFile(data));
}

function pickFile(accept: string, use: (file: File) => Promise<void>): void {
  const input = h("input", {
    type: "file",
    accept,
    on: {
      change: () => {
        const file = input.files?.[0];
        if (file) void attempt(() => use(file));
      },
    },
  });
  input.click();
}

// Running

function start(options: RunOptions): Promise<void> {
  return attempt(async () => {
    await ask({
      from: "ui",
      type: "run",
      options: {
        ...options,
        breakpoints: options.debug ? [...breakpoints] : [],
      },
    });
    dialog.close();
    view = options.csv ? "results" : "steps";
    render();
  }) as Promise<void>;
}

/** Fields for the values a run still needs. */
function inputFields(workflow: Workflow, names: string[]) {
  const values: Values = {};
  const secret = new Set(
    workflow.inputs.filter((i) => i.secret).map((i) => i.name),
  );
  const fields = names.map((name) => {
    values[name] = "";
    const input = h("input", {
      type: secret.has(name) ? "password" : "text",
      autocomplete: "off",
      on: {
        input: () => {
          values[name] = input.value;
        },
      },
    });
    return field(name, input);
  });
  return { values, fields };
}

function runOnce(workflow: Workflow, debug: boolean): void {
  const missing = missingInputs(workflow);
  const options = { workflowId: workflow.id, debug };
  if (missing.length === 0) {
    void start({ ...options, inputs: {} });
    return;
  }
  const { values, fields } = inputFields(workflow, missing);
  openDialog(
    "Values for this run",
    ...fields,
    h("p", { class: "quiet", text: "They are not saved." }),
    actions(
      cancel(),
      button("Start", () => start({ ...options, inputs: values }), {
        class: "primary",
      }),
    ),
  );
}

function runCsv(workflow: Workflow, table: Table, fileName: string): void {
  const needed = neededInputs(workflow);
  const missing = missingInputs(workflow).filter(
    (name) => !table.columns.includes(name),
  );
  const matched = needed.filter((name) => table.columns.includes(name));
  const { values, fields } = inputFields(workflow, missing);
  let keepGoing = true;
  openDialog(
    `Run over ${fileName}`,
    h("p", {
      text: `${table.rows.length} ${table.rows.length === 1 ? "row" : "rows"}, one run each. ${
        matched.length > 0
          ? `Used columns: ${matched.join(", ")}.`
          : "No column is used by the workflow. Put {{column name}} into a step first."
      }`,
    }),
    ...(missing.length > 0
      ? [
          h("p", {
            class: "quiet",
            text: "Not in the file, the same for every row:",
          }),
          ...fields,
        ]
      : []),
    toggle("Go on with the next row after a failure", keepGoing, (on) => {
      keepGoing = on;
    }),
    actions(
      cancel(),
      button(
        "Start",
        () =>
          start({
            workflowId: workflow.id,
            inputs: values,
            csv: table,
            keepGoing,
          }),
        { class: "primary" },
      ),
    ),
  );
}

const command = (name: Command) =>
  attempt(() =>
    ask({
      from: "ui",
      type: "command",
      command: name,
      breakpoints: [...breakpoints],
    }),
  );

// Drawing

function diagnosisBox({ summary, selectors }: Diagnosis): HTMLElement {
  return h(
    "div",
    { class: "diagnosis" },
    h("p", { text: summary }),
    selectors.length > 0 &&
      h(
        "ul",
        {},
        ...selectors.map(({ selector, result }) =>
          h(
            "li",
            {},
            h("code", { text: describeSelector(selector) }),
            h("span", { text: result }),
          ),
        ),
      ),
  );
}

function resultNote(
  workflow: Workflow,
  step: Step,
  result: StepResult,
): HTMLElement | false {
  if (result.diagnosis) return diagnosisBox(result.diagnosis);
  const target = "target" in step ? step.target : undefined;
  if (result.used && target) {
    const { used } = result;
    const worked = target.selectors[used];
    if (!worked) return false;
    return h(
      "div",
      { class: "healed" },
      h(
        "p",
        {},
        "Needed a fallback: ",
        h("code", { text: describeSelector(worked) }),
      ),
      button(
        "Use it first",
        () =>
          editSteps(workflow.id, (steps) =>
            steps.map((s) =>
              s.id === step.id
                ? ({
                    ...step,
                    target: {
                      ...target,
                      selectors: [
                        worked,
                        ...target.selectors.toSpliced(used, 1),
                      ],
                    },
                  } as Step)
                : s,
            ),
          ),
        { class: "small" },
      ),
    );
  }
  if (result.values && result.values.length > 0)
    return h("p", {
      class: "values",
      text:
        result.values.length === 1
          ? (result.values[0] ?? "")
          : `${result.values.length} values: ${result.values.slice(0, 5).join(", ")}${result.values.length > 5 ? ", ..." : ""}`,
    });
  return false;
}

function stepItem(
  workflow: Workflow,
  step: Step,
  i: number,
  results: StepResult[],
): HTMLElement {
  const result = results.findLast((r) => r.stepId === step.id);
  const waiting = live?.phase === "paused" && live.stepId === step.id;
  const isOpen = opened.has(step.id);
  const status =
    waiting && result?.status !== "failed" ? "paused" : result?.status;
  const move = (by: number) =>
    editSteps(workflow.id, (steps) => {
      const next = [...steps];
      next.splice(i + by, 0, ...next.splice(i, 1));
      return next;
    });
  return h(
    "li",
    { class: `step ${status ?? ""}`, "data-step": step.id },
    h(
      "div",
      { class: "head" },
      h("button", {
        type: "button",
        class: "breakpoint",
        title: "Breakpoint",
        "aria-label": `Breakpoint at step ${i + 1}`,
        "aria-pressed": String(breakpoints.has(step.id)),
        on: {
          click: () => {
            if (!breakpoints.delete(step.id)) breakpoints.add(step.id);
            render();
          },
        },
      }),
      h(
        "button",
        {
          type: "button",
          class: "summary",
          "aria-expanded": String(isOpen),
          on: {
            click: () => {
              if (!opened.delete(step.id)) opened.add(step.id);
              render();
            },
          },
        },
        h("span", { class: "number", text: String(i + 1) }),
        h("b", { text: STEP_NAMES[step.type] }),
        h("span", { class: "what", text: describeStep(step) }),
        step.note ? h("em", { text: step.note }) : undefined,
      ),
      status !== undefined && h("span", { class: "status", text: status }),
      button("Up", () => move(-1), {
        class: "small",
        disabled: i === 0,
        "aria-label": `Move step ${i + 1} up`,
      }),
      button("Down", () => move(1), {
        class: "small",
        disabled: i === workflow.steps.length - 1,
        "aria-label": `Move step ${i + 1} down`,
      }),
      button(
        "Delete",
        () => editSteps(workflow.id, (steps) => steps.toSpliced(i, 1)),
        {
          class: "small",
          "aria-label": `Delete step ${i + 1}`,
        },
      ),
    ),
    result !== undefined && resultNote(workflow, step, result),
    isOpen &&
      stepForm(step, (next) =>
        editSteps(workflow.id, (steps) =>
          steps.map((s) => (s.id === step.id ? next : s)),
        ),
      ),
  );
}

function debugBar(current: Live, workflow: Workflow): HTMLElement {
  const position = workflow.steps.findIndex((s) => s.id === current.stepId) + 1;
  const last = current.steps.at(-1);
  const failed = last?.status === "failed" && last.stepId === current.stepId;
  const step = workflow.steps[position - 1];
  const rows =
    current.rowCount > 1
      ? `Row ${current.row + 1} of ${current.rowCount}, `
      : "";
  const paused = current.phase === "paused";
  return h(
    "section",
    { class: "debug", "aria-label": "Run in progress" },
    h("p", {
      role: "status",
      text: !paused
        ? `${rows}step ${position} of ${workflow.steps.length}${current.failedRows > 0 ? `, ${current.failedRows} rows failed` : ""}`
        : failed
          ? `Step ${position} failed. Change it and retry, or skip it.`
          : `Paused before step ${position}.`,
    }),
    ...(paused
      ? [
          failed
            ? button("Retry", () => command("retry"), { class: "primary" })
            : button("Next step", () => command("next"), { class: "primary" }),
          !failed && button("Continue", () => command("continue")),
          button("Skip", () => command("skip")),
          step &&
            "target" in step &&
            button(
              "Choose element",
              () => attempt(() => ask({ from: "ui", type: "pick" })),
              {
                title:
                  "Click the right element in the page. It replaces the one in this step.",
              },
            ),
        ]
      : []),
    button("Stop", () => command("stop")),
  );
}

function stepsView(workflow: Workflow): HTMLElement[] {
  const mine = live?.workflowId === workflow.id ? live : undefined;
  const last = runs.find((run) => run.workflowId === workflow.id);
  const results = mine
    ? mine.steps
    : last && last.trigger !== "csv"
      ? (last.rows.at(-1)?.steps ?? [])
      : [];
  const types = Object.entries(STEP_NAMES) as [StepType, string][];
  const add = choice<StepType | "">(
    "",
    [["", "Add step..."], ...types],
    (type) => {
      if (type === "") return;
      const step = convertStep(type, { id: newId() });
      opened.add(step.id);
      editSteps(workflow.id, (steps) => [...steps, step]);
    },
    { "aria-label": "Add step", id: "add-step" },
  );
  return [
    workflow.steps.length === 0
      ? h("p", {
          class: "quiet",
          text: "No steps yet. Record a tab from the toolbar button, or add one here.",
        })
      : h(
          "ol",
          { class: "steps" },
          ...workflow.steps.map((s, i) => stepItem(workflow, s, i, results)),
        ),
    add,
  ];
}

function inputsView(workflow: Workflow): HTMLElement[] {
  const needed = neededInputs(workflow);
  const stored = new Map(workflow.inputs.map((i) => [i.name, i]));
  const names = [...new Set([...needed, ...stored.keys()])];
  const save = (input: Input) =>
    edit({
      ...workflow,
      inputs: [...workflow.inputs.filter((i) => i.name !== input.name), input],
    });
  return [
    h("p", {
      class: "quiet",
      text: "Write {{name}} in a step to use an input. A CSV column with the same name supplies it row by row. An empty value is asked for when the run starts.",
    }),
    h(
      "ul",
      { class: "inputs" },
      ...names.map((name) => {
        const input = stored.get(name) ?? { name };
        return h(
          "li",
          {},
          field(
            name,
            textInput(
              input.value ?? "",
              (value) => {
                const { value: _, ...rest } = input;
                save(value === "" ? rest : { ...rest, value });
              },
              { type: input.secret ? "password" : "text", autocomplete: "off" },
            ),
            input.secret && input.value !== undefined
              ? "Stored unencrypted in this browser profile."
              : needed.includes(name)
                ? undefined
                : "Not used by a step.",
          ),
          toggle("Secret", input.secret === true, (secret) => {
            const { secret: _, ...rest } = input;
            save(secret ? { ...rest, secret } : rest);
          }),
          !needed.includes(name) &&
            button(
              "Remove",
              () =>
                edit({
                  ...workflow,
                  inputs: workflow.inputs.filter((i) => i.name !== name),
                }),
              { class: "small" },
            ),
        );
      }),
    ),
    names.length === 0
      ? h("p", { text: "This workflow has no inputs." })
      : h("span"),
    field(
      "Time limit for each step in ms",
      numberInput(
        workflow.timeoutMs,
        (timeoutMs) =>
          edit({ ...workflow, timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT }),
        { min: 0, max: 300_000 },
      ),
      "How long a step waits for its element.",
    ),
  ];
}

function scheduleView(workflow: Workflow): HTMLElement[] {
  const { schedule } = workflow;
  const set = (next: Schedule | undefined) => {
    const { schedule: _, ...rest } = workflow;
    edit(next ? { ...rest, schedule: next } : rest);
  };
  const missing = missingInputs(workflow);
  return [
    field(
      "Run by itself",
      choice<Schedule["kind"] | "never">(
        schedule?.kind ?? "never",
        {
          never: "Never",
          interval: "At an interval",
          weekly: "At a time of day",
        },
        (kind) =>
          set(
            kind === "never"
              ? undefined
              : kind === "interval"
                ? { kind, minutes: 60 }
                : { kind, days: [1, 2, 3, 4, 5], time: "09:00" },
          ),
      ),
    ),
    ...(schedule?.kind === "interval"
      ? [
          field(
            "Minutes between runs",
            numberInput(
              schedule.minutes,
              (minutes) => set({ ...schedule, minutes: minutes ?? 60 }),
              {
                min: 1,
                max: 43_200,
                required: true,
              },
            ),
          ),
        ]
      : []),
    ...(schedule?.kind === "weekly"
      ? [
          field(
            "Time",
            textInput(schedule.time, (time) => set({ ...schedule, time }), {
              type: "time",
              required: true,
            }),
          ),
          h(
            "fieldset",
            { class: "days" },
            h("legend", { text: "Days" }),
            ...DAYS.map((name, day) =>
              toggle(name, schedule.days.includes(day), (on) =>
                set({
                  ...schedule,
                  days: on
                    ? [...schedule.days, day]
                    : schedule.days.filter((d) => d !== day),
                }),
              ),
            ),
          ),
        ]
      : []),
    ...(schedule
      ? [
          h("p", {
            text: `${describeSchedule(schedule)}. Next: ${new Date(nextRun(schedule, new Date(workflow.updatedAt))).toLocaleString()} or later.`,
          }),
        ]
      : []),
    ...(schedule && missing.length > 0
      ? [
          h("p", {
            class: "error",
            text: `A scheduled run cannot ask for values. Set ${missing.join(", ")} under Inputs, or every run will fail.`,
          }),
        ]
      : []),
    h("p", {
      class: "quiet",
      text: "Schedules work while the browser is open. A run that came due while it was closed starts once at the next start. Each run opens its own window and closes it.",
    }),
  ];
}

function runCard(run: Run): HTMLElement {
  const table = toTable(run);
  const failures = run.rows.flatMap((row, i) =>
    row.status === "failed" ? [{ row, i }] : [],
  );
  const detail = describeRun(run);
  return h(
    "li",
    { class: `run ${run.status}` },
    h(
      "div",
      { class: "head" },
      h("span", { class: "status", text: run.status }),
      h("span", { text: new Date(run.startedAt).toLocaleString() }),
      h("span", {
        class: "quiet",
        text: [run.trigger, detail].filter(Boolean).join(", "),
      }),
      table.rows.length > 0 &&
        button("Download CSV", () =>
          download(
            `${slug(run.name)}-results.csv`,
            "text/csv",
            // The mark at the start makes Excel read the file as UTF-8.
            `\uFEFF${toCsv(table, { guardFormulas })}`,
          ),
        ),
    ),
    run.error ? h("p", { class: "error", text: run.error }) : undefined,
    table.rows.length > 0 &&
      h(
        "div",
        {
          class: "scroll",
          tabindex: "0",
          role: "region",
          "aria-label": "Results",
        },
        h(
          "table",
          {},
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              ...table.columns.map((c) => h("th", { scope: "col", text: c })),
            ),
          ),
          h(
            "tbody",
            {},
            ...table.rows
              .slice(0, PREVIEW)
              .map((row) =>
                h(
                  "tr",
                  {},
                  ...table.columns.map((c) => h("td", { text: row[c] ?? "" })),
                ),
              ),
          ),
        ),
        table.rows.length > PREVIEW &&
          h("p", {
            class: "quiet",
            text: `${table.rows.length - PREVIEW} more in the file.`,
          }),
      ),
    ...failures.slice(0, PREVIEW).flatMap(({ row, i }) => {
      const failed = row.steps.findLast((s) => s.status === "failed");
      if (!failed?.diagnosis) return [];
      return [
        h(
          "details",
          {},
          h("summary", {
            text:
              run.trigger === "csv"
                ? `Row ${i + 1}: ${row.error}`
                : "Why it failed",
          }),
          diagnosisBox(failed.diagnosis),
        ),
      ];
    }),
  );
}

function resultsView(workflow: Workflow): HTMLElement[] {
  const mine = runs.filter((run) => run.workflowId === workflow.id);
  if (mine.length === 0)
    return [h("p", { class: "quiet", text: "This workflow has not run yet." })];
  return [
    h(
      "div",
      { class: "row" },
      toggle(
        "Keep spreadsheets from running extracted text as a formula",
        guardFormulas,
        (on) => {
          guardFormulas = on;
        },
      ),
      button("Clear results", () =>
        attempt(() =>
          ask({ from: "ui", type: "clear-runs", workflowId: workflow.id }),
        ),
      ),
    ),
    h("ul", { class: "runs" }, ...mine.map(runCard)),
  ];
}

function confirmDelete(workflow: Workflow): void {
  openDialog(
    `Delete ${workflow.name}?`,
    h("p", {
      text: "Its steps, schedule and results are removed from this browser.",
    }),
    actions(
      cancel(),
      button(
        "Delete",
        () =>
          attempt(async () => {
            await ask({ from: "ui", type: "delete", id: workflow.id });
            dialog.close();
            location.hash = "";
          }),
        { class: "danger" },
      ),
    ),
  );
}

function workflowView(workflow: Workflow): HTMLElement[] {
  const busy = live !== undefined;
  const empty = workflow.steps.length === 0;
  const views: Record<View, (workflow: Workflow) => HTMLElement[]> = {
    steps: stepsView,
    inputs: inputsView,
    schedule: scheduleView,
    results: resultsView,
  };
  return [
    h(
      "header",
      {},
      textInput(workflow.name, (name) => edit({ ...workflow, name }), {
        class: "title",
        "aria-label": "Workflow name",
      }),
      h(
        "div",
        { class: "toolbar" },
        button("Run", () => runOnce(workflow, false), {
          class: "primary",
          disabled: busy || empty,
        }),
        button("Debug", () => runOnce(workflow, true), {
          disabled: busy || empty,
          title: "Run step by step, or up to the first breakpoint",
        }),
        button(
          "Run over CSV",
          () =>
            pickFile(".csv,.tsv,.txt,text/csv", async (file) =>
              runCsv(workflow, parseCsv(await file.text()), file.name),
            ),
          { disabled: busy || empty },
        ),
        button("Export JSON", () =>
          download(
            `tabrote-${slug(workflow.name)}.json`,
            "application/json",
            toFile([workflow]),
          ),
        ),
        button(
          "Export Playwright",
          () =>
            download(
              `${slug(workflow.name)}.mjs`,
              "text/javascript",
              toPlaywright(workflow),
            ),
          { disabled: empty },
        ),
        button("Delete", () => confirmDelete(workflow)),
      ),
    ),
    ...(live && live.workflowId === workflow.id
      ? [debugBar(live, workflow)]
      : []),
    h(
      "div",
      { class: "tabs", role: "group", "aria-label": "Parts of the workflow" },
      ...(Object.entries(VIEWS) as [View, string][]).map(([name, text]) =>
        button(
          text,
          () => {
            view = name;
            render();
          },
          { "aria-pressed": String(view === name) },
        ),
      ),
    ),
    h("section", { class: "view" }, ...views[view](workflow)),
  ];
}

const FOCUSABLE = "button, input, select, summary";

/*
 * Drawing replaces every control. A click is lost if its button is replaced between press and
 * release, and leaving a field by clicking a button saves the field and draws. So drawing waits
 * until the press is over, and the click is then given to the new button, which knows the saved
 * field. The same goes for choosing an option.
 */
let pressed = false;
let waitingToDraw = false;

function render(): void {
  waitingToDraw = true;
  if (!pressed) draw();
}

function release(): void {
  pressed = false;
  if (waitingToDraw) render();
}

/** Draws, and gives the control that took the place of the old one. */
function replaced(target: EventTarget | null): HTMLElement | undefined {
  const label =
    target instanceof Element ? target.closest("label")?.control : undefined;
  const control =
    label ?? (target instanceof Element ? target.closest(FOCUSABLE) : null);
  if (!waitingToDraw || !control) return undefined;
  const place = [...main.querySelectorAll(FOCUSABLE)].indexOf(control);
  if (place < 0) return undefined;
  release();
  const next = main.querySelectorAll<HTMLElement>(FOCUSABLE)[place];
  const same =
    next?.tagName === control.tagName &&
    next.ariaLabel === control.ariaLabel &&
    next.textContent === control.textContent;
  return same ? next : undefined;
}

document.addEventListener(
  "pointerdown",
  () => {
    pressed = true;
  },
  true,
);
document.addEventListener("keydown", release, true);
window.addEventListener("blur", release);
document.addEventListener("pointercancel", release, true);
document.addEventListener(
  "pointerup",
  (event) => {
    // The list of options is still open. It ends with a change, a key or another press.
    if (event.target instanceof HTMLSelectElement) return;
    setTimeout(release);
  },
  true,
);
document.addEventListener(
  "click",
  (event) => {
    if (event.target instanceof HTMLSelectElement) return;
    const next = replaced(event.target);
    if (!next) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (next instanceof HTMLInputElement && next.type === "text") next.focus();
    else next.click();
  },
  true,
);
document.addEventListener(
  "change",
  (event) => {
    const old = event.target;
    if (!(old instanceof HTMLSelectElement)) return;
    const next = replaced(old);
    if (next instanceof HTMLSelectElement) {
      event.stopImmediatePropagation();
      next.value = old.value;
      next.dispatchEvent(new Event("change", { bubbles: true }));
    }
    setTimeout(release);
  },
  true,
);

/** Draws everything again and puts the focus, and text being typed, back where it was. */
function draw(): void {
  waitingToDraw = false;
  const id = currentId();
  const all = Object.values(workflows).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  byId("workflows").replaceChildren(
    ...all.map((w) =>
      h(
        "li",
        {},
        h("a", {
          href: `#${w.id}`,
          text: w.name,
          "aria-current": w.id === id ? "page" : undefined,
        }),
      ),
    ),
  );
  const active = document.activeElement;
  const place = active
    ? [...main.querySelectorAll(FOCUSABLE)].indexOf(active)
    : -1;
  const workflow = workflows[id];
  document.title = workflow ? `${workflow.name} - tabrote` : "tabrote";
  main.replaceChildren(
    ...(workflow
      ? workflowView(workflow)
      : [
          h(
            "div",
            { class: "welcome" },
            h("h2", { text: "Record a task, then replay it" }),
            h(
              "ol",
              {},
              h("li", { text: "Open the page where the task starts." }),
              h("li", {
                text: "Click the tabrote button in the toolbar and choose Record this tab.",
              }),
              h("li", {
                text: "Do the task once, then press Stop in the bar at the bottom of the page.",
              }),
            ),
            h("p", {
              class: "quiet",
              text: "Workflows and results stay in this browser. tabrote has no server.",
            }),
          ),
        ]),
  );
  const next =
    place < 0
      ? undefined
      : main.querySelectorAll<HTMLElement>(FOCUSABLE)[place];
  if (!next || next.tagName !== active?.tagName) return;
  if (active instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    if (
      active.type === next.type &&
      !/^(checkbox|radio|file)$/.test(active.type) &&
      active.value !== next.value
    ) {
      next.value = active.value;
      // The browser reports only text typed into this very field.
      next.addEventListener("blur", () => {
        if (next.isConnected) next.dispatchEvent(new Event("change"));
      });
    }
  }
  next.focus({ preventScroll: true });
}

async function read(): Promise<void> {
  const before = edits;
  const local: LocalData = await chrome.storage.local.get();
  const session: SessionData = await chrome.storage.session.get();
  // What was read may be older than an edit that is still being saved.
  if (unsaved === 0 && edits === before) workflows = local.workflows ?? {};
  runs = local.runs ?? [];
  live = session.live;
  render();
}

byId("new").addEventListener("click", () =>
  attempt(async () => {
    const workflow: Workflow = {
      id: newId(),
      name: "New workflow",
      steps: [],
      inputs: [],
      timeoutMs: DEFAULT_TIMEOUT,
      updatedAt: Date.now(),
    };
    await ask({ from: "ui", type: "save", workflow });
    location.hash = workflow.id;
  }),
);
const importInput = byId<HTMLInputElement>("import-file");
byId("import").addEventListener("click", () => importInput.click());
importInput.addEventListener("change", () => {
  const file = importInput.files?.[0];
  importInput.value = "";
  if (file) void attempt(() => importFile(file));
});
window.addEventListener("hashchange", () => {
  view = "steps";
  render();
});
chrome.storage.onChanged.addListener(() => void read());
void read();
