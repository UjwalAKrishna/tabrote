/** Loops are pairs of `loop` and `end` steps in the flat list of a workflow. */
import type { Step } from "./model.ts";

/** The position of the `end` for each `loop`, or undefined when they do not pair up. */
export function pairs(steps: Step[]): Map<number, number> | undefined {
  const result = new Map<number, number>();
  const open: number[] = [];
  for (const [i, step] of steps.entries()) {
    if (step.type === "loop") open.push(i);
    if (step.type !== "end") continue;
    const start = open.pop();
    if (start === undefined) return undefined;
    result.set(start, i);
  }
  return open.length > 0 ? undefined : result;
}

/** Positions of the loops around a step, outermost first. A loop is not inside itself. */
export function loopsAround(steps: Step[], index: number): number[] {
  return [...(pairs(steps) ?? [])]
    .filter(([start, end]) => start < index && index < end)
    .map(([start]) => start)
    .sort((a, b) => a - b);
}

/** The step after this one. For a loop that is not entered, the step after its end. */
export function nextAfter(steps: Step[], index: number): number {
  return (pairs(steps)?.get(index) ?? index) + 1;
}

/** Puts a changed step in place of the old one. A new loop gets an end, a former loop loses it. */
export function replaceStep(steps: Step[], next: Step, endId: string): Step[] {
  const i = steps.findIndex((s) => s.id === next.id);
  if (i < 0) return steps;
  const was = steps[i]?.type === "loop";
  const is = next.type === "loop";
  const end = pairs(steps)?.get(i);
  const result = steps.with(i, next);
  if (was && !is && end !== undefined) result.splice(end, 1);
  if (is && !was) result.splice(i + 1, 0, { id: endId, type: "end" });
  return result;
}

/** Removes a step. The steps inside a removed loop stay. */
export function removeStep(steps: Step[], index: number): Step[] {
  const end = pairs(steps)?.get(index);
  return steps.filter((_, i) => i !== index && i !== end);
}

/** The list with one step moved, or undefined when it cannot go there. */
export function moveStep(
  steps: Step[],
  index: number,
  by: number,
): Step[] | undefined {
  const to = index + by;
  if (to < 0 || to >= steps.length) return undefined;
  const next = [...steps];
  next.splice(to, 0, ...next.splice(index, 1));
  return pairs(next) ? next : undefined;
}
