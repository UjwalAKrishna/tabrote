import type { Step, TabChoice } from "./model.ts";

/** What is known of an open tab of a run. */
export interface OpenTab {
  url: string;
  title: string;
}

/** Whether the whole text matches. A star in the pattern stands for any text. */
export function fits(text: string, pattern: string): boolean {
  const [first = "", ...rest] = pattern.trim().split("*");
  if (rest.length === 0) return text === first;
  const last = rest.pop() ?? "";
  if (!text.startsWith(first)) return false;
  let at = first.length;
  for (const part of rest) {
    const found = text.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return text.length - last.length >= at && text.endsWith(last);
}

/** Positions of the tabs that are meant, among the open ones in the order they opened. */
export function matchTabs(choice: TabChoice, tabs: OpenTab[]): number[] {
  if ("index" in choice)
    return choice.index < tabs.length ? [choice.index] : [];
  return tabs.flatMap(({ url, title }, i) => {
    if ("title" in choice) return fits(title.trim(), choice.title) ? [i] : [];
    // The part after # counts only if the pattern has one.
    const address = choice.url.includes("#") ? url : url.replace(/#.*$/s, "");
    return fits(address, choice.url) ? [i] : [];
  });
}

/** The tab a step names, or undefined for a step about the current one. */
export function choiceOf(
  step: Extract<Step, { type: "tab" | "close" }>,
): TabChoice | undefined {
  if ("index" in step) return { index: step.index };
  if ("url" in step) return { url: step.url };
  if ("title" in step) return { title: step.title };
  return undefined;
}

export function describeTab(choice: TabChoice): string {
  if ("url" in choice) return `the tab with the address ${choice.url}`;
  if ("title" in choice) return `the tab with the title "${choice.title}"`;
  return choice.index === 0 ? "the first tab" : `tab ${choice.index + 1}`;
}
