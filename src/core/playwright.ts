import {
  type Loop,
  MAX_PASSES,
  type Selector,
  type Step,
  type TabChoice,
  type Target,
  type Workflow,
} from "./model.ts";
import { outputColumns } from "./run.ts";
import { choiceOf } from "./tabs.ts";
import { neededInputs, parts, valuesOfPass } from "./template.ts";

/** Loops around the step being written: the id of the loop step and the number in its variables. */
type Around = { id: string; n: number }[];

const quote = (value: string | Record<string, string>) =>
  JSON.stringify(value)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/** A template as a JavaScript expression that reads from `values`. */
function expression(template: string, url = false): string {
  const pieces = parts(template).map((part, i) => {
    if ("text" in part) return quote(part.text);
    const read = `value(${quote(part.name)})`;
    return url && i > 0 ? `encodeURIComponent(${read})` : read;
  });
  return pieces.length === 0 ? '""' : pieces.join(" + ");
}

/** Matches text the way the extension does: whole text, spaces collapsed, case kept. */
function exactText(value: string): string {
  return parts(value).every((part) => "text" in part)
    ? quote(value)
    : expression(value);
}

function locator(selector: Selector): string {
  switch (selector.kind) {
    case "css":
      return selector.value
        .split(" >>> ")
        .map((part) => `.locator(${prefixed("css=", part)})`)
        .join("");
    case "xpath":
      return `.locator(${prefixed("xpath=", selector.value)})`;
    case "label":
      return `.getByLabel(${exactText(selector.value)}, { exact: true })`;
    case "text":
      return selector.tag
        ? `.locator(${quote(selector.tag)}).filter({ hasText: whole(${exactText(selector.value)}) })`
        : `.getByText(${exactText(selector.value)}, { exact: true })`;
  }
}

function prefixed(engine: string, value: string): string {
  return expression(engine + value);
}

const candidates = (selectors: Selector[]) =>
  `[${selectors.map((s) => `(at) => at${locator(s)}`).join(", ")}]`;

/** Selectors of a target as they have to be written inside a loop element. */
const own = ({ selectors, within }: Target): Selector[] =>
  within
    ? selectors.map((s) =>
        s.kind === "xpath"
          ? { ...s, value: s.value.replace(/^(\(*)\//, "$1./") }
          : s,
      )
    : selectors;

const pathTo = (target: Target) =>
  `[${[...(target.frames ?? []), own(target)].map(candidates).join(", ")}]`;

/** Where the search for a target starts: the page, or the element of a loop pass. */
function origin(
  target: Target,
  around: Around,
  timeout: number | string,
): string {
  if (!target.within) return "page";
  const loop = around.find(({ id }) => id === target.within);
  return loop
    ? `await item(loop${loop.n}, pass${loop.n}, ${timeout})`
    : 'missing("The step looks inside the element of a loop, but it is not in that loop")';
}

/** A tab choice as arguments: what to compare, and with what. */
function tabArguments(choice: TabChoice): string {
  if ("index" in choice) return `"number", ${choice.index}`;
  return "url" in choice
    ? `"address", ${expression(choice.url, true)}`
    : `"title", ${expression(choice.title)}`;
}

function lines(
  step: Exclude<Step, { type: "loop" | "end" }>,
  timeoutMs: number,
  around: Around,
): string[] {
  const timeout = step.timeoutMs ?? timeoutMs;
  const n = around.at(-1)?.n ?? "";
  const place = (target: Target, options: string) =>
    `await find(${origin(target, around, timeout)}, ${pathTo(target)}, ${options})`;
  const find = (target: Target, extra = "") =>
    place(
      target,
      `{ timeout: ${timeout}${target.first ? ", first: true" : ""}${extra} }`,
    );
  const limit = `{ timeout: ${timeout} }`;
  switch (step.type) {
    case "open":
      return [
        ...(step.newTab ? ["page = await newTab();"] : []),
        `await page.goto(${expression(step.url, true)}, { waitUntil: "domcontentloaded" });`,
      ];
    case "click":
      return [`await (${find(step.target)}).click(${limit});`];
    case "dblclick":
      return [`await (${find(step.target)}).dblclick(${limit});`];
    case "type":
      return [
        `await (${find(step.target)}).fill(${expression(step.value)}, ${limit});`,
      ];
    case "select":
      return [
        `await (${find(step.target)}).selectOption([${step.options.map((o) => expression(o)).join(", ")}], ${limit});`,
      ];
    case "check":
      return [
        `await (${find(step.target, ", hidden: true")}).setChecked(${step.checked}, { timeout: ${timeout}, force: true });`,
      ];
    case "press":
      return step.target
        ? [
            `await (${find(step.target)}).press(${quote(step.key === " " ? "Space" : step.key)}, ${limit});`,
          ]
        : [
            `await page.keyboard.press(${quote(step.key === " " ? "Space" : step.key)});`,
          ];
    case "extract": {
      const read =
        step.from === "value"
          ? "el.value ?? ''"
          : step.from === "attribute"
            ? `el.getAttribute(${quote(step.attribute ?? "")}) ?? ''`
            : "el.innerText.trim()";
      return step.all
        ? [
            `lists${n}[${quote(step.column)}] = await (${find(step.target, ", all: true")}).evaluateAll((els) => els.map((el) => ${read}));`,
          ]
        : [
            `values[${quote(step.column)}] = single${n}[${quote(step.column)}] = await (${find(step.target, ", hidden: true")}).evaluate((el) => ${read});`,
          ];
    }
    case "wait":
      return [`await page.waitForTimeout(${step.ms});`];
    case "waitFor":
      return [
        step.state === "visible"
          ? `${find(step.target, ", any: true")};`
          : `await gone(async () => ${origin(step.target, around, 0)}, ${pathTo(step.target)}, ${timeout});`,
      ];
    case "scroll": {
      if (step.to || step.by) {
        const box = step.target
          ? find(step.target, ", hidden: true")
          : 'page.locator("html")';
        const { x, y } = step.to ?? step.by ?? { x: 0, y: 0 };
        return [
          `await scroll(${box}, ${x}, ${y}, ${step.by !== undefined}, ${timeout});`,
        ];
      }
      return step.target
        ? [
            `await (${find(step.target, ", hidden: true")}).scrollIntoViewIfNeeded(${limit});`,
          ]
        : [
            "await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));",
          ];
    }
    case "tab":
      return [
        `page = await enter((await findTabs(${tabArguments(choiceOf(step) as TabChoice)}, ${timeout}))[0]);`,
      ];
    case "close": {
      const choice = choiceOf(step);
      return [
        `page = await closeTabs(${choice ? `await findTabs(${tabArguments(choice)}, ${timeout})` : "[page]"});`,
      ];
    }
  }
}

const WHOLE = `/** Builds a pattern for the whole text of an element, with spaces collapsed. */
function whole(text) {
  const escaped = text.trim().split(/\\s+/).map((word) => word.replace(/[.*+?^\${}()|[\\]\\\\/]/g, "\\\\$&"));
  return new RegExp("^\\\\s*" + escaped.join("\\\\s+") + "\\\\s*$");
}

`;

const HELPERS = `/** The first candidate that matches exactly one usable element, or undefined. */
async function pick(at, candidates, options) {
  for (const make of candidates) {
    const found = make(at);
    const count = await found.count();
    if (options.all && count > 0) return found;
    if (count === 0 || (count > 1 && !options.first && !options.any)) continue;
    if (options.hidden) return found.first();
    for (let i = 0; i < count; i++) if (await found.nth(i).isVisible()) return found.nth(i);
  }
}

/** Walks through the iframes, then finds the element. Tries the candidates in turn until the time is up. */
async function find(start, path, options) {
  const end = Date.now() + options.timeout;
  do {
    let at = start;
    for (const [i, candidates] of path.entries()) {
      const last = i === path.length - 1;
      const found = await pick(at, candidates, last ? options : { hidden: true, first: options.first });
      if (!found) {
        at = undefined;
        break;
      }
      at = last ? found : found.contentFrame();
    }
    if (at) return at;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < end);
  throw new Error("No selector matched one visible element within " + options.timeout + " ms");
}
`;

const GONE = `
/** Waits until nothing visible matches any more. */
async function gone(start, path, timeout) {
  const end = Date.now() + timeout;
  const visible = async () => find(await start(), path, { timeout: 0, any: true });
  while (await visible().then(() => true, () => false)) {
    if (Date.now() > end) throw new Error("The element is still visible after " + timeout + " ms");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
`;

const TABS = `
/** Tabs the script was in before the current one, latest last. */
let before = [];

async function enter(next) {
  if (next !== page) before = [...before.filter((tab) => tab !== next), page];
  await next.waitForLoadState("domcontentloaded");
  return next;
}
`;

const NEW_TAB = `
/** Opens a tab, unless nothing has been opened in the current one. */
const newTab = async () => (page.url() === "about:blank" ? page : enter(await context.newPage()));
`;

const FIND_TABS = `
/** Waits for open tabs with this number, in the order they opened, or this address or title. */
async function findTabs(what, wanted, timeout) {
  const end = Date.now() + timeout;
  // A star stands for any text.
  const pattern = new RegExp("^" + String(wanted).trim().split("*").map((text) => text.replace(/[.+?^\${}()|[\\]\\\\/]/g, "\\\\$&")).join("[^]*") + "$");
  const fits = async (tab, i) => {
    if (what === "number") return i === wanted;
    if (what === "title") return pattern.test((await tab.title().catch(() => "")).trim());
    return pattern.test(String(wanted).includes("#") ? tab.url() : tab.url().replace(/#.*/, ""));
  };
  for (;;) {
    const found = [];
    for (const [i, tab] of context.pages().entries()) if (await fits(tab, i)) found.push(tab);
    if (found.length > 0) return found;
    if (Date.now() > end) throw new Error("There is no open tab with the " + what + " " + (what === "number" ? wanted + 1 : wanted));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
`;

const CLOSE_TABS = `
/** Closes tabs and gives the one to go on in: the one used before, or an empty one after the last. */
async function closeTabs(tabs) {
  for (const tab of tabs) await tab.close();
  if (!page.isClosed()) return page;
  before = before.filter((tab) => !tab.isClosed());
  return before.pop() ?? context.pages().at(-1) ?? context.newPage();
}
`;

const SCROLL = `
/** Scrolls by a distance, or to a position. Waits a little for a page that grows while it is scrolled. */
async function scroll(box, x, y, by, timeout) {
  await box.evaluate(async (el, { x, y, by, timeout }) => {
    if (/^(html|body)$/.test(el.localName)) el = document.scrollingElement ?? el;
    // The page hears of a scroll in the next frame. Waiting for it lets the next step see what the page did with it.
    const heard = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (by) {
      el.scrollBy({ left: x, top: y, behavior: "instant" });
      return heard();
    }
    const end = Date.now() + timeout;
    let height = 0;
    let grown = 0;
    do {
      el.scrollTo({ left: x, top: y, behavior: "instant" });
      if (el.scrollHeight - el.clientHeight >= y) return heard();
      if (el.scrollHeight !== height) grown = Date.now();
      height = el.scrollHeight;
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < end && Date.now() - grown < 1000);
  }, { x, y, by, timeout });
}
`;

const RECORDS = `
const length = Math.max(0, ...Object.values(lists).map((list) => list.length));
const records = length === 0
  ? [single]
  : Array.from({ length }, (_, i) => ({
      ...single,
      ...Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, list[i] ?? ""])),
    }));
console.log(JSON.stringify(records, null, 2));
`;

const LOOPS = `
let passes = 0;
/** Counts the passes of all loops, so that the script cannot go on without end. */
function reserve(count) {
  passes += count;
  if (passes > ${MAX_PASSES}) throw new Error("The loops would make " + passes + " passes. The limit is ${MAX_PASSES}");
  return count;
}
`;

const ITEMS = `
/** Finds the elements of a loop and marks them, so that others may disappear in between. */
async function startLoop(mark, start, path, timeout, max) {
  const options = { timeout, all: true };
  const loop = { mark, start, path, found: 0, count: 0 };
  const list = await find(await start(timeout), path, options);
  loop.found = await number(list, mark);
  loop.count = reserve(Math.min(loop.found, max));
  return loop;
}

const number = (list, mark) =>
  list.evaluateAll((els, name) => {
    for (const el of els[0]?.getRootNode().querySelectorAll("[" + name + "]") ?? []) el.removeAttribute(name);
    for (const [i, el] of els.entries()) el.setAttribute(name, i);
    return els.length;
  }, mark);

/** The element of a loop pass. After a page load the list is numbered again if it is as long as before. */
async function item(loop, index, timeout) {
  const end = Date.now() + timeout;
  let now = 0;
  do {
    const at = await loop.start(Math.max(0, end - Date.now()));
    const marked = at.locator("[" + loop.mark + '="' + index + '"]');
    if ((await marked.count()) === 1) return marked;
    const list = await find(at, loop.path, { timeout: 0, all: true }).catch(() => undefined);
    now = list ? await list.count() : 0;
    if (now === loop.found) {
      await number(list, loop.mark);
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < end);
  throw new Error("The loop started with " + loop.found + " elements and the page has " + now + " now");
}
`;

const MISSING = `
function missing(reason) {
  throw new Error(reason);
}
`;

const JOIN = `
/** Joins lists by position, adds the records of the loops inside, and repeats single values on all. */
function join(single, lists, rows) {
  const length = Math.max(0, ...Object.values(lists).map((list) => list.length));
  const joined = Array.from({ length }, (_, i) =>
    Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, list[i] ?? ""])));
  const all = [...joined, ...rows].map((row) => ({ ...single, ...row }));
  return all.length === 0 && Object.keys(single).length > 0 ? [single] : all;
}
`;

/** Writes the steps, with a block for each loop. */
function writeSteps(workflow: Workflow, extracts: boolean): string {
  const result: string[] = [];
  const around: Around = [];
  let count = 0;
  const put = (...code: string[]) => {
    const space = "  ".repeat(around.length + 1);
    result.push(...code.map((line) => space + line));
  };
  const optional = (code: string[]) => [
    "try {",
    ...code.map((line) => `  ${line}`),
    "} catch (error) {",
    '  console.error("Skipped an optional step: " + error.message);',
    "}",
  ];

  const begin = (loop: Loop) => {
    count++;
    const n = count;
    let total: string;
    let values: string;
    const name = loop.name === undefined ? "" : quote(loop.name);
    if (loop.over === "elements") {
      const { target } = loop;
      const timeout = loop.timeoutMs ?? workflow.timeoutMs;
      const frames = (target.frames ?? []).map(candidates);
      const start = target.within
        ? origin(target, around, "timeout")
        : frames.length > 0
          ? `(await find(page, [${frames.join(", ")}], { timeout, hidden: true${target.first ? ", first: true" : ""} })).contentFrame()`
          : "page";
      const code = `loop${n} = await startLoop("data-tabrote-${n}", async (timeout) => ${start}, [${candidates(own(target))}], ${timeout}, ${loop.max ?? "Infinity"});`;
      if (loop.optional)
        put(`let loop${n} = { count: 0 };`, ...optional([code]));
      else put(`const ${code}`);
      total = `loop${n}.count`;
      values = name && `{ ${name}: String(pass${n} + 1) }`;
    } else if (loop.over === "count") {
      put(`const count${n} = reserve(${loop.times});`);
      total = `count${n}`;
      values = name && `{ ${name}: String(pass${n} + ${loop.from ?? 1}) }`;
    } else {
      const rows = loop.table.rows.map((_, i) => valuesOfPass(loop, i));
      if (rows.length === 0 && !loop.optional)
        put('throw new Error("No CSV is attached to this loop");');
      put(
        `const table${n} = [`,
        ...rows.map((row) => `  ${quote(row)},`),
        "];",
        `reserve(table${n}.length);`,
      );
      total = `table${n}.length`;
      values = `table${n}[pass${n}]`;
    }
    put(
      `const before${n} = { ...values };`,
      `for (let pass${n} = 0; pass${n} < ${total}; pass${n}++) {`,
    );
    around.push({ id: loop.id, n });
    put(
      `values = { ...before${n} };`,
      `scopes.push(${values || "{}"});`,
      ...(extracts
        ? [
            `const single${n} = {};`,
            `const lists${n} = {};`,
            `const rows${n} = [];`,
          ]
        : []),
    );
  };

  for (const step of workflow.steps) {
    if (step.type === "end") {
      const n = around.at(-1)?.n;
      const outer = around.at(-2)?.n ?? "";
      put(
        ...(extracts
          ? [`rows${outer}.push(...join(single${n}, lists${n}, rows${n}));`]
          : []),
        "scopes.pop();",
      );
      around.pop();
      put("}");
      continue;
    }
    if (step.note) put(`// ${step.note.replace(/[\r\n\u2028\u2029]+/g, " ")}`);
    if (step.type === "loop") {
      begin(step);
      continue;
    }
    const code = lines(step, workflow.timeoutMs, around);
    put(...(step.optional ? optional(code) : code));
  }
  return result.join("\n");
}

/** A standalone script that needs only the `playwright` package. */
export function toPlaywright(workflow: Workflow): string {
  const names = neededInputs(workflow);
  const stored = new Map(workflow.inputs.map((i) => [i.name, i]));
  const defaults = names.flatMap((name) => {
    const input = stored.get(name);
    return input?.value === undefined || input.secret
      ? []
      : [`  ${quote(name)}: ${quote(input.value)},`];
  });
  const open = names.filter((name) => {
    const input = stored.get(name);
    return input?.value === undefined || input.secret;
  });
  const title = workflow.name.replace(/[\r\n\u2028\u2029]+/g, " ");
  const extracts = outputColumns(workflow.steps).length > 0;
  const has = (test: (step: Step) => boolean) => workflow.steps.some(test);
  const loops = has((step) => step.type === "loop");
  const code = writeSteps(workflow, extracts);
  const reads = code.includes('value("');
  const setup = [
    ...(names.length > 0
      ? [
          "// Values for the placeholders. A JSON object in the file given as argument overrides them.",
          ...(open.length > 0
            ? [`// Not set here: ${open.map(quote).join(", ")}`]
            : []),
        ]
      : []),
    ...(reads || extracts || loops
      ? [
          `${loops ? "let" : "const"} values = {${defaults.length > 0 ? `\n${defaults.join("\n")}\n` : ""}};`,
        ]
      : []),
    ...(names.length > 0
      ? [
          'if (process.argv[2]) Object.assign(values, JSON.parse(await readFile(process.argv[2], "utf8")));',
        ]
      : []),
    ...(loops
      ? [
          "/** Values of the loops being run, innermost last. */",
          "const scopes = [];",
        ]
      : []),
    ...(reads
      ? [
          "function value(name) {",
          ...(loops
            ? [
                "  const scope = scopes.findLast((own) => Object.hasOwn(own, name));",
                "  if (scope) return scope[name];",
              ]
            : []),
          '  if (values[name] === undefined) throw new Error("There is no value for " + name);',
          "  return String(values[name]);",
          "}",
        ]
      : []),
    ...(extracts
      ? [
          "const single = {};",
          "const lists = {};",
          ...(loops ? ["const rows = [];"] : []),
        ]
      : []),
  ];
  return `// ${title}
// Exported from tabrote. Setup: npm install playwright && npx playwright install chromium
// Run: node <this file>${names.length > 0 ? " [inputs.json]" : ""}
import { chromium } from "playwright";
${names.length > 0 ? 'import { readFile } from "node:fs/promises";\n' : ""}
${setup.length > 0 ? `${setup.join("\n")}\n\n` : ""}${code.includes("whole(") ? WHOLE : ""}${HELPERS}${has((s) => s.type === "waitFor" && s.state === "hidden") ? GONE : ""}${/\b(enter|newTab|closeTabs)\(/.test(code) ? TABS : ""}${code.includes("newTab()") ? NEW_TAB : ""}${code.includes("findTabs(") ? FIND_TABS : ""}${code.includes("closeTabs(") ? CLOSE_TABS : ""}${code.includes("await scroll(") ? SCROLL : ""}${loops ? LOOPS : ""}${code.includes("startLoop(") ? ITEMS : ""}${code.includes("missing(") ? MISSING : ""}${loops && extracts ? JOIN : ""}
const browser = await chromium.launch({ headless: process.env.HEADLESS === "1" });
const context = await browser.newContext();
let page = await context.newPage();
try {
${code}
} finally {
  await browser.close();
}
${!extracts ? "" : loops ? "\nconsole.log(JSON.stringify(join(single, lists, rows), null, 2));\n" : RECORDS}`;
}
