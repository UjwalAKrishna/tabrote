import type { Selector, Step, Target, Workflow } from "./model.ts";
import { outputColumns } from "./run.ts";
import { neededInputs, parts } from "./template.ts";

const quote = (value: string) =>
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

function place(target: Target, options: string): string {
  const frames = (target.frames ?? []).map(candidates);
  return `await find(page, [${[...frames, candidates(target.selectors)].join(", ")}], ${options})`;
}

function lines(step: Step, timeoutMs: number): string[] {
  const timeout = step.timeoutMs ?? timeoutMs;
  const find = (target: Target, extra = "") =>
    place(
      target,
      `{ timeout: ${timeout}${target.first ? ", first: true" : ""}${extra} }`,
    );
  const limit = `{ timeout: ${timeout} }`;
  switch (step.type) {
    case "open":
      return [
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
            `lists[${quote(step.column)}] = await (${find(step.target, ", all: true")}).evaluateAll((els) => els.map((el) => ${read}));`,
          ]
        : [
            `values[${quote(step.column)}] = single[${quote(step.column)}] = await (${find(step.target, ", hidden: true")}).evaluate((el) => ${read});`,
          ];
    }
    case "wait":
      return [`await page.waitForTimeout(${step.ms});`];
    case "waitFor":
      return [
        step.state === "visible"
          ? `${find(step.target, ", any: true")};`
          : `await gone(page, [${[...(step.target.frames ?? []), step.target.selectors].map(candidates).join(", ")}], ${timeout});`,
      ];
    case "scroll":
      return step.target
        ? [
            `await (${find(step.target, ", hidden: true")}).scrollIntoViewIfNeeded(${limit});`,
          ]
        : [
            "await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));",
          ];
    case "tab":
      return [`page = await tab(${step.index}, ${timeout});`];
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
async function find(page, path, options) {
  const end = Date.now() + options.timeout;
  do {
    let at = page;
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
async function gone(page, path, timeout) {
  const end = Date.now() + timeout;
  while (await find(page, path, { timeout: 0, any: true }).then(() => true, () => false)) {
    if (Date.now() > end) throw new Error("The element is still visible after " + timeout + " ms");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
`;

const TAB = `
/** Waits for the tab with this number, in the order they opened. */
async function tab(index, timeout) {
  const end = Date.now() + timeout;
  while (!context.pages()[index]) {
    if (Date.now() > end) throw new Error("Tab " + (index + 1) + " did not open");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const next = context.pages()[index];
  await next.waitForLoadState("domcontentloaded");
  return next;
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
  const body = workflow.steps.flatMap((step) => {
    const code = lines(step, workflow.timeoutMs);
    const note = step.note
      ? [`  // ${step.note.replace(/[\r\n\u2028\u2029]+/g, " ")}`]
      : [];
    return step.optional
      ? [
          ...note,
          "  try {",
          ...code.map((line) => `    ${line}`),
          "  } catch (error) {",
          '    console.error("Skipped an optional step: " + error.message);',
          "  }",
        ]
      : [...note, ...code.map((line) => `  ${line}`)];
  });
  const code = body.join("\n");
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
    ...(reads || extracts
      ? [
          `const values = {${defaults.length > 0 ? `\n${defaults.join("\n")}\n` : ""}};`,
        ]
      : []),
    ...(names.length > 0
      ? [
          'if (process.argv[2]) Object.assign(values, JSON.parse(await readFile(process.argv[2], "utf8")));',
        ]
      : []),
    ...(reads
      ? [
          "function value(name) {",
          '  if (values[name] === undefined) throw new Error("There is no value for " + name);',
          "  return String(values[name]);",
          "}",
        ]
      : []),
    ...(extracts ? ["const single = {};", "const lists = {};"] : []),
  ];
  return `// ${title}
// Exported from tabrote. Setup: npm install playwright && npx playwright install chromium
// Run: node <this file>${names.length > 0 ? " [inputs.json]" : ""}
import { chromium } from "playwright";
${names.length > 0 ? 'import { readFile } from "node:fs/promises";\n' : ""}
${setup.length > 0 ? `${setup.join("\n")}\n\n` : ""}${code.includes("whole(") ? WHOLE : ""}${HELPERS}${has((s) => s.type === "waitFor" && s.state === "hidden") ? GONE : ""}${has((s) => s.type === "tab") ? TAB : ""}
const browser = await chromium.launch({ headless: process.env.HEADLESS === "1" });
const context = await browser.newContext();
let page = await context.newPage();
try {
${code}
} finally {
  await browser.close();
}
${extracts ? RECORDS : ""}`;
}
