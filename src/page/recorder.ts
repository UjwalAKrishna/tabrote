/**
 * Runs in the pages of a recorded tab. It listens for the user's own input, describes the element
 * and reports to the worker. Events made by scripts are ignored.
 */
import type {
  PageMessage,
  RecorderMode,
  RecorderState,
  ToPage,
} from "../core/messages.ts";
import type { Selector } from "../core/model.ts";
import type { RecorderEvent } from "../core/recording.ts";
import {
  clickable,
  describeElement,
  describeItems,
  describeList,
  describeWithin,
} from "./describe.ts";
import { findAll } from "./find.ts";
import { heldItem } from "./items.ts";

interface Recorder {
  apply: (state: RecorderState) => void;
}
const shared = globalThis as { tabroteRecorder?: Recorder };

function createRecorder(): Recorder {
  let mode: RecorderMode = "off";
  let item: RecorderState["item"];
  let listening: AbortController | undefined;
  let enterAt = 0;

  const send = (message: PageMessage) => {
    // The page may outlive the extension, for example after an update.
    chrome.runtime.sendMessage(message).catch(() => setMode("off"));
  };
  const report = (event: RecorderEvent) =>
    send({ from: "page", type: "event", event });

  const keys = new WeakMap<Element, string>();
  const keyOf = (element: Element) => {
    const key =
      keys.get(element) ?? crypto.getRandomValues(new Uint32Array(2)).join("-");
    keys.set(element, key);
    return key;
  };
  /** What the user has scrolled since the last step, how tall it was before and what it added. */
  let scrolled:
    | {
        box: Element;
        height: number;
        added: Node[];
        observer: MutationObserver;
      }
    | undefined;
  const watchScrolling = (box: Element) => {
    scrolled?.observer.disconnect();
    const added: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) added.push(...record.addedNodes);
    });
    observer.observe(box, { childList: true, subtree: true });
    scrolled = { box, height: box.scrollHeight, added, observer };
  };
  /** Steps bring their element into view. Only what scrolling has loaded needs it again. */
  const needsNoScrolling = (element: Element) => {
    if (!scrolled) return false;
    const { box, height, added, observer } = scrolled;
    observer.disconnect();
    scrolled = undefined;
    return (
      box.scrollHeight <= height &&
      !added.some((node) => node.contains(element))
    );
  };
  const step = (
    element: Element,
    fields: Record<string, unknown>,
    secret?: string,
  ) =>
    report({
      kind: "step",
      key: keyOf(element),
      step: { target: { selectors: selectorsOf(element) }, ...fields },
      ...(secret ? { secret } : {}),
      ...(needsNoScrolling(element) ? { unscroll: true } : {}),
    });
  /** Fields keep the selectors found first, because typing can change what they show. */
  const described = new WeakMap<Element, Selector[]>();
  const selectorsOf = (element: Element) => {
    const isField = element.matches(
      "input, textarea, select, [contenteditable]",
    );
    const selectors =
      described.get(element) ?? describeElement(element, { content: !isField });
    if (isField) described.set(element, selectors);
    return selectors;
  };

  const origin = (event: Event): Element | undefined => {
    const target = event.composedPath()[0];
    return target instanceof Element && target.localName !== BAR
      ? target
      : undefined;
  };

  function secretName(
    field: HTMLInputElement | HTMLTextAreaElement,
  ): string | undefined {
    if (field.type === "password") return "password";
    const purpose = field.autocomplete ?? "";
    if (/\bcc-csc\b/.test(purpose)) return "card code";
    if (/\bcc-number\b/.test(purpose)) return "card number";
    if (/\bone-time-code\b/.test(purpose)) return "code";
    if (/password\b/.test(purpose)) return "password";
    return undefined;
  }

  const isChoice = (element: Element | null): element is HTMLInputElement =>
    element instanceof HTMLInputElement &&
    /^(checkbox|radio)$/.test(element.type);

  function onClick(event: MouseEvent) {
    const target = origin(event);
    if (!event.isTrusted || event.button !== 0 || !target) return;
    // Enter in a field makes the browser click the submit button. The key press is recorded.
    if (event.detail === 0 && event.timeStamp - enterAt < 500) return;
    const element = clickable(target);
    if (
      /^(html|body|select|option)$/.test(element.localName) ||
      isChoice(element)
    )
      return;
    if (element instanceof HTMLLabelElement && element.control) return;
    if (element instanceof HTMLInputElement && element.type === "file") {
      report({
        kind: "notice",
        text: "Choosing a file cannot be recorded or replayed.",
      });
      return;
    }
    step(element, { type: "click" });
  }

  function onDoubleClick(event: MouseEvent) {
    const target = origin(event);
    if (event.isTrusted && target)
      report({ kind: "dblclick", key: keyOf(clickable(target)) });
  }

  function onInput(event: Event) {
    const element = origin(event);
    if (!event.isTrusted || !element) return;
    if (
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLInputElement
    ) {
      if (/^(checkbox|radio|file)$/.test(element.type)) return;
      const secret = secretName(element);
      step(
        element,
        { type: "type", value: secret ? "" : element.value },
        secret,
      );
    } else if (element instanceof HTMLElement && element.isContentEditable) {
      let host = element;
      while (host.parentElement?.isContentEditable) host = host.parentElement;
      step(host, { type: "type", value: host.innerText.replace(/\n$/, "") });
    }
  }

  function onChange(event: Event) {
    const element = origin(event);
    if (!event.isTrusted || !element) return;
    if (element instanceof HTMLSelectElement)
      step(element, {
        type: "select",
        options: [...element.selectedOptions].map((o) => o.value),
      });
    else if (isChoice(element))
      step(element, { type: "check", checked: element.checked });
  }

  function onKey(event: KeyboardEvent) {
    const element = origin(event);
    if (!event.isTrusted || event.isComposing || event.repeat || !element)
      return;
    const field =
      element instanceof HTMLInputElement &&
      !/^(button|submit|reset|image|checkbox|radio|file)$/.test(element.type);
    if (event.key === "Enter" && field) enterAt = event.timeStamp;
    if (
      (event.key === "Enter" && field) ||
      (event.key === "Escape" && element.matches("input, textarea, select"))
    )
      step(element, { type: "press", key: event.key });
  }

  /** When the user last did something that scrolls. Scripts and links scroll pages too. */
  let movedAt = Number.NEGATIVE_INFINITY;
  let dragging = false;
  /** What the user is scrolling now. */
  let moving: Element | undefined;

  function onScrollInput(event: Event) {
    if (!event.isTrusted) return;
    const element = origin(event);
    if (event.type === "mouseup") {
      dragging = false;
      return;
    }
    if (event instanceof MouseEvent && event.type === "mousedown") {
      // The scroll bar is beside the content of its element.
      dragging =
        element !== undefined &&
        element.clientHeight > 0 &&
        (event.offsetX > element.clientWidth ||
          event.offsetY > element.clientHeight);
      return;
    }
    if (
      event instanceof KeyboardEvent &&
      (!/^(Page(Up|Down)|Home|End|Arrow(Up|Down|Left|Right)| )$/.test(
        event.key,
      ) ||
        element?.matches("input, textarea, select, button, [contenteditable]"))
    )
      return;
    movedAt = event.timeStamp;
  }

  const boxOf = (event: Event): Element | undefined =>
    event.target instanceof Element
      ? event.target
      : (document.scrollingElement ?? undefined);

  function onScroll(event: Event) {
    const box = boxOf(event);
    if (!box || !(dragging || event.timeStamp - movedAt < 500)) return;
    movedAt = event.timeStamp;
    moving = box;
    if (scrolled?.box !== box) watchScrolling(box);
  }

  function onScrollEnd(event: Event) {
    const box = boxOf(event);
    if (!box || moving !== box) return;
    moving = undefined;
    const page = box === document.scrollingElement;
    report({
      kind: "step",
      key: keyOf(box),
      step: {
        type: "scroll",
        ...(page ? {} : { target: { selectors: selectorsOf(box) } }),
        to: { x: Math.round(box.scrollLeft), y: Math.round(box.scrollTop) },
      },
    });
  }

  // Choosing an element, for extraction or to repair a step.

  const marks: HTMLElement[] = [];
  function mark(elements: Element[]) {
    for (const old of marks.splice(0)) old.remove();
    for (const element of elements.slice(0, 200)) {
      const box = element.getBoundingClientRect();
      const frame = document.createElement("tabrote-mark");
      const style: Record<string, string> = {
        all: "initial",
        position: "fixed",
        left: `${box.x - 2}px`,
        top: `${box.y - 2}px`,
        width: `${box.width + 4}px`,
        height: `${box.height + 4}px`,
        "box-sizing": "border-box",
        border: "2px solid #0f9d76",
        background: "rgb(15 157 118 / 0.15)",
        "border-radius": "4px",
        "pointer-events": "none",
        "z-index": "2147483646",
      };
      for (const [name, value] of Object.entries(style))
        frame.style.setProperty(name, value, "important");
      document.documentElement.append(frame);
      marks.push(frame);
    }
  }

  const selectorsFor = (element: Element) =>
    mode === "list"
      ? describeList(element)
      : describeElement(element, { content: mode === "pick" });

  /** The element of the current loop pass, if it is in this frame and around the element. */
  function itemAround(element: Element): Element | undefined {
    const held = item && heldItem(item.loop, item.index);
    return held?.contains(element) ? held : undefined;
  }

  function onHover(event: Event) {
    const element = origin(event);
    if (!element) return mark([]);
    if (mode === "pick-list") {
      const root = itemAround(element);
      const [selector] = describeItems(element, root);
      return mark(selector ? findAll(selector, root) : []);
    }
    const chosen = mode === "pick" ? clickable(element) : element;
    const [selector] = mode === "list" ? describeList(chosen) : [];
    mark(selector ? findAll(selector) : [chosen]);
  }

  function pick(element: Element) {
    const root = itemAround(element);
    const inside =
      root &&
      (mode === "pick-list"
        ? describeItems(element, root)
        : describeWithin(element, root));
    send({
      from: "page",
      type: "picked",
      selectors:
        inside ??
        (mode === "pick-list"
          ? describeItems(element)
          : describeElement(element)),
      ...(inside && item ? { within: item.loop } : {}),
    });
  }

  function columnFor(element: Element): string {
    const source =
      element.getAttribute("data-testid") ||
      element.getAttribute("itemprop") ||
      element.id ||
      element.classList[0] ||
      "value";
    const name = source
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .toLowerCase();
    return name.slice(0, 60) || "value";
  }

  function onChoose(event: MouseEvent) {
    const target = origin(event);
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== "click" || !event.isTrusted) return;
    const element = mode === "pick" ? clickable(target) : target;
    if (mode === "pick" || mode === "pick-list") {
      pick(element);
    } else {
      const selectors = selectorsFor(element);
      const field = element.matches("input, textarea, select");
      report({
        kind: "step",
        key: "",
        step: {
          type: "extract",
          target: { selectors },
          column: columnFor(element),
          from: field ? "value" : "text",
          ...(mode === "list" ? { all: true } : {}),
        },
      });
      send({ from: "page", type: "mode", mode: "record" });
    }
  }

  // The bar in the top frame.

  const BAR = "tabrote-bar";
  let bar: HTMLElement | undefined;
  let showState: (state: RecorderState) => void = () => {};

  function createBar() {
    bar = document.createElement(BAR);
    bar.style.setProperty("all", "initial", "important");
    const root = bar.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      div { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
        display: flex; align-items: center; gap: 8px; padding: 8px 10px 8px 14px; border-radius: 12px;
        background: #17211d; color: #f2f7f4; box-shadow: 0 6px 24px rgb(0 0 0 / .35);
        font: 13px/1.4 system-ui, sans-serif; white-space: nowrap; }
      i { width: 9px; height: 9px; border-radius: 50%; background: #ff6369; }
      button { font: inherit; color: inherit; background: #2b3a34; border: 0; border-radius: 7px; padding: 5px 10px; cursor: pointer; }
      button:hover { background: #3b4e46; }
      button[aria-pressed=true] { background: #0f9d76; }
      button:focus-visible { outline: 2px solid #7ee2c0; outline-offset: 1px; }
    `);
    root.adoptedStyleSheets = [sheet];
    const box = document.createElement("div");
    const text = document.createElement("span");
    text.setAttribute("role", "status");
    const button = (label: string, title: string, run: () => void) => {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = label;
      element.title = title;
      element.addEventListener("click", (event) => {
        if (event.isTrusted) run();
      });
      return element;
    };
    const toggle = (wanted: RecorderMode) => () =>
      send({
        from: "page",
        type: "mode",
        mode: mode === wanted ? "record" : wanted,
      });
    const one = button(
      "Read text",
      "Click an element to extract its text",
      toggle("extract"),
    );
    const many = button(
      "Read list",
      "Click one entry to extract all like it",
      toggle("list"),
    );
    const stop = button("Stop", "Finish the recording", () =>
      send({ from: "page", type: "stop" }),
    );
    showState = (state) => {
      text.textContent =
        state.mode === "extract"
          ? "Click the element to read"
          : state.mode === "list"
            ? "Click one entry of the list"
            : `Recording, ${state.steps} step${state.steps === 1 ? "" : "s"}`;
      one.setAttribute("aria-pressed", String(state.mode === "extract"));
      many.setAttribute("aria-pressed", String(state.mode === "list"));
    };
    box.append(document.createElement("i"), text, one, many, stop);
    root.append(box);
    document.documentElement.append(bar);
  }

  function setMode(next: RecorderMode) {
    if (next === mode) return;
    mode = next;
    listening?.abort();
    mark([]);
    if (mode === "off") {
      bar?.remove();
      bar = undefined;
      return;
    }
    listening = new AbortController();
    const options = { capture: true, signal: listening.signal };
    const on = <T extends Event>(
      types: string,
      listener: (event: T) => void,
    ) => {
      for (const type of types.split(" "))
        window.addEventListener(
          type,
          listener as (event: Event) => void,
          options,
        );
    };
    if (mode === "record") {
      on("click", onClick);
      on("dblclick", onDoubleClick);
      on("input", onInput);
      on("change", onChange);
      on("keydown", onKey);
      on("wheel touchmove keydown mousedown mouseup", onScrollInput);
      on("scroll", onScroll);
      on("scrollend", onScrollEnd);
    } else {
      on("pointerover", onHover);
      on("scroll", () => mark([]));
      on(
        "pointerdown mousedown pointerup mouseup click dblclick auxclick",
        onChoose,
      );
    }
  }

  return {
    apply(state) {
      item = state.item;
      setMode(state.mode);
      if (window !== top || /^(off|pick|pick-list)$/.test(state.mode)) return;
      if (!bar?.isConnected) createBar();
      showState(state);
    },
  };
}

if (!shared.tabroteRecorder) {
  const recorder = createRecorder();
  shared.tabroteRecorder = recorder;
  chrome.runtime.onMessage.addListener((message: ToPage) => {
    if (message.to === "page") recorder.apply(message);
  });
}
const hello: PageMessage = { from: "page", type: "hello" };
chrome.runtime
  .sendMessage(hello)
  .then(
    (state?: RecorderState) => state && shared.tabroteRecorder?.apply(state),
  )
  .catch(() => {});
