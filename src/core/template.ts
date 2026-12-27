import {
  FormatError,
  isWebUrl,
  type Selector,
  type Step,
  type Target,
  type Workflow,
} from "./model.ts";

const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

export type Values = Record<string, string>;

/** Alternating literal text and placeholder names. */
export function parts(
  template: string,
): ({ text: string } | { name: string })[] {
  const result: ({ text: string } | { name: string })[] = [];
  let end = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    if (match.index > end)
      result.push({ text: template.slice(end, match.index) });
    result.push({ name: match[1] as string });
    end = match.index + match[0].length;
  }
  if (end < template.length) result.push({ text: template.slice(end) });
  return result;
}

export function fill(
  template: string,
  values: Values,
  encode: (value: string, index: number) => string = (v) => v,
): string {
  return parts(template)
    .map((part, i) => {
      if ("text" in part) return part.text;
      const value = Object.hasOwn(values, part.name)
        ? values[part.name]
        : undefined;
      if (value === undefined)
        throw new FormatError(`There is no value for {{${part.name}}}.`);
      return encode(value, i);
    })
    .join("");
}

/** A placeholder inside an address is percent-encoded. One at the very start is used as it is. */
export function fillUrl(template: string, values: Values): string {
  const url = fill(template, values, (value, index) =>
    index === 0 ? value.trim() : encodeURIComponent(value),
  );
  if (!isWebUrl(url))
    throw new FormatError(`Not an http or https address: ${url || "(empty)"}`);
  return url;
}

function mapTarget(target: Target, map: (text: string) => string): Target {
  const each = (selectors: Selector[]) =>
    selectors.map((s) => ({ ...s, value: map(s.value) }));
  return {
    ...target,
    selectors: each(target.selectors),
    ...(target.frames ? { frames: target.frames.map(each) } : {}),
  };
}

/** The step with every placeholder replaced. Throws when a value is missing. */
export function fillStep(step: Step, values: Values): Step {
  const put = (text: string) => fill(text, values);
  const filled =
    "target" in step && step.target
      ? ({ ...step, target: mapTarget(step.target, put) } as Step)
      : step;
  switch (filled.type) {
    case "open":
      return { ...filled, url: fillUrl(filled.url, values) };
    case "type":
      return { ...filled, value: put(filled.value) };
    case "select":
      return { ...filled, options: filled.options.map(put) };
    default:
      return filled;
  }
}

function namesIn(step: Step): string[] {
  const texts: string[] = [];
  if ("target" in step && step.target)
    mapTarget(step.target, (text) => {
      texts.push(text);
      return text;
    });
  if (step.type === "open") texts.push(step.url);
  if (step.type === "type") texts.push(step.value);
  if (step.type === "select") texts.push(...step.options);
  return texts.flatMap((text) =>
    parts(text).flatMap((part) => ("name" in part ? [part.name] : [])),
  );
}

/** Names a run has to supply: used by a step and not extracted by an earlier one. */
export function neededInputs(workflow: Pick<Workflow, "steps">): string[] {
  const known = new Set<string>();
  const needed = new Set<string>();
  for (const step of workflow.steps) {
    for (const name of namesIn(step)) if (!known.has(name)) needed.add(name);
    if (step.type === "extract") known.add(step.column);
  }
  return [...needed];
}

/** Needed names that have no stored value either. */
export function missingInputs(workflow: Workflow): string[] {
  const stored = new Set(
    workflow.inputs.filter((i) => i.value !== undefined).map((i) => i.name),
  );
  return neededInputs(workflow).filter((name) => !stored.has(name));
}
