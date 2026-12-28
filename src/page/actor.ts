/**
 * Runs in the page being replayed, in the extension's isolated world. The worker calls one of
 * these functions per attempt and decides whether to try again.
 */
import type { Selector, Step, Target } from "../core/model.ts";
import type { Attempt, Found, Item, Obstacle } from "../core/run.ts";
import { describeElement } from "./describe.ts";
import { findAll, isVisible, nameElement, squeeze } from "./find.ts";
import { keepItems, resolveItems } from "./items.ts";

type Miss = Extract<Attempt, { ok: false }>;

interface Hit {
  elements: Element[];
  used: number;
  found: Found[];
}

function miss(found: Found[], obstacle: Obstacle = { kind: "none" }): Miss {
  return { ok: false, found, obstacle };
}

function count(
  selector: Selector,
  root?: Element,
): { found: Found; elements: Element[] } {
  try {
    const elements = findAll(selector, root);
    return {
      elements,
      found: {
        count: elements.length,
        visible: elements.filter(isVisible).length,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { elements: [], found: { count: 0, visible: 0, error: message } };
  }
}

/** The one element a target means. With `visible`, hidden matches are passed over. */
function locate(target: Target, visible: boolean, root?: Element): Hit | Miss {
  const looked = target.selectors.map((s) => count(s, root));
  const found = looked.map((l) => l.found);
  for (const [used, { elements }] of looked.entries()) {
    const usable = visible ? elements.filter(isVisible) : elements;
    if (elements.length === 1 && usable.length === 1)
      return { elements: usable, used, found };
    if (target.first && usable.length > 0)
      return { elements: usable.slice(0, 1), used, found };
  }
  const hidden = visible && found.some((f) => f.count === 1);
  return miss(found, { kind: hidden ? "hidden" : "none" });
}

/** The element at a point, looking into open shadow roots. */
function topAt(x: number, y: number): Element | null {
  let top = document.elementFromPoint(x, y);
  while (top?.shadowRoot) {
    const inner = top.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === top) break;
    top = inner;
  }
  return top;
}

function contains(outer: Element, inner: Element): boolean {
  for (let node: Node | null = inner; node; ) {
    if (node === outer) return true;
    node = node instanceof ShadowRoot ? node.host : node.parentNode;
  }
  return false;
}

function obstacleTo(element: Element): Obstacle | undefined {
  if (element.matches(":disabled") || element.ariaDisabled === "true")
    return { kind: "disabled" };
  element.scrollIntoView({
    block: "center",
    inline: "center",
    behavior: "instant",
  });
  const box =
    [...element.getClientRects()].find((r) => r.width > 0 && r.height > 0) ??
    element.getBoundingClientRect();
  const top = topAt(box.x + box.width / 2, box.y + box.height / 2);
  if (!top || contains(element, top)) return undefined;
  // A label or a wrapper around the element passes the click on.
  if (contains(top, element)) return undefined;
  const label = top.closest("label");
  if (label && label.control === element) return undefined;
  return { kind: "covered", by: nameElement(top) };
}

function focus(element: Element): void {
  if (element instanceof HTMLElement || element instanceof SVGElement)
    element.focus({ preventScroll: true });
}

function click(element: Element, detail = 1): void {
  const box = element.getBoundingClientRect();
  const shared = {
    bubbles: true,
    cancelable: true,
    composed: true,
    detail,
    button: 0,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  };
  const pointer = {
    ...shared,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  };
  element.dispatchEvent(
    new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
  );
  const proceed = element.dispatchEvent(
    new MouseEvent("mousedown", { ...shared, buttons: 1 }),
  );
  if (proceed) focus(element);
  element.dispatchEvent(new PointerEvent("pointerup", pointer));
  element.dispatchEvent(new MouseEvent("mouseup", shared));
  element.dispatchEvent(new MouseEvent("click", shared));
}

const key = (type: string, name: string) =>
  new KeyboardEvent(type, {
    key: name,
    code:
      name === " "
        ? "Space"
        : /^[a-z]$/i.test(name)
          ? `Key${name.toUpperCase()}`
          : name,
    bubbles: true,
    cancelable: true,
    composed: true,
  });

const edited = (element: Element) =>
  element.dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true }),
  );
const changed = (element: Element) =>
  element.dispatchEvent(new Event("change", { bubbles: true }));

function write(element: Element, value: string): Obstacle | undefined {
  if (element instanceof HTMLElement && element.isContentEditable) {
    focus(element);
    getSelection()?.selectAllChildren(element);
    document.execCommand(value === "" ? "delete" : "insertText", false, value);
    return undefined;
  }
  const field =
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
      ? element
      : undefined;
  if (
    !field ||
    /^(checkbox|radio|file|submit|button|image|reset)$/.test(field.type)
  )
    return {
      kind: "wrong",
      element: nameElement(element),
      needs: "a text field",
    };
  if (field.readOnly) return { kind: "readonly" };
  focus(field);
  const last = value.at(-1);
  if (last) field.dispatchEvent(key("keydown", last));
  field.value = value;
  edited(field);
  if (last) field.dispatchEvent(key("keyup", last));
  changed(field);
  return undefined;
}

function choose(element: Element, options: string[]): Obstacle | undefined {
  if (!(element instanceof HTMLSelectElement))
    return {
      kind: "wrong",
      element: nameElement(element),
      needs: "a select box",
    };
  const all = [...element.options];
  const picked: HTMLOptionElement[] = [];
  for (const wanted of options) {
    const option =
      all.find((o) => o.value === wanted) ??
      all.find((o) => squeeze(o.label) === squeeze(wanted));
    if (!option || option.disabled)
      return {
        kind: "option",
        wanted,
        available: all
          .filter((o) => !o.disabled)
          .slice(0, 12)
          .map((o) => squeeze(o.label)),
      };
    picked.push(option);
  }
  focus(element);
  if (element.multiple) for (const o of all) o.selected = picked.includes(o);
  else if (picked[0]) element.value = picked[0].value;
  edited(element);
  changed(element);
  return undefined;
}

const isOn = (element: Element) =>
  element instanceof HTMLInputElement
    ? element.checked
    : element.ariaChecked === "true";

function press(element: Element, name: string): void {
  focus(element);
  let proceed = element.dispatchEvent(key("keydown", name));
  if (name === "Enter" || name.length === 1)
    proceed = element.dispatchEvent(key("keypress", name)) && proceed;
  // Synthetic keys have no default action, so Enter submits the form here.
  if (
    proceed &&
    name === "Enter" &&
    element instanceof HTMLInputElement &&
    element.form
  ) {
    const { form } = element;
    const submit = [...form.elements].find(
      (el) =>
        (el instanceof HTMLButtonElement && el.type === "submit") ||
        (el instanceof HTMLInputElement && /^(submit|image)$/.test(el.type)),
    ) as HTMLButtonElement | HTMLInputElement | undefined;
    if (!submit) form.requestSubmit();
    else if (!submit.disabled) submit.click();
  }
  element.dispatchEvent(key("keyup", name));
}

function read(
  element: Element,
  step: Extract<Step, { type: "extract" }>,
): string {
  if (step.from === "attribute")
    return element.getAttribute(step.attribute ?? "") ?? "";
  if (step.from === "value") return (element as HTMLInputElement).value ?? "";
  return (
    element instanceof HTMLElement
      ? element.innerText
      : (element.textContent ?? "")
  ).trim();
}

/** Scrolls by a distance, or to a position as far as the content goes. */
function scroll(
  box: Element,
  { to, by }: Extract<Step, { type: "scroll" }>,
): { short?: number } {
  if (by) box.scrollBy({ left: by.x, top: by.y, behavior: "instant" });
  if (!to) return {};
  box.scrollTo({ left: to.x, top: to.y, behavior: "instant" });
  return box.scrollHeight - box.clientHeight < to.y
    ? { short: box.scrollHeight }
    : {};
}

interface Order {
  step: Step;
  /** The loop elements to look inside, outermost first. */
  within?: Item[];
}

/** One attempt at a step. Nothing is changed in the page unless the element is ready for it. */
export function attempt({ step, within = [] }: Order): Attempt {
  if (step.type === "scroll" && !step.target) {
    const page = document.scrollingElement ?? document.documentElement;
    if (step.to || step.by) return { ok: true, used: 0, ...scroll(page, step) };
    page.scrollTo({ top: page.scrollHeight, behavior: "instant" });
    return { ok: true, used: 0 };
  }
  if (step.type === "press" && !step.target) {
    press(document.activeElement ?? document.body, step.key);
    return { ok: true, used: 0 };
  }
  if (!("target" in step) || !step.target)
    throw new Error(`Not a page step: ${step.type}`);

  const root = resolveItems(within);
  if (root && "kind" in root)
    // An element that is gone is what the step waits for.
    return step.type === "waitFor" && step.state === "hidden"
      ? { ok: true, used: 0 }
      : miss([], root);

  if (step.type === "loop") {
    const looked = step.target.selectors.map((s) => count(s, root));
    const used = looked.findIndex((l) => l.elements.length > 0);
    const elements = looked[used]?.elements ?? [];
    if (used < 0) return miss(looked.map((l) => l.found));
    keepItems(step.id, elements);
    return { ok: true, used, count: elements.length };
  }
  if (step.type === "waitFor") {
    const looked = step.target.selectors.map((s) => count(s, root));
    const found = looked.map((l) => l.found);
    const used = found.findIndex((f) => f.visible > 0);
    if (step.state === "visible")
      return used >= 0
        ? { ok: true, used }
        : miss(found, {
            kind: found.some((f) => f.count > 0) ? "hidden" : "none",
          });
    if (found.every((f) => f.error)) return miss(found);
    return used < 0 ? { ok: true, used: 0 } : miss(found, { kind: "present" });
  }
  if (step.type === "extract" && step.all) {
    const looked = step.target.selectors.map((s) => count(s, root));
    const used = looked.findIndex((l) => l.elements.length > 0);
    return used < 0
      ? miss(looked.map((l) => l.found))
      : {
          ok: true,
          used,
          values: (looked[used]?.elements ?? []).map((el) => read(el, step)),
        };
  }

  const hit = locate(
    step.target,
    !/^(extract|scroll|check)$/.test(step.type),
    root,
  );
  if ("ok" in hit) return hit;
  const { used, found } = hit;
  const element = hit.elements[0] as Element;
  const done = (problem?: Obstacle): Attempt =>
    problem ? miss(found, problem) : { ok: true, used };

  switch (step.type) {
    case "extract":
      return { ok: true, used, values: [read(element, step)] };
    case "scroll":
      if (step.to || step.by) {
        const whole = /^(html|body)$/.test(element.localName);
        const box = (whole && document.scrollingElement) || element;
        return { ok: true, used, ...scroll(box, step) };
      }
      element.scrollIntoView({ block: "center", behavior: "instant" });
      return done();
    case "check": {
      if (isOn(element) === step.checked) return done();
      if (element.matches(":disabled")) return done({ kind: "disabled" });
      element.scrollIntoView({ block: "center", behavior: "instant" });
      (element as HTMLElement).click();
      return done(
        isOn(element) === step.checked ? undefined : { kind: "unchanged" },
      );
    }
    case "press":
      if (element.matches(":disabled")) return done({ kind: "disabled" });
      press(element, step.key);
      return done();
    case "type":
    case "select": {
      if (element.matches(":disabled")) return done({ kind: "disabled" });
      element.scrollIntoView({ block: "center", behavior: "instant" });
      return done(
        step.type === "type"
          ? write(element, step.value)
          : choose(element, step.options),
      );
    }
    case "click":
    case "dblclick": {
      const problem = obstacleTo(element);
      if (problem) return done(problem);
      click(element);
      if (step.type === "dblclick") {
        click(element, 2);
        element.dispatchEvent(
          new MouseEvent("dblclick", {
            bubbles: true,
            cancelable: true,
            composed: true,
            detail: 2,
          }),
        );
      }
      return done();
    }
  }
}

/** The position of a window among its parent's frames, which other origins may read too. */
function indexIn(parent: Window, child: Window | null): number {
  for (let i = 0; i < parent.length; i++) if (parent[i] === child) return i;
  return -1;
}

/** Where this frame is among the frames of its parent. */
export const frameIndex = (): number => indexIn(window.parent, window);

/** The position of the frame inside an iframe element, or why it was not found. */
export function enterFrame(target: Target): { index: number } | Miss {
  const hit = locate(target, false);
  if ("ok" in hit) return hit;
  const element = hit.elements[0] as Element;
  const index = isFrame(element) ? indexIn(window, element.contentWindow) : -1;
  return index >= 0
    ? { index }
    : miss(hit.found, {
        kind: "wrong",
        element: nameElement(element),
        needs: "an iframe",
      });
}

const isFrame = (element: Element): element is HTMLIFrameElement =>
  /^(iframe|frame)$/.test(element.localName);

/** Selectors for the iframe element at this position. */
export function describeFrame(index: number): Selector[] | undefined {
  const element = [...document.querySelectorAll("iframe, frame")].find(
    (el) => isFrame(el) && el.contentWindow === window[index],
  );
  return element && describeElement(element);
}

let outline: HTMLElement | undefined;

/** Draws a frame around the element a step is about, or removes it. */
export function highlight(
  place: { target: Target; within?: Item[] } | undefined,
): void {
  outline?.remove();
  outline = undefined;
  if (!place) return;
  const root = resolveItems(place.within ?? []);
  if (root && "kind" in root) return;
  const element = place.target.selectors.flatMap(
    (s) => count(s, root).elements,
  )[0];
  if (!element) return;
  element.scrollIntoView({ block: "center", behavior: "instant" });
  const box = element.getBoundingClientRect();
  outline = document.createElement("tabrote-outline");
  const style: Record<string, string> = {
    all: "initial",
    position: "fixed",
    left: `${box.x - 4}px`,
    top: `${box.y - 4}px`,
    width: `${box.width + 8}px`,
    height: `${box.height + 8}px`,
    "box-sizing": "border-box",
    border: "2px solid #e5484d",
    "border-radius": "6px",
    "pointer-events": "none",
    "z-index": "2147483647",
  };
  for (const [name, value] of Object.entries(style))
    outline.style.setProperty(name, value, "important");
  document.documentElement.append(outline);
}

const actor = { attempt, frameIndex, enterFrame, describeFrame, highlight };
export type Actor = typeof actor;
Object.assign(globalThis, { tabroteActor: actor });
