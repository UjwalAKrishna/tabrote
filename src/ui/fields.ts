import type { Table } from "../core/csv.ts";
import { STEP_NAMES } from "../core/describe.ts";
import type {
  Loop,
  LoopTable,
  Selector,
  SelectorKind,
  Step,
  StepType,
  TabChoice,
  Target,
} from "../core/model.ts";
import { MAX_PASSES } from "../core/model.ts";
import { choiceOf } from "../core/tabs.ts";
import { button, h } from "./dom.ts";

export type Change = (step: Step) => void;

/** What a form needs to know about the rest of the workflow. */
export interface Around {
  /** Loops over elements around the step: id and name for the user. */
  loops: [id: string, name: string][];
  pickCsv: (use: (table: Table) => void) => void;
}

/** The step types a user can choose. The end of a loop comes with the loop. */
export const CHOICES = Object.fromEntries(
  Object.entries(STEP_NAMES).filter(([type]) => type !== "end"),
) as Record<Exclude<StepType, "end">, string>;

const EMPTY_TARGET: Target = { selectors: [{ kind: "css", value: "body" }] };

/** A new step, or an existing one turned into another type with its element kept. */
export function convertStep(
  type: Exclude<StepType, "end">,
  from: Pick<Step, "id"> & Partial<Step>,
): Step {
  const old = "target" in from && from.target ? from.target : EMPTY_TARGET;
  const base = {
    id: from.id,
    ...(from.note ? { note: from.note } : {}),
    ...(from.timeoutMs !== undefined ? { timeoutMs: from.timeoutMs } : {}),
    ...(from.optional ? { optional: true } : {}),
  };
  switch (type) {
    case "open":
      return { ...base, type, url: "https://example.com/" };
    case "click":
    case "dblclick":
      return { ...base, type, target: old };
    case "type":
      return { ...base, type, target: old, value: "" };
    case "select":
      return { ...base, type, target: old, options: [""] };
    case "check":
      return { ...base, type, target: old, checked: true };
    case "press":
      return { ...base, type, key: "Enter" };
    case "extract":
      return { ...base, type, target: old, column: "value", from: "text" };
    case "wait":
      return { ...base, type, ms: 1000 };
    case "waitFor":
      return { ...base, type, target: old, state: "visible" };
    case "scroll":
      return { ...base, type };
    case "tab":
      return { ...base, type, index: 1 };
    case "close":
      return { ...base, type };
    case "loop":
      return { ...base, type, over: "elements", target: old };
  }
}

let hints = 0;

export function field(
  label: string,
  control: HTMLElement,
  hint?: string,
): HTMLElement {
  const name = h("label", {}, h("span", { text: label }), control);
  if (!hint) return h("div", { class: "field" }, name);
  hints++;
  control.setAttribute("aria-describedby", `hint-${hints}`);
  return h(
    "div",
    { class: "field" },
    name,
    h("small", { id: `hint-${hints}`, text: hint }),
  );
}

export function textInput(
  value: string,
  save: (value: string) => void,
  props: Record<string, unknown> = {},
): HTMLInputElement {
  const input = h("input", {
    type: "text",
    spellcheck: "false",
    ...props,
    on: { change: () => save(input.value) },
  });
  input.value = value;
  return input;
}

export function numberInput(
  value: number | undefined,
  save: (value: number | undefined) => void,
  props: Record<string, unknown> = {},
): HTMLInputElement {
  const input = h("input", {
    type: "number",
    step: "1",
    ...props,
    on: {
      change: () => {
        if (input.reportValidity())
          save(input.value === "" ? undefined : input.valueAsNumber);
      },
    },
  });
  input.value = value === undefined ? "" : String(value);
  return input;
}

export function choice<T extends string>(
  value: T,
  options: Record<T, string> | [T, string][],
  save: (value: T) => void,
  props: Record<string, unknown> = {},
): HTMLSelectElement {
  const entries = Array.isArray(options)
    ? options
    : (Object.entries(options) as [T, string][]);
  const select = h(
    "select",
    { ...props, on: { change: () => save(select.value as T) } },
    ...entries.map(([key, text]) => h("option", { value: key, text })),
  );
  select.value = value;
  return select;
}

export function toggle(
  label: string,
  checked: boolean,
  save: (checked: boolean) => void,
): HTMLElement {
  const input = h("input", {
    type: "checkbox",
    on: { change: () => save(input.checked) },
  });
  input.checked = checked;
  return h("label", { class: "toggle" }, input, h("span", { text: label }));
}

const KINDS: Record<SelectorKind, string> = {
  css: "CSS",
  label: "Label",
  text: "Text",
  xpath: "XPath",
};

function selectorList(
  selectors: Selector[],
  save: (selectors: Selector[]) => void,
  name: string,
): HTMLElement {
  const replace = (i: number, selector: Selector) =>
    save(selectors.with(i, selector));
  const move = (i: number) => {
    const next = [...selectors];
    next.splice(i - 1, 0, ...next.splice(i, 1));
    save(next);
  };
  return h(
    "ol",
    { class: "selectors", "aria-label": name },
    ...selectors.map((selector, i) =>
      h(
        "li",
        {},
        choice(
          selector.kind,
          KINDS,
          (kind) => save(selectors.with(i, { kind, value: selector.value })),
          { "aria-label": `Kind of selector ${i + 1}` },
        ),
        textInput(
          selector.value,
          (value) => replace(i, { ...selector, value }),
          {
            "aria-label": `Selector ${i + 1}`,
            class: "code",
          },
        ),
        selector.tag !== undefined &&
          h("small", { text: `in <${selector.tag}>` }),
        button("Up", () => move(i), {
          class: "small",
          disabled: i === 0,
          "aria-label": `Move selector ${i + 1} up`,
        }),
        button("Remove", () => save(selectors.toSpliced(i, 1)), {
          class: "small",
          disabled: selectors.length === 1,
          "aria-label": `Remove selector ${i + 1}`,
        }),
      ),
    ),
    h(
      "li",
      {},
      button(
        "Add selector",
        () => save([...selectors, { kind: "css", value: "body" }]),
        {
          class: "small",
        },
      ),
    ),
  );
}

function targetFields(
  target: Target,
  save: (target: Target) => void,
  loops: Around["loops"],
  every: boolean,
) {
  const frames = target.frames ?? [];
  const { within } = target;
  const places: [string, string][] = [["", "the whole page"], ...loops];
  if (within !== undefined && !loops.some(([id]) => id === within))
    places.push([within, "a loop that is not around this step"]);
  return h(
    "fieldset",
    {},
    h("legend", { text: every ? "Elements" : "Element" }),
    places.length > 1 &&
      field(
        "Look in",
        choice(within ?? "", places, (id) => {
          const { within: _, frames: __, ...rest } = target;
          save(id === "" ? rest : { ...rest, within: id });
        }),
        ":scope as a CSS selector is the loop element itself.",
      ),
    h("p", {
      class: "quiet",
      text: every
        ? "Tried in order. The loop goes through all matches of the first selector that has any."
        : target.first
          ? "Tried in order. The first selector with a visible match is used."
          : "Tried in order. A selector counts only if it matches exactly one element.",
    }),
    selectorList(
      target.selectors,
      (selectors) => save({ ...target, selectors }),
      "Selectors",
    ),
    ...frames.flatMap((frame, i) => [
      h("p", {
        class: "quiet",
        text: `Inside the iframe${frames.length > 1 ? ` (level ${i + 1})` : ""}:`,
      }),
      selectorList(
        frame,
        (selectors) => save({ ...target, frames: frames.with(i, selectors) }),
        `Iframe ${i + 1}`,
      ),
    ]),
    !every &&
      toggle(
        "Use the first match when there are several",
        target.first === true,
        (on) => {
          const { first: _, ...rest } = target;
          save(on ? { ...rest, first: true } : rest);
        },
      ),
  );
}

/** Keeps what the kinds of loop have in common. */
function convertLoop(over: Loop["over"], loop: Loop): Loop {
  const base = {
    id: loop.id,
    type: loop.type,
    ...(loop.note ? { note: loop.note } : {}),
    ...(loop.timeoutMs !== undefined ? { timeoutMs: loop.timeoutMs } : {}),
    ...(loop.optional ? { optional: true } : {}),
    ...(loop.name !== undefined ? { name: loop.name } : {}),
  };
  if (over === "elements") return { ...base, over, target: EMPTY_TARGET };
  if (over === "count") return { ...base, over, times: 5 };
  return { ...base, over, table: { columns: [], rows: [] } };
}

const toLoopTable = ({ columns, rows }: Table): LoopTable => ({
  columns,
  rows: rows.map((row) => columns.map((name) => row[name] ?? "")),
});

function loopFields(loop: Loop, change: Change, around: Around) {
  const own = [
    field(
      "Repeat for",
      choice<Loop["over"]>(
        loop.over,
        {
          elements: "every matching element",
          count: "a number of times",
          rows: "every row of a CSV file",
        },
        (over) => change(convertLoop(over, loop)),
      ),
      "The steps down to the end of the loop are repeated.",
    ),
  ];
  if (loop.over === "count") {
    const { from, ...rest } = loop;
    own.push(
      field(
        "Times",
        numberInput(
          loop.times,
          (times) => change({ ...loop, times: times ?? 1 }),
          {
            min: 1,
            max: MAX_PASSES,
            required: true,
          },
        ),
      ),
      field(
        "Count from",
        numberInput(from ?? 1, (n) =>
          change(n === undefined || n === 1 ? rest : { ...rest, from: n }),
        ),
      ),
    );
  }
  if (loop.over === "elements") {
    const { max, ...rest } = loop;
    own.push(
      field(
        "At most",
        numberInput(
          max,
          (n) => change(n === undefined ? rest : { ...rest, max: n }),
          { min: 1, max: MAX_PASSES, placeholder: "all" },
        ),
        `A run stops with an error rather than make more than ${MAX_PASSES} passes.`,
      ),
    );
  }
  if (loop.over === "rows") {
    const { columns, rows } = loop.table;
    own.push(
      h(
        "div",
        { class: "field" },
        h("p", {
          text:
            rows.length === 0
              ? "No CSV attached."
              : `${rows.length} ${rows.length === 1 ? "row" : "rows"}. Use ${columns.map((c) => `{{${c}}}`).join(", ")} in the steps of the loop.`,
        }),
        button(rows.length === 0 ? "Attach CSV" : "Replace CSV", () =>
          around.pickCsv((table) =>
            change({ ...loop, table: toLoopTable(table) }),
          ),
        ),
        h("small", {
          text: "The rows are saved in the workflow, unencrypted, and are part of its exports.",
        }),
      ),
    );
  }
  own.push(
    field(
      "Name for the pass number",
      textInput(loop.name ?? "", (name) => {
        const { name: _, ...rest } = loop;
        change(name.trim() ? { ...rest, name } : rest);
      }),
      "Optional. With the name n, {{n}} is the number inside the loop.",
    ),
  );
  return own;
}

type TabStep = Extract<Step, { type: "tab" | "close" }>;

function tabFields(step: TabStep, change: Change): HTMLElement[] {
  const current = choiceOf(step);
  const { id, note, timeoutMs, optional, type } = step;
  const save = (choice: TabChoice | undefined) =>
    change({
      id,
      ...(note === undefined ? {} : { note }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(optional ? { optional } : {}),
      type,
      ...choice,
    } as Step);
  const by =
    current === undefined
      ? "current"
      : "url" in current
        ? "url"
        : "title" in current
          ? "title"
          : "index";
  const kinds: [typeof by, string][] = [
    ...(type === "close"
      ? [["current", "the current tab"] as [typeof by, string]]
      : []),
    ["index", "by its number"],
    ["url", "by its address"],
    ["title", "by its title"],
  ];
  const own = [
    field(
      "Tab",
      choice(by, kinds, (kind) =>
        save(
          {
            current: undefined,
            index: { index: 1 },
            url: { url: "https://example.com/*" },
            title: { title: "*" },
          }[kind],
        ),
      ),
      type === "close"
        ? "After the current tab the run goes on in the one it was in before."
        : "Only tabs that the run has opened.",
    ),
  ];
  if (current === undefined) return own;
  if ("index" in current)
    own.push(
      field(
        "Number",
        numberInput(current.index + 1, (n) => save({ index: (n ?? 1) - 1 }), {
          min: 1,
          max: 51,
          required: true,
        }),
        "Among the open tabs, in the order they opened. 1 is the oldest.",
      ),
    );
  else {
    const every = type === "close" ? " Every tab that matches is closed." : "";
    const hint = `The whole text. * stands for any text, {{name}} for an input.${every}`;
    own.push(
      "url" in current
        ? field(
            "Address",
            textInput(current.url, (url) => save({ url })),
            hint,
          )
        : field(
            "Title",
            textInput(current.title, (title) => save({ title })),
            hint,
          ),
    );
  }
  return own;
}

function scrollFields(
  step: Extract<Step, { type: "scroll" }>,
  change: Change,
): HTMLElement[] {
  const { to, by, target, ...rest } = step;
  const kind = to ? "to" : by ? "by" : target ? "element" : "end";
  const inside = target ? { target } : {};
  const own = [
    field(
      "Scroll",
      choice(
        kind,
        {
          end: "to the end of the page",
          element: "to one element",
          to: "to a position",
          by: "by a distance",
        },
        (next) =>
          change(
            {
              end: rest,
              element: { ...rest, target: target ?? EMPTY_TARGET },
              to: { ...rest, ...inside, to: to ?? { x: 0, y: 0 } },
              by: { ...rest, ...inside, by: by ?? { x: 0, y: 500 } },
            }[next],
          ),
      ),
    ),
  ];
  const point = to ?? by;
  if (!point) return own;
  const save = (part: { x: number } | { y: number }) => {
    const next = { ...point, ...part };
    change({ ...rest, ...inside, ...(to ? { to: next } : { by: next }) });
  };
  const limits = { min: -1e9, max: 1e9 };
  own.push(
    field(
      "Pixels down",
      numberInput(point.y, (y) => save({ y: y ?? 0 }), limits),
      to
        ? "From the top. If the page is shorter, it is scrolled to its end, again while it grows."
        : "A negative number scrolls up.",
    ),
    field(
      "Pixels to the right",
      numberInput(point.x, (x) => save({ x: x ?? 0 }), limits),
    ),
    toggle("Inside one element, not the page", target !== undefined, (on) =>
      change({
        ...rest,
        ...(on ? { target: EMPTY_TARGET } : {}),
        ...(to ? { to } : { by: point }),
      }),
    ),
  );
  return own;
}

/** The form for one step. */
export function stepForm(
  step: Exclude<Step, { type: "end" }>,
  change: Change,
  around: Around,
): HTMLElement {
  const own: HTMLElement[] = [];
  const PLACEHOLDER = "{{name}} inserts an input or a CSV column.";
  switch (step.type) {
    case "open":
      own.push(
        field(
          "Address",
          textInput(step.url, (url) => change({ ...step, url })),
          PLACEHOLDER,
        ),
        toggle("In a new tab", step.newTab === true, (newTab) => {
          const { newTab: _, ...rest } = step;
          change(newTab ? { ...rest, newTab } : rest);
        }),
      );
      break;
    case "type":
      own.push(
        field(
          "Text",
          textInput(step.value, (value) => change({ ...step, value })),
          PLACEHOLDER,
        ),
      );
      break;
    case "select":
      own.push(
        field(
          "Option",
          textInput(step.options.join(" | "), (text) =>
            change({ ...step, options: text.split(" | ") }),
          ),
          "Value or label. Separate several with a bar: a | b.",
        ),
      );
      break;
    case "check":
      own.push(
        toggle("Checked", step.checked, (checked) =>
          change({ ...step, checked }),
        ),
      );
      break;
    case "press":
      own.push(
        field(
          "Key",
          textInput(step.key, (key) => change({ ...step, key })),
          "Such as Enter, Escape, Tab or ArrowDown.",
        ),
      );
      break;
    case "extract":
      own.push(
        field(
          "Column",
          textInput(step.column, (column) => change({ ...step, column })),
        ),
        field(
          "Read",
          choice(
            step.from,
            { text: "Text", value: "Field value", attribute: "Attribute" },
            (from) => {
              const { attribute: _, ...rest } = step;
              change(
                from === "attribute"
                  ? { ...rest, from, attribute: "href" }
                  : { ...rest, from },
              );
            },
          ),
        ),
      );
      if (step.from === "attribute")
        own.push(
          field(
            "Attribute",
            textInput(step.attribute ?? "", (attribute) =>
              change({ ...step, attribute }),
            ),
          ),
        );
      own.push(
        toggle("Every match, one result row each", step.all === true, (all) => {
          const { all: _, ...rest } = step;
          change(all ? { ...rest, all } : rest);
        }),
      );
      break;
    case "loop":
      own.push(...loopFields(step, change, around));
      break;
    case "wait":
      own.push(
        field(
          "Milliseconds",
          numberInput(step.ms, (ms) => change({ ...step, ms: ms ?? 0 }), {
            min: 0,
            max: 600_000,
          }),
        ),
      );
      break;
    case "waitFor":
      own.push(
        field(
          "Until the element is",
          choice(
            step.state,
            { visible: "visible", hidden: "gone or hidden" },
            (state) => change({ ...step, state }),
          ),
        ),
      );
      break;
    case "scroll":
      own.push(...scrollFields(step, change));
      break;
    case "tab":
    case "close":
      own.push(...tabFields(step, change));
  }
  const target = "target" in step ? step.target : undefined;
  if (target)
    own.push(
      targetFields(
        target,
        (next) => change({ ...step, target: next } as Step),
        around.loops,
        step.type === "loop",
      ),
    );
  else if (step.type === "press")
    own.push(
      button(
        "Press it in one element",
        () => change({ ...step, target: EMPTY_TARGET }),
        { class: "small" },
      ),
    );

  return h(
    "div",
    { class: "form" },
    field(
      "Action",
      choice(step.type, CHOICES, (type) => change(convertStep(type, step))),
    ),
    ...own,
    h(
      "div",
      { class: "row" },
      field(
        "Note",
        textInput(step.note ?? "", (note) => {
          const { note: _, ...rest } = step;
          change(note.trim() ? { ...rest, note } : rest);
        }),
      ),
      field(
        "Time limit in ms",
        numberInput(
          step.timeoutMs,
          (timeoutMs) => {
            const { timeoutMs: _, ...rest } = step;
            change(timeoutMs === undefined ? rest : { ...rest, timeoutMs });
          },
          { min: 0, max: 300_000, placeholder: "workflow setting" },
        ),
      ),
    ),
    toggle("Go on if this step fails", step.optional === true, (optional) => {
      const { optional: _, ...rest } = step;
      change(optional ? { ...rest, optional } : rest);
    }),
  );
}
