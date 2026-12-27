/**
 * Converts a workflow exported from the Automa extension. The format has no public
 * specification. The field names used here were read off exported files that people have
 * published; no Automa source code was used.
 */
import {
  DEFAULT_TIMEOUT,
  FormatError,
  type Input,
  MAX_TIMEOUT,
  MAX_WAIT,
  newId,
  parseStep,
  parseWorkflow,
  type Selector,
  type Step,
  type Target,
  type Workflow,
} from "./model.ts";
import { neededInputs } from "./template.ts";

export interface Skipped {
  block: string;
  /** The description the author gave the block. */
  label?: string;
  reason: string;
}

export interface Conversion {
  workflow: Workflow;
  /** Blocks that became steps. */
  converted: number;
  /** Blocks that did not. */
  skipped: Skipped[];
  /** Differences in blocks that were converted, and other things to check. */
  notes: string[];
}

type Json = Record<string, unknown>;

interface Block {
  type: string;
  data: Json;
  nodeId: string;
}

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
const string = (value: unknown): string =>
  typeof value === "string" ? value : "";

class Unsupported extends Error {}

/** `{{variables@name}}` and `{{globalData@name}}` are plain values here; the rest has no equivalent. */
function placeholders(text: string): string {
  return text.replace(/\{\{([\s\S]*?)\}\}/g, (whole, inner: string) => {
    const match = /^\s*(variables|globalData)\s*[.@]\s*([^{}.@]+?)\s*$/.exec(
      inner,
    );
    if (!match) throw new Unsupported(`uses the expression ${whole}`);
    return `{{${match[2]}}}`;
  });
}

export function looksLikeAutoma(data: unknown): boolean {
  return isObject(data) && "drawflow" in data;
}

export function fromAutoma(data: unknown): Conversion {
  if (!isObject(data)) throw new FormatError("This is not an Automa workflow.");
  let flow: unknown = data.drawflow;
  if (typeof flow === "string") {
    try {
      flow = JSON.parse(flow);
    } catch {
      throw new FormatError("The drawflow part of the file is not valid JSON.");
    }
  }
  if (!isObject(flow) || !Array.isArray(flow.nodes))
    throw new FormatError(
      "This Automa file uses an older layout without a node list. Open it in a current Automa and export it again.",
    );
  const nodes = new Map(objects(flow.nodes).map((n) => [string(n.id), n]));
  const edges = objects(flow.edges);
  const trigger = [...nodes.values()].find((n) => n.label === "trigger");
  if (!trigger)
    throw new FormatError("The Automa workflow has no trigger block.");

  const columns = new Map(
    objects(data.table).map((c) => [string(c.id), string(c.name)]),
  );
  const steps: Step[] = [];
  const skipped: Skipped[] = [];
  const notes = new Set<string>();
  let frames: Selector[][] = [];
  let converted = 0;

  const label = (block: Block) => string(block.data.description).trim();
  const skip = (block: Block, reason: string) => {
    const text = label(block);
    skipped.push({
      block: block.type || "unknown",
      ...(text ? { label: text } : {}),
      reason,
    });
  };

  const selectorOf = (
    block: Block,
  ): { frames: Selector[][]; own: Selector } => {
    const kind = block.data.findBy === "xpath" ? "xpath" : "css";
    const path = placeholders(string(block.data.selector))
      .split("|>")
      .map((part) => part.trim());
    if (path.some((part) => part === ""))
      throw new Unsupported("has no selector");
    const all = path.map((value): Selector => ({ kind, value }));
    return {
      frames: all.slice(0, -1).map((s) => [s]),
      own: all.at(-1) as Selector,
    };
  };
  const targetOf = (block: Block): Target => {
    const { frames: inner, own } = selectorOf(block);
    const path = [...frames, ...inner];
    return {
      selectors: [own],
      first: true,
      ...(path.length > 0 ? { frames: path } : {}),
    };
  };
  const columnOf = (block: Block): string => {
    const { data: d } = block;
    const names = [
      d.assignVariable === true ? string(d.variableName).trim() : "",
      d.saveData === true
        ? (columns.get(string(d.dataColumn)) ?? "").trim()
        : "",
    ].filter((name) => name !== "" && !/[{}]/.test(name));
    if (names.length === 0)
      notes.add(
        `The value read by ${label(block) || block.type} was not saved under a fixed name. Its column is called "value".`,
      );
    if (names.length === 2 && names[0] !== names[1])
      notes.add(
        `"${names[0]}" was also stored in the table column "${names[1]}". Only "${names[0]}" is kept.`,
      );
    return names[0] ?? "value";
  };
  const settings = (block: Block) => {
    const { onError, waitForSelector, waitSelectorTimeout } = block.data;
    const wait = Number(waitSelectorTimeout);
    return {
      id: newId(),
      ...(label(block) ? { note: label(block).slice(0, 1000) } : {}),
      ...(isObject(onError) &&
      onError.enable === true &&
      onError.toDo === "continue"
        ? { optional: true }
        : {}),
      ...(block.type !== "element-exists" &&
      waitForSelector === true &&
      wait >= 0
        ? { timeoutMs: Math.min(Math.round(wait), MAX_TIMEOUT) }
        : {}),
    };
  };

  const convert = (block: Block): object => {
    const { data: d } = block;
    if (
      d.multiple === true &&
      !["get-text", "attribute-value"].includes(block.type)
    )
      notes.add(
        `${label(block) || block.type} acted on every match in Automa. Here it acts on the first.`,
      );
    switch (block.type) {
      case "new-tab": {
        if (steps.some((s) => s.type === "open") && d.updatePrevTab !== true)
          notes.add(
            "A later New tab block opened a second tab. Here every Open step uses the same tab.",
          );
        if (d.customUserAgent === true)
          notes.add("A custom user agent was dropped.");
        return { type: "open", url: placeholders(string(d.url)).trim() };
      }
      case "event-click":
        if (d.selectOption && d.selectOption !== "leftClick")
          throw new Unsupported("is not a plain left click");
        return { type: "click", target: targetOf(block) };
      case "link":
        if (d.openInNewTab === true)
          notes.add("A Link block opened a new tab. Here the link is clicked.");
        return { type: "click", target: targetOf(block) };
      case "forms": {
        if (d.getValue === true)
          return {
            type: "extract",
            target: targetOf(block),
            column: columnOf(block),
            from: "value",
          };
        if (d.type === "text-field") {
          if (d.clearValue === false)
            notes.add(
              `${label(block) || "A Forms block"} added to the text already in the field. Here the text is replaced.`,
            );
          return {
            type: "type",
            target: targetOf(block),
            value: placeholders(string(d.value)),
          };
        }
        if (d.type === "select") {
          if (d.selectOptionBy && d.selectOptionBy !== "value")
            throw new Unsupported("selects an option by position");
          return {
            type: "select",
            target: targetOf(block),
            options: [placeholders(string(d.value))],
          };
        }
        if (d.type === "checkbox" || d.type === "radio")
          return {
            type: "check",
            target: targetOf(block),
            checked: d.selected !== false,
          };
        throw new Unsupported("has an unknown field type");
      }
      case "press-key": {
        const key = placeholders(string(d.keys));
        if (
          d.action === "multiple-keys" ||
          !key ||
          (key.length > 1 && key.includes("+"))
        )
          throw new Unsupported("presses more than one key");
        if (key.includes("{{"))
          throw new Unsupported("takes the key from a variable");
        return string(d.selector).trim()
          ? { type: "press", key, target: targetOf(block) }
          : { type: "press", key };
      }
      case "delay": {
        const ms = Number(d.time);
        if (d.time === "" || !Number.isFinite(ms) || ms < 0)
          throw new Unsupported("takes the time from a variable");
        if (ms > MAX_WAIT)
          notes.add(`A delay of ${ms} ms was shortened to ${MAX_WAIT} ms.`);
        return { type: "wait", ms: Math.min(Math.round(ms), MAX_WAIT) };
      }
      case "get-text":
      case "attribute-value": {
        const attribute = block.type === "attribute-value";
        if (attribute && d.action === "set")
          throw new Unsupported("changes an attribute");
        if (string(d.regex) || string(d.prefixText) || string(d.suffixText))
          notes.add(
            `${label(block) || block.type} also applied a pattern, prefix or suffix. The text is extracted as it is.`,
          );
        const target = targetOf(block);
        return {
          type: "extract",
          target,
          column: columnOf(block),
          ...(attribute
            ? { from: "attribute", attribute: string(d.attributeName) }
            : { from: "text" }),
          ...(d.multiple === true ? { all: true } : {}),
        };
      }
      case "element-exists": {
        const wait = Number(d.timeout) * Math.max(1, Number(d.tryCount) || 1);
        return {
          type: "waitFor",
          target: targetOf(block),
          state: "visible",
          timeoutMs: Math.min(Math.round(wait) || DEFAULT_TIMEOUT, MAX_TIMEOUT),
        };
      }
      case "element-scroll":
        if (d.scrollIntoView !== true)
          throw new Unsupported("scrolls by a number of pixels");
        return { type: "scroll", target: targetOf(block) };
      default:
        throw new Unsupported("has no equivalent step");
    }
  };

  /** Blocks with several outcomes. What follows them cannot be a single list of steps. */
  const BRANCHES = new Set([
    "conditions",
    "loop-data",
    "loop-elements",
    "while-loop",
    "repeat-task",
  ]);

  const outgoing = (id: string) => {
    const mine = edges.filter((e) => e.source === id);
    const main = mine.filter((e) => /-output-1$/.test(string(e.sourceHandle)));
    return { main, others: mine.filter((e) => !main.includes(e)) };
  };

  const seen = new Set<string>();
  let node: Json | undefined = trigger;
  while (node) {
    const id = string(node.id);
    seen.add(id);
    const nodeType = string(node.label);
    const nodeData = isObject(node.data) ? node.data : {};
    const blocks: Block[] =
      nodeType === "blocks-group"
        ? objects(nodeData.blocks).map((b) => ({
            type: string(b.id),
            data: isObject(b.data) ? b.data : {},
            nodeId: id,
          }))
        : [{ type: nodeType, data: nodeData, nodeId: id }];
    const { main, others } = outgoing(id);
    let ended = "";
    for (const block of blocks) {
      if (block.type === "trigger") {
        const type = string(block.data.type);
        const starts = objects(block.data.triggers).map((t) => string(t.type));
        const automatic = (starts.length > 0 ? starts : [type]).filter(
          (t) => t !== "" && t !== "manual",
        );
        if (automatic.length > 0)
          notes.add(
            `The trigger (${automatic.join(", ")}) is not converted. Set a schedule here if you need one.`,
          );
        continue;
      }
      if (block.data.disableBlock === true) {
        skip(block, "was switched off in Automa");
        continue;
      }
      if (BRANCHES.has(block.type)) {
        skip(block, "loops and conditions are not supported");
        ended = block.type;
        break;
      }
      if (block.type === "element-exists" && others.length > 0) {
        skip(block, "has a second path for when the element is missing");
        ended = block.type;
        break;
      }
      if (block.type === "active-tab" && steps.length === 0) {
        // Covered by the note about a missing Open step below.
        converted++;
        continue;
      }
      if (block.type === "switch-to") {
        try {
          if (block.data.windowType === "main-window") frames = [];
          else {
            const { frames: outer, own } = selectorOf(block);
            frames = [...frames, ...outer, [own]];
          }
          converted++;
        } catch (error) {
          if (!(error instanceof Unsupported)) throw error;
          skip(block, error.message);
        }
        continue;
      }
      try {
        steps.push(parseStep({ ...convert(block), ...settings(block) }));
        converted++;
      } catch (error) {
        if (error instanceof Unsupported) skip(block, error.message);
        else if (error instanceof FormatError)
          skip(block, `is incomplete (${error.message})`);
        else throw error;
      }
    }
    if (ended) {
      const rest = [...nodes.values()].filter(
        (n) =>
          !seen.has(string(n.id)) &&
          n.type !== "BlockNote" &&
          reachable(id, string(n.id)),
      );
      if (rest.length > 0)
        notes.add(
          `Conversion stopped at ${ended}. ${rest.length} later blocks are listed as not converted.`,
        );
      for (const later of rest)
        skip(
          {
            type: string(later.label),
            data: isObject(later.data) ? later.data : {},
            nodeId: string(later.id),
          },
          `comes after ${ended}`,
        );
      break;
    }
    if (others.length > 0)
      notes.add(
        `The error path of ${nodeType} is not converted. A failing step ends the run.`,
      );
    if (main.length > 1)
      notes.add(
        `${nodeType} led to ${main.length} blocks at once. Only the first path is converted.`,
      );
    const next = main.map((e) => string(e.target)).find((t) => nodes.has(t));
    if (next !== undefined && seen.has(next)) {
      notes.add(
        "The workflow led back to an earlier block. The repetition is not converted.",
      );
      break;
    }
    node = next === undefined ? undefined : nodes.get(next);
  }

  function reachable(from: string, to: string): boolean {
    const done = new Set<string>();
    const queue = [from];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (id === to) return true;
      if (done.has(id)) continue;
      done.add(id);
      queue.push(
        ...edges.filter((e) => e.source === id).map((e) => string(e.target)),
      );
    }
    return false;
  }

  if (converted > 0 && steps[0]?.type !== "open")
    notes.add(
      "The workflow started in the tab that was open. Add an Open step at the top.",
    );
  return {
    workflow: parseWorkflow({
      name: (string(data.name).trim() || "Automa workflow").slice(0, 200),
      steps,
      inputs: inputsOf(
        trigger,
        data.globalData,
        new Set(neededInputs({ steps })),
      ),
    }),
    converted,
    skipped,
    notes: [...notes],
  };
}

/** Parameters of the trigger, and the global data that a step uses. */
function inputsOf(
  trigger: Json,
  globalData: unknown,
  used: Set<string>,
): Input[] {
  const inputs = new Map<string, string | undefined>();
  let shared: unknown = globalData;
  if (typeof shared === "string") {
    try {
      shared = JSON.parse(shared);
    } catch {
      shared = undefined;
    }
  }
  if (isObject(shared))
    for (const [name, value] of Object.entries(shared))
      if (
        used.has(name) &&
        (typeof value === "string" || typeof value === "number")
      )
        inputs.set(name, String(value));
  const data = isObject(trigger.data) ? trigger.data : {};
  for (const parameter of objects(data.parameters)) {
    const value = string(parameter.defaultValue);
    inputs.set(string(parameter.name), value === "" ? undefined : value);
  }
  return [...inputs]
    .filter(([name]) => name.trim() !== "" && !/[{}]/.test(name))
    .map(([name, value]) => (value === undefined ? { name } : { name, value }));
}
