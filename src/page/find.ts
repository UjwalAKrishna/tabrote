import type { Selector } from "../core/model.ts";

export const squeeze = (text: string | null | undefined): string =>
  (text ?? "").replace(/\s+/g, " ").trim();

type Root = Document | ShadowRoot | Element;

/** The document, or one element, and every open shadow root in it. */
function roots(root?: Element): Root[] {
  const result: Root[] = [root ?? document];
  if (root?.shadowRoot) result.push(root.shadowRoot);
  for (let i = 0; i < result.length; i++)
    for (const element of (result[i] as ParentNode).querySelectorAll("*"))
      if (element.shadowRoot) result.push(element.shadowRoot);
  return result;
}

const all = (css: string, root?: Element): Element[] =>
  roots(root).flatMap((at) => [...at.querySelectorAll(css)]);

/** The text a person would name the element by. */
export function textOf(element: Element): string {
  if (
    element instanceof HTMLInputElement &&
    /^(button|submit|reset)$/.test(element.type)
  )
    return squeeze(element.value);
  return squeeze(element.textContent);
}

export function labelsOf(element: Element): string[] {
  const names = [squeeze(element.getAttribute("aria-label"))];
  const root = element.getRootNode() as Document | ShadowRoot;
  for (const id of (element.getAttribute("aria-labelledby") ?? "").split(/\s+/))
    if (id) names.push(squeeze(root.getElementById(id)?.textContent));
  const { labels } = element as HTMLInputElement;
  if (labels)
    for (const label of labels) names.push(squeeze(label.textContent));
  return names.filter((name) => name !== "");
}

/**
 * Every element a selector matches, visible or not, in the document or inside `root`. There,
 * `:scope` alone means the root itself. Throws when it is not a valid selector.
 */
export function findAll(selector: Selector, root?: Element): Element[] {
  const { kind, value, tag } = selector;
  switch (kind) {
    case "css": {
      let scopes: ParentNode[] = [root ?? document];
      let found: Element[] = [];
      for (const [i, part] of value.split(" >>> ").entries()) {
        found =
          root && i === 0 && part.trim() === ":scope"
            ? [root]
            : scopes.flatMap((scope) => [...scope.querySelectorAll(part)]);
        scopes = found.flatMap((el) => (el.shadowRoot ? [el.shadowRoot] : []));
      }
      return found;
    }
    case "xpath": {
      const result = document.evaluate(
        // A path from the top means one from the root element here.
        root ? value.replace(/^(\(*)\//, "$1./") : value,
        root ?? document,
        null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      );
      return Array.from({ length: result.snapshotLength }, (_, i) =>
        result.snapshotItem(i),
      ).filter((node) => node instanceof Element);
    }
    case "label": {
      const wanted = squeeze(value);
      return all(
        "input, select, textarea, button, meter, output, progress, [aria-label], [aria-labelledby]",
        root,
      ).filter((el) => labelsOf(el).includes(wanted));
    }
    case "text": {
      const wanted = squeeze(value);
      const found = all(tag ?? "*", root).filter((el) => textOf(el) === wanted);
      if (tag) return found;
      return found.filter(
        (el) =>
          !/^(SCRIPT|STYLE|TITLE|HEAD|HTML|BODY)$/.test(el.tagName) &&
          !found.some((other) => other !== el && el.contains(other)),
      );
    }
  }
}

export function isVisible(element: Element): boolean {
  if (!element.checkVisibility({ visibilityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  // An inline wrapper has no box of its own, but its content can be seen.
  return (
    (box.width > 0 && box.height > 0) ||
    [...element.children].some((child) => isVisible(child))
  );
}

/** Short form for messages, such as `div#cookie-banner.modal`. */
export function nameElement(element: Element): string {
  const id = element.id ? `#${element.id}` : "";
  const classes = [...element.classList]
    .slice(0, 2)
    .map((name) => `.${name}`)
    .join("");
  return `${element.localName}${id}${classes}`;
}
