import type { Reply, UiMessage } from "../core/messages.ts";

type Child = Node | string | false | undefined;
type Props = {
  class?: string;
  text?: string;
  on?: Record<string, (event: Event) => void>;
  [attribute: string]: unknown;
};

/** Creates an element. Values are always set as text or attributes, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name === "text") element.textContent = String(value);
    else if (name === "on")
      for (const [type, listener] of Object.entries(
        value as Record<string, EventListener>,
      ))
        element.addEventListener(type, listener);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children.filter((c) => c !== false && c !== undefined));
  return element;
}

export function button(
  label: string,
  run: () => unknown,
  props: Props = {},
): HTMLButtonElement {
  return h("button", {
    type: "button",
    text: label,
    ...props,
    on: { click: () => void run() },
  });
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing`);
  return element as T;
}

/** Sends a request to the worker and gives its answer. Rejects with the worker's message. */
export async function ask<T = void>(message: UiMessage): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(message)) as Reply<T>;
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

export function download(name: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A file name made from a workflow name. */
export const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "workflow";
