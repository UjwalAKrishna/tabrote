import { STEP_NAMES } from "../core/describe.ts";
import type {
  Selector,
  SelectorKind,
  Step,
  StepType,
  Target,
} from "../core/model.ts";
import { button, h } from "./dom.ts";

export type Change = (step: Step) => void;

const EMPTY_TARGET: Target = { selectors: [{ kind: "css", value: "body" }] };

/** A new step, or an existing one turned into another type with its element kept. */
export function convertStep(
  type: StepType,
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

function targetFields(target: Target, save: (target: Target) => void) {
  const frames = target.frames ?? [];
  return h(
    "fieldset",
    {},
    h("legend", { text: "Element" }),
    h("p", {
      class: "quiet",
      text: target.first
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

/** The form for one step. */
export function stepForm(step: Step, change: Change): HTMLElement {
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
    case "tab":
      own.push(
        field(
          "Tab",
          numberInput(
            step.index + 1,
            (n) => change({ ...step, index: (n ?? 1) - 1 }),
            {
              min: 1,
              max: 51,
            },
          ),
          "In the order they open. 1 is the tab the run starts in.",
        ),
      );
  }
  const target = "target" in step ? step.target : undefined;
  if (target)
    own.push(
      targetFields(target, (next) => change({ ...step, target: next } as Step)),
    );
  else if (step.type === "press" || step.type === "scroll")
    own.push(
      button(
        step.type === "press"
          ? "Press it in one element"
          : "Scroll to one element",
        () => change({ ...step, target: EMPTY_TARGET }),
        { class: "small" },
      ),
    );

  return h(
    "div",
    { class: "form" },
    field(
      "Action",
      choice(step.type, STEP_NAMES, (type) => change(convertStep(type, step))),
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
