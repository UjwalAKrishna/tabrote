/** The elements a loop goes through, kept in the page so that others may disappear in between. */
import type { Item, Obstacle } from "../core/run.ts";
import { findAll } from "./find.ts";

const shared = globalThis as { tabroteItems?: Map<string, Element[]> };
shared.tabroteItems ??= new Map();
const items = shared.tabroteItems;

export function keepItems(loop: string, elements: Element[]): void {
  items.set(loop, elements);
}

/** The element of a pass, if the page still has it. */
export function heldItem(loop: string, index: number): Element | undefined {
  const element = items.get(loop)?.[index];
  return element?.isConnected ? element : undefined;
}

/**
 * Walks from the outermost loop to the element of the innermost one. After a page load the list is
 * looked up again, and positions are trusted only if it has as many elements as at the start.
 */
export function resolveItems(chain: Item[]): Element | undefined | Obstacle {
  let root: Element | undefined;
  for (const { loop, selectors, index, count } of chain) {
    let element = heldItem(loop, index);
    if (!element) {
      const found = listOf(selectors, root);
      if (found.length !== count)
        return { kind: "changed", before: count, now: found.length };
      keepItems(loop, found);
      element = found[index];
    }
    root = element;
  }
  return root;
}

function listOf(selectors: Item["selectors"], root?: Element): Element[] {
  for (const selector of selectors) {
    try {
      const found = findAll(selector, root);
      if (found.length > 0) return found;
    } catch {
      // Reported when the loop started.
    }
  }
  return [];
}
