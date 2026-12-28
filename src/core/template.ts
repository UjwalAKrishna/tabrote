import {
  FormatError,
  isWebUrl,
  type Loop,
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
const fillAddress = (template: string, values: Values): string =>
  fill(template, values, (value, index) =>
    index === 0 ? value.trim() : encodeURIComponent(value),
  );

export function fillUrl(template: string, values: Values): string {
  const url = fillAddress(template, values);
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
    case "tab":
    case "close":
      if ("url" in filled)
        return { ...filled, url: fillAddress(filled.url, values) };
      if ("title" in filled) return { ...filled, title: put(filled.title) };
      return filled;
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
  if ("url" in step) texts.push(step.url);
  if ("title" in step) texts.push(step.title);
  if (step.type === "type") texts.push(step.value);
  if (step.type === "select") texts.push(...step.options);
  return texts.flatMap((text) =>
    parts(text).flatMap((part) => ("name" in part ? [part.name] : [])),
  );
}

/** Names that have a value inside a loop. */
function namesOfLoop(loop: Loop): string[] {
  return [
    ...(loop.over === "rows" ? loop.table.columns : []),
    ...(loop.name === undefined ? [] : [loop.name]),
  ];
}

/** What a loop provides in one pass, counted from 0. */
export function valuesOfPass(loop: Loop, index: number): Values {
  const values: Values = {};
  if (loop.over === "rows")
    for (const [i, column] of loop.table.columns.entries())
      values[column] = loop.table.rows[index]?.[i] ?? "";
  if (loop.name !== undefined)
    values[loop.name] = String(
      index + (loop.over === "count" ? (loop.from ?? 1) : 1),
    );
  return values;
}

/** Names a run has to supply: used by a step, and given neither by an earlier one nor by a loop. */
export function neededInputs(workflow: Pick<Workflow, "steps">): string[] {
  const known = new Set<string>();
  const needed = new Set<string>();
  const loops: string[][] = [];
  for (const step of workflow.steps) {
    for (const name of namesIn(step))
      if (!known.has(name) && !loops.some((names) => names.includes(name)))
        needed.add(name);
    if (step.type === "loop") loops.push(namesOfLoop(step));
    if (step.type === "end") loops.pop();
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
