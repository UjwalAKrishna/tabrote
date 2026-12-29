import type { Selector } from "../core/model.ts";
import { findAll, labelsOf, textOf } from "./find.ts";

const TEST_ATTRIBUTES = [
  "data-testid",
  "data-test-id",
  "data-test",
  "data-qa",
  "data-cy",
];

/** Generated ids change between visits: long numbers, hashes, and React or Radix counters. */
const looksGenerated = (id: string) =>
  /\d{3,}|[:«»]|^[a-f\d-]{12,}$|^(ember|radix|react|headlessui|mui)-?/i.test(
    id,
  );

const attribute = (name: string, value: string) =>
  `[${name}="${CSS.escape(value)}"]`;

function matchesOnly(selector: Selector, element: Element): boolean {
  try {
    const found = findAll(selector);
    return found.length === 1 && found[0] === element;
  } catch {
    return false;
  }
}

function position(element: Element): string {
  const siblings = [...(element.parentNode?.children ?? [])].filter(
    (other) => other.localName === element.localName,
  );
  const tag = CSS.escape(element.localName);
  return siblings.length > 1
    ? `${tag}:nth-of-type(${siblings.indexOf(element) + 1})`
    : tag;
}

function hasUsableId(element: Element): boolean {
  if (!element.id || looksGenerated(element.id)) return false;
  const root = element.getRootNode() as Document | ShadowRoot;
  return root.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1;
}

/** The elements from the nearest one with a usable id, or the root, down to this one. */
function chain(element: Element): Element[] {
  const result = [element];
  for (
    let el = element;
    !hasUsableId(el) && el.parentElement && el.localName !== "body";
    el = el.parentElement
  )
    result.unshift(el.parentElement);
  return result;
}

const pathStep = (element: Element) =>
  hasUsableId(element) ? `#${CSS.escape(element.id)}` : position(element);

const path = (element: Element) => chain(element).map(pathStep).join(" > ");

/** Selector text up to and including the shadow root an element is in. */
function scope(element: Element): string {
  const root = element.getRootNode();
  return root instanceof ShadowRoot
    ? `${scope(root.host)}${path(root.host)} >>> `
    : "";
}

/**
 * Selectors for one element, the ones most likely to survive a page change first. Each one
 * matches this element and no other. `content` leaves out those made from what the element says,
 * for elements whose text is the thing to be read.
 */
export function describeElement(
  element: Element,
  options: { content: boolean } = { content: true },
): Selector[] {
  const prefix = scope(element);
  const tag = element.localName;
  const css: string[] = [];
  const own = (name: string, on = tag) => {
    const value = element.getAttribute(name);
    if (value && value.length <= 200) css.push(on + attribute(name, value));
  };
  for (const name of TEST_ATTRIBUTES) own(name, "");
  if (hasUsableId(element)) css.push(`#${CSS.escape(element.id)}`);
  if (/^(input|select|textarea|button|iframe)$/.test(tag)) {
    const name = element.getAttribute("name");
    const choice =
      element instanceof HTMLInputElement &&
      /^(radio|checkbox)$/.test(element.type);
    if (name)
      css.push(
        `${tag}${attribute("name", name)}${choice && element.hasAttribute("value") ? attribute("value", element.getAttribute("value") ?? "") : ""}`,
      );
  }
  const strong = css.map(
    (value): Selector => ({ kind: "css", value: prefix + value }),
  );
  const weak: string[] = [];
  if (tag === "input" || tag === "textarea") {
    const hint = element.getAttribute("placeholder");
    if (hint) weak.push(tag + attribute("placeholder", hint));
  }
  if (tag === "iframe") {
    const title = element.getAttribute("title");
    if (title) weak.push(tag + attribute("title", title));
  }
  if (tag === "a" && options.content) {
    const href = element.getAttribute("href");
    if (href && href.length <= 200 && !/^(#$|javascript:)/i.test(href))
      weak.push(tag + attribute("href", href));
  }
  const named: Selector[] = [];
  if (options.content || /^(input|select|textarea)$/.test(tag))
    for (const value of labelsOf(element))
      if (value.length <= 80) named.push({ kind: "label", value });
  if (options.content) {
    const text = textOf(element);
    if (text && text.length <= 80 && !/^(select|textarea)$/.test(tag))
      named.push({ kind: "text", value: text, tag });
  }
  const candidates: Selector[] = [
    ...strong,
    ...named,
    ...weak.map((value): Selector => ({ kind: "css", value: prefix + value })),
    { kind: "css", value: prefix + path(element) },
  ];
  return candidates.filter(
    (selector, i) =>
      !/[{}]{2}/.test(selector.value) &&
      candidates.findIndex(
        (c) => c.value === selector.value && c.kind === selector.kind,
      ) === i &&
      matchesOnly(selector, element),
  );
}

/**
 * Path steps in which the nearest repeated ancestor has no position, so that they lead to the
 * whole list. Table cells keep theirs, so that a column stays a column.
 */
function listSteps(elements: Element[], isRoot: (i: number) => boolean) {
  const repeated = elements.findLastIndex(
    (el, i) =>
      !isRoot(i) &&
      !/^(td|th)$/.test(el.localName) &&
      [...(el.parentElement?.children ?? [])].filter(
        (other) =>
          other.localName === el.localName && other.className === el.className,
      ).length > 1,
  );
  const steps = elements.map((el, i) => {
    if (i !== repeated) return pathStep(el);
    const classes = [...el.classList].map((c) => `.${CSS.escape(c)}`).join("");
    return CSS.escape(el.localName) + classes;
  });
  return { steps, repeated };
}

/** A selector for all elements of the list that an element belongs to. */
export function describeList(element: Element): Selector[] {
  const { steps } = listSteps(chain(element), (i) => i === 0);
  return [{ kind: "css", value: scope(element) + steps.join(" > ") }];
}

/** The elements below `root` down to this one, or undefined when it is not inside. */
function chainBelow(root: Element, element: Element): Element[] | undefined {
  const result: Element[] = [];
  for (let el: Element | null = element; el !== root; el = el.parentElement) {
    if (!el) return undefined;
    result.unshift(el);
  }
  return result;
}

/** A selector for the entries a loop goes through: whole rows or cards, not a part of each. */
export function describeItems(element: Element, root?: Element): Selector[] {
  const below = root && chainBelow(root, element);
  const { steps, repeated } = listSteps(
    below ?? chain(element),
    (i) => !below && i === 0,
  );
  const path = (repeated < 0 ? steps : steps.slice(0, repeated + 1)).join(
    " > ",
  );
  return [
    { kind: "css", value: below ? `:scope > ${path}` : scope(element) + path },
  ];
}

/**
 * Selectors for an element inside the element of a loop pass, or undefined when it is not inside.
 * What the element says comes last, because it differs from pass to pass.
 */
export function describeWithin(
  element: Element,
  root: Element,
): Selector[] | undefined {
  if (element === root) return [{ kind: "css", value: ":scope" }];
  const below = chainBelow(root, element);
  if (!below) return undefined;
  const tag = element.localName;
  const css: string[] = [];
  for (const name of [...TEST_ATTRIBUTES, "name"]) {
    const value = element.getAttribute(name);
    if (value && value.length <= 200) css.push(tag + attribute(name, value));
  }
  const classes = [...element.classList].map((c) => `.${CSS.escape(c)}`);
  if (classes.length > 0) css.push(tag + classes.join(""));
  css.push(`:scope > ${below.map(position).join(" > ")}`);
  const candidates = css.map((value): Selector => ({ kind: "css", value }));
  const text = textOf(element);
  if (text && text.length <= 80 && /^(a|button|summary)$/.test(tag))
    candidates.push({ kind: "text", value: text, tag });
  return candidates.filter((selector) => {
    if (/[{}]{2}/.test(selector.value)) return false;
    const found = findAll(selector, root);
    return found.length === 1 && found[0] === element;
  });
}

const INTERACTIVE =
  "a, button, input, select, textarea, summary, label, option, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch], [onclick]";

/** The control a click was meant for, when it landed on an icon or a span inside it. */
export function clickable(element: Element): Element {
  const control = element.closest(INTERACTIVE);
  if (control) return control;
  return element instanceof SVGElement
    ? (element.closest("svg")?.parentElement ?? element)
    : element;
}
