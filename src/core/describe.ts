import type { Selector, Step, StepType, Target } from "./model.ts";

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
  const name =
    best.kind === "css" || best.kind === "xpath"
      ? best.value
      : `"${best.value}"`;
  return target.frames ? `${name} in a frame` : name;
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
    default:
      return nameOf(step.target);
  }
}
