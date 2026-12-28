import type { Loop, Selector, Step, StepType, Target } from "./model.ts";

export const STEP_NAMES: Record<StepType, string> = {
  open: "Open",
  click: "Click",
  dblclick: "Double click",
  type: "Type",
  select: "Select",
  check: "Check",
  press: "Press key",
  extract: "Extract",
  wait: "Wait",
  waitFor: "Wait for element",
  scroll: "Scroll",
  tab: "Switch tab",
  loop: "Loop",
  end: "End of loop",
};

export function describeSelector(selector: Selector): string {
  return selector.kind === "text" && selector.tag
    ? `text ${selector.tag} "${selector.value}"`
    : selector.kind === "css"
      ? selector.value
      : `${selector.kind} "${selector.value}"`;
}

/** The selector that reads best to a person, not necessarily the first. */
function nameOf(target: Target | undefined): string {
  if (!target) return "";
  const best =
    target.selectors.find((s) => s.kind === "label") ??
    target.selectors.find((s) => s.kind === "text") ??
    target.selectors[0];
  if (!best) return "";
  if (target.within && best.value === ":scope") return "the loop element";
  const name =
    best.kind === "css" || best.kind === "xpath"
      ? best.value
      : `"${best.value}"`;
  if (target.within) return `${name} in the loop element`;
  return target.frames ? `${name} in a frame` : name;
}

function describeLoop(loop: Loop): string {
  switch (loop.over) {
    case "count": {
      const { times, from = 1 } = loop;
      return from === 1
        ? `${times} ${times === 1 ? "time" : "times"}`
        : `numbers ${from} to ${from + times - 1}`;
    }
    case "elements":
      return `every ${nameOf(loop.target)}${loop.max ? `, at most ${loop.max}` : ""}`;
    case "rows": {
      const { rows, columns } = loop.table;
      return rows.length === 0
        ? "no CSV attached"
        : `${rows.length} CSV ${rows.length === 1 ? "row" : "rows"}: ${columns.join(", ")}`;
    }
  }
}

/** Names a loop pass, such as "pass 2 of 5", with the outer loop first. */
export function describePasses(
  passes: { pass: number; total: number }[],
): string {
  return passes.length === 0
    ? ""
    : `pass ${passes.map(({ pass, total }) => `${pass} of ${total}`).join(", inner pass ")}`;
}

export function describeStep(step: Step): string {
  switch (step.type) {
    case "open":
      return step.url;
    case "type":
      return `"${step.value}" into ${nameOf(step.target)}`;
    case "select":
      return `"${step.options.join('", "')}" in ${nameOf(step.target)}`;
    case "check":
      return `${nameOf(step.target)} ${step.checked ? "on" : "off"}`;
    case "press":
      return step.target ? `${step.key} in ${nameOf(step.target)}` : step.key;
    case "extract":
      return `${step.all ? "every " : ""}${nameOf(step.target)} as ${step.column}`;
    case "wait":
      return `${step.ms} ms`;
    case "waitFor":
      return `${nameOf(step.target)} is ${step.state}`;
    case "scroll":
      return step.target
        ? `to ${nameOf(step.target)}`
        : "to the end of the page";
    case "tab":
      return step.index === 0 ? "the first tab" : `tab ${step.index + 1}`;
    case "loop":
      return describeLoop(step);
    case "end":
      return "";
    default:
      return nameOf(step.target);
  }
}
