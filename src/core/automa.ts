/**
 * Converts a workflow exported from the Automa extension. The format has no public
 * specification. The field names used here were read off exported files that people have
 * published; no Automa source code was used.
 */
import {
  DEFAULT_TIMEOUT,
  FormatError,
  type Input,
  type LoopTable,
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

/** A loop block whose breakpoint has not been reached yet. */
interface OpenLoop {
  /** The name that the breakpoint and expressions use. */
  name: string;
  stepId: string;
  over: "count" | "elements" | "rows";
  columns: string[];
}

/** The names a loop block and one key of its data have in expressions. */
const LOOP_DATA =
  /^\s*loopData\s*[.@]\s*([^{}.@\s]+)(?:\s*\.\s*([^{}]+?))?\s*$/;

/**
 * `{{variables@name}}` and `{{globalData@name}}` are plain values here, and so is the data of a
 * loop around the block. The rest has no equivalent.
 */
function placeholders(text: string, loops: OpenLoop[]): string {
  return text.replace(/\{\{([\s\S]*?)\}\}/g, (whole, inner: string) => {
    const [, name, key] = LOOP_DATA.exec(inner) ?? [];
    const loop = loops.findLast((l) => l.name === name);
    if (name !== undefined && loop) {
      const column = key === undefined ? name : `${name}.${key}`;
      if (loop.over !== "elements" && loop.columns.includes(column))
        return `{{${column}}}`;
    }
    const match = /^\s*(variables|globalData)\s*[.@]\s*([^{}.@]+?)\s*$/.exec(
      inner,
    );
    if (!match) throw new Unsupported(`uses the expression ${whole}`);
    return `{{${match[2]}}}`;
  });
}

/** The list written into a Loop data block, as rows named after the loop. */
function customData(name: string, text: string): LoopTable {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!Array.isArray(data))
    throw new Unsupported("has data that is not a list");
  if (data.length === 0) throw new Unsupported("has an empty list");
  const cell = (value: unknown) =>
    value === null || typeof value === "object" ? undefined : String(value);
  const rows = data.map((entry) =>
    typeof entry === "object" && entry !== null
      ? new Map(
          Object.entries(entry).map(([key, v]) => [`${name}.${key}`, cell(v)]),
        )
      : new Map([[name, cell(entry)]]),
  );
  // Nested values have no name here. A block that uses one is listed as not converted.
  const columns = [...new Set(rows.flatMap((row) => [...row.keys()]))].filter(
    (c) => !/[{}]/.test(c) && rows.some((row) => row.get(c) !== undefined),
  );
  return {
    columns,
    rows: rows.map((row) => columns.map((c) => row.get(c) ?? "")),
  };
}

/** A whole number from a field that may be empty or hold an expression. */
function fixed(value: unknown, what: string): number {
  const number = value === undefined || value === "" ? 0 : Number(value);
  if (!Number.isInteger(number))
    throw new Unsupported(`takes the ${what} from a variable`);
  return number;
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
  const loops: OpenLoop[] = [];
  const values = (text: string) => placeholders(text, loops);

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
    const path = values(string(block.data.selector))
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
  /** A selector that begins with the element of a loop, such as `{{loopData@row}} > a`. */
  const withinLoop = (block: Block): Target | undefined => {
    const match = /^\s*\{\{([^{}]*)\}\}([\s\S]*)$/.exec(
      string(block.data.selector),
    );
    const name = LOOP_DATA.exec(match?.[1] ?? "")?.[1];
    const loop = loops.findLast((l) => l.name === name);
    if (!match || !name || loop?.over !== "elements") return undefined;
    const rest = values(match[2] ?? "").trimEnd();
    const outside = rest.replace(/"[^"]*"|\([^()]*\)|\[[^\]]*\]/g, "");
    // Only what lies below the element can be found from it.
    if (
      block.data.findBy === "xpath" ||
      /,|\|>/.test(outside) ||
      !/^$|^\s*>|^\s+[^\s+~]/.test(rest)
    )
      throw new Unsupported(`uses the selector ${string(block.data.selector)}`);
    return {
      selectors: [{ kind: "css", value: `:scope${rest}` }],
      first: true,
      within: loop.stepId,
    };
  };
  const targetOf = (block: Block): Target => {
    const inside = withinLoop(block);
    if (inside) return inside;
    const { frames: inner, own } = selectorOf(block);
    const path = [...frames, ...inner];
    return {
      selectors: [own],
      first: true,
      ...(path.length > 0 ? { frames: path } : {}),
    };
  };
  /** Columns made up here. Two values must not share one. */
  const unnamed = new Set<string>();
  const columnOf = (block: Block): string => {
    const { data: d } = block;
    const names = [
      d.assignVariable === true ? string(d.variableName).trim() : "",
      d.saveData === true
        ? (columns.get(string(d.dataColumn)) ?? "").trim()
        : "",
    ].filter((name) => name !== "" && !/[{}]/.test(name));
    if (names.length === 0) {
      const base =
        label(block).replace(/[{}]/g, "").trim().slice(0, 60) || "value";
      let name = base;
      for (let i = 2; unnamed.has(name); i++) name = `${base} ${i}`;
      unnamed.add(name);
      notes.add(
        `A value read by ${label(block) || block.type} was not saved under a fixed name. Its column is called "${name}".`,
      );
      return name;
    }
    if (names.length === 2 && names[0] !== names[1])
      notes.add(
        `"${names[0]}" was also stored in the table column "${names[1]}". Only "${names[0]}" is kept.`,
      );
    return names[0] as string;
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

  /** Whether the run has opened a page or done something that can open a tab. */
  const opened = () => steps.some((s) => /^(open|click)$/.test(s.type));

  /** The part of a match pattern or an address that a tab choice understands. */
  const addressOf = (text: string): string => {
    const pattern = values(text).trim();
    if (pattern === "") throw new Unsupported("has no address");
    if (pattern === "<all_urls>") throw new Unsupported("means every tab");
    // "*.example.com" includes example.com itself.
    return pattern.replace(/^([^/]*:\/\/)\*\./, "$1*");
  };

  const convertSwitch = ({ data: d }: Block): object => {
    const by = string(d.findTabBy) || "match-patterns";
    if (!["match-patterns", "tab-title", "tab-index"].includes(by))
      throw new Unsupported("switches to the next or previous tab");
    if (!opened()) {
      // A run has a window of its own, so there is never a tab that fits yet.
      if (d.createIfNoMatch === true && string(d.url).trim())
        return { type: "open", url: values(string(d.url)).trim() };
      throw new Unsupported("switches to a tab that the run did not open");
    }
    if (d.createIfNoMatch === true)
      throw new Unsupported("opens a page when no tab fits");
    if (by === "tab-title") {
      const title = values(string(d.tabTitle)).trim();
      if (title === "") throw new Unsupported("has no title");
      return { type: "tab", title };
    }
    if (by === "match-patterns")
      return { type: "tab", url: addressOf(string(d.matchPattern)) };
    notes.add(
      "A Switch tab block counted all tabs of the window. Here only the tabs of the run count.",
    );
    return { type: "tab", index: fixed(d.tabIndex, "tab number") };
  };

  const convertClose = ({ data: d }: Block): object => {
    if (d.closeType === "window") throw new Unsupported("closes a window");
    if (d.activeTab !== false) return { type: "close" };
    const url = addressOf(string(d.url));
    if (!opened())
      throw new Unsupported("closes tabs that the run did not open");
    notes.add(
      "A Close tab block closed every tab of the browser with its address. Here it closes only tabs of the run.",
    );
    return { type: "close", url };
  };

  const convertScroll = (block: Block): object => {
    const { data: d } = block;
    if (d.scrollIntoView === true)
      return { type: "scroll", target: targetOf(block) };
    const pixels = (value: unknown) => {
      const number = value === undefined || value === "" ? 0 : Number(value);
      if (!Number.isFinite(number))
        throw new Unsupported("takes the distance from a variable");
      return Math.round(number);
    };
    const point = { x: pixels(d.scrollX), y: pixels(d.scrollY) };
    const relative = d.incX === true || d.incY === true;
    if (
      relative &&
      ((d.incX !== true && point.x !== 0) || (d.incY !== true && point.y !== 0))
    )
      throw new Unsupported(
        "scrolls by a distance one way and to a position the other",
      );
    const page =
      frames.length === 0 &&
      /^\s*(html|body)\s*$/i.test(string(block.data.selector));
    return {
      type: "scroll",
      ...(page ? {} : { target: targetOf(block) }),
      ...(relative ? { by: point } : { to: point }),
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
        frames = [];
        const another =
          (loops.length > 0 || steps.some((s) => s.type === "open")) &&
          d.updatePrevTab !== true;
        if (another && !usesTabs)
          notes.add(
            "A New tab block opened more tabs. Here every Open step uses the same tab.",
          );
        if (d.customUserAgent === true)
          notes.add("A custom user agent was dropped.");
        return {
          type: "open",
          url: values(string(d.url)).trim(),
          ...(another && usesTabs ? { newTab: true } : {}),
        };
      }
      case "switch-tab": {
        const step = convertSwitch(block);
        frames = [];
        return step;
      }
      case "close-tab": {
        const step = convertClose(block);
        frames = [];
        return step;
      }
      case "event-click":
        if (d.selectOption && d.selectOption !== "leftClick")
          throw new Unsupported("is not a plain left click");
        return { type: "click", target: targetOf(block) };
      case "link":
        if (d.openInNewTab === true && usesTabs)
          throw new Unsupported("opens its link in a new tab");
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
            value: values(string(d.value)),
          };
        }
        if (d.type === "select") {
          if (d.selectOptionBy && d.selectOptionBy !== "value")
            throw new Unsupported("selects an option by position");
          return {
            type: "select",
            target: targetOf(block),
            options: [values(string(d.value))],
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
        const key = values(string(d.keys));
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
        return convertScroll(block);
      default:
        throw new Unsupported("has no equivalent step");
    }
  };

  /** The step for a loop block, and how the blocks inside refer to it. */
  const convertLoop = (block: Block): { step: Step; loop: OpenLoop } => {
    const { data: d } = block;
    const name = string(d.loopId).trim();
    if (name === "" || /[{}]/.test(name))
      throw new Unsupported("has no fixed loop id");
    if (d.resumeLastWorkflow === true)
      throw new Unsupported("goes on where the last run stopped");
    const max = fixed(d.maxLoop, "limit");
    const start = fixed(d.startIndex, "first position");
    const reverse = d.reverseLoop === true;
    const make = (fields: object, columns: string[]) => {
      const step = parseStep({ type: "loop", ...fields, ...settings(block) });
      const over = step.type === "loop" ? step.over : "count";
      return { step, loop: { name, stepId: step.id, over, columns } };
    };
    const kind =
      block.type === "loop-elements" ? "elements" : string(d.loopThrough);
    switch (kind) {
      case "elements": {
        if (start !== 0 || reverse)
          throw new Unsupported("does not go through the elements in order");
        if (string(d.loadMoreAction) && d.loadMoreAction !== "none")
          notes.add(
            `${label(block) || block.type} loaded more elements while it ran. Here the loop uses those on the page when it starts.`,
          );
        const target = targetOf(
          block.type === "loop-elements"
            ? block
            : { ...block, data: { ...d, selector: d.elementSelector } },
        );
        return make(
          { over: "elements", target, ...(max > 0 ? { max } : {}) },
          [],
        );
      }
      case "numbers": {
        const from = fixed(d.fromNumber, "first number");
        const all = fixed(d.toNumber, "last number") - from + 1;
        if (start !== 0 || reverse || all < 1)
          throw new Unsupported("does not count upwards");
        const times = max > 0 ? Math.min(max, all) : all;
        return make({ over: "count", times, from, name }, [name]);
      }
      case "custom-data": {
        const { columns, rows } = customData(name, string(d.loopData));
        if (start !== 0 && reverse)
          throw new Unsupported("starts at a position of the reversed list");
        const ordered = reverse ? rows.reverse() : rows.slice(start);
        const table = {
          columns,
          rows: max > 0 ? ordered.slice(0, max) : ordered,
        };
        if (table.rows.length === 0) throw new Unsupported("has an empty list");
        return make({ over: "rows", table }, columns);
      }
      default:
        throw new Unsupported(
          `loops over data that a workflow here does not have (${kind || "unknown"})`,
        );
    }
  };

  /** Blocks with several outcomes. What follows them cannot be a single list of steps. */
  const BRANCHES = new Set(["conditions", "while-loop"]);
  const LOOPS = new Set(["loop-data", "loop-elements"]);

  const outgoing = (id: string) => {
    const mine = edges.filter((e) => e.source === id);
    const main = mine.filter((e) => /-output-1$/.test(string(e.sourceHandle)));
    return { main, others: mine.filter((e) => !main.includes(e)) };
  };

  const blocksOf = (node: Json): Block[] => {
    const nodeId = string(node.id);
    const type = string(node.label);
    const data = isObject(node.data) ? node.data : {};
    return type === "blocks-group"
      ? objects(data.blocks).map((b) => ({
          type: string(b.id),
          data: isObject(b.data) ? b.data : {},
          nodeId,
        }))
      : [{ type, data, nodeId }];
  };
  const following = (id: string): Json | undefined =>
    outgoing(id)
      .main.map((e) => nodes.get(string(e.target)))
      .find((n) => n !== undefined);

  /** Whether the path from a loop block leads to its breakpoint, or to a block that ends it. */
  const isClosed = (block: Block): boolean => {
    const visited = new Set<string>();
    let begun = false;
    for (
      let at = nodes.get(block.nodeId);
      at && !visited.has(string(at.id));
      at = following(string(at.id))
    ) {
      visited.add(string(at.id));
      for (const { type, data } of blocksOf(at)) {
        if (data === block.data) begun = true;
        else if (!begun || data.disableBlock === true) continue;
        else if (
          type === "loop-breakpoint" &&
          data.loopId === block.data.loopId
        )
          return true;
        else if (BRANCHES.has(type)) return true;
      }
    }
    return false;
  };

  /** Where each node began: the step position and the loops around it. */
  const begun = new Map<string, { step: number; loops: string }>();
  const loopsNow = () => loops.map((l) => l.stepId).join();

  /** Turns the path from an earlier block to this one into a loop. */
  const convertRepeat = (block: Block, back: Json[]): void => {
    const times = fixed(block.data.repeatFor, "number of passes");
    const id = string(back[0]?.target);
    const start = begun.get(id);
    if (back.length !== 1 || !start || start.loops !== loopsNow())
      throw new Unsupported("does not lead back to an earlier block");
    const step = parseStep({
      type: "loop",
      over: "count",
      times,
      ...settings(block),
    });
    steps.splice(start.step, 0, step);
    steps.push({ id: newId(), type: "end" });
    for (const [other, place] of begun)
      if (place.step > start.step)
        begun.set(other, { ...place, step: place.step + 1 });
    notes.add(
      `${label(block) || "A Repeat task block"} became a loop with ${times} passes in total. Check the number.`,
    );
  };

  /** Whether later blocks tell the tabs apart. Otherwise one tab is enough. */
  const usesTabs = [...nodes.values()].some((n) =>
    blocksOf(n).some(
      ({ type, data: d }) =>
        /^(switch|close)-tab$/.test(type) && d.disableBlock !== true,
    ),
  );

  const seen = new Set<string>();
  let node: Json | undefined = trigger;
  while (node) {
    const id = string(node.id);
    seen.add(id);
    const nodeType = string(node.label);
    const blocks = blocksOf(node);
    begun.set(id, { step: steps.length, loops: loopsNow() });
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
        skip(block, "conditions are not supported");
        ended = block.type;
        break;
      }
      if (LOOPS.has(block.type) || block.type === "repeat-task") {
        try {
          if (block.type === "repeat-task") convertRepeat(block, others);
          else {
            if (!isClosed(block))
              throw new Unsupported("has no Loop breakpoint on its path");
            const { step, loop } = convertLoop(block);
            steps.push(step);
            loops.push(loop);
          }
          converted++;
          continue;
        } catch (error) {
          if (error instanceof Unsupported) skip(block, error.message);
          else if (error instanceof FormatError)
            skip(block, `is incomplete (${error.message})`);
          else throw error;
          ended = block.type;
          break;
        }
      }
      if (block.type === "loop-breakpoint") {
        const loop = loops.at(-1);
        if (block.data.clearLoop === true) skip(block, "ends the loop early");
        else if (!loop || loop.name !== string(block.data.loopId).trim())
          skip(block, "does not belong to the innermost loop");
        else {
          loops.pop();
          steps.push({ id: newId(), type: "end" });
          converted++;
          continue;
        }
        ended = block.type;
        break;
      }
      if (block.type === "element-exists" && others.length > 0) {
        skip(block, "has a second path for when the element is missing");
        ended = block.type;
        break;
      }
      if (
        block.type === "active-tab" &&
        steps.every((s) => s.type === "loop")
      ) {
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
    if (others.length > 0 && !blocks.some((b) => b.type === "repeat-task"))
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

  for (const { name } of loops.splice(0).reverse()) {
    steps.push({ id: newId(), type: "end" });
    notes.add(
      `The loop "${name}" repeats only the blocks up to where the conversion stopped.`,
    );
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

  if (converted > 0 && steps.find((s) => s.type !== "loop")?.type !== "open")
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
