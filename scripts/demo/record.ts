// Records the real extension next to a local page. Writes assets/demo.mp4, assets/demo.gif,
// assets/og-preview.png and the copies in website/. Needs ffmpeg on PATH.
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright";
import { launchExtension, until } from "../../test/support/chromium.ts";

const PORT = 18870;
const DESK = `http://127.0.0.1:${PORT}/`;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const work = await mkdtemp(path.join(tmpdir(), "tabrote-demo-"));
const ffmpeg = (...args: string[]) =>
  execFileSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-y", ...args],
    {
      cwd: work,
      stdio: "inherit",
    },
  );
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The page of the demo. Later it changes the id of its button and shows a cookie notice.
let buttonId = "book";
let notice = false;
// Slows the page down during the CSV run, so that every row can be seen.
let delay = 0;
const template = await readFile(path.join(here, "desk.html"), "utf8");
const refs: Record<string, string> = {
  "Ada Lovelace": "PK-1042",
  "Grace Hopper": "PK-1043",
  "Alan Turing": "PK-1044",
  "Mary Jackson": "PK-1045",
};
const server = createServer(async (request, response) => {
  await wait(delay);
  const url = new URL(request.url ?? "/", DESK);
  const name = url.searchParams.get("name");
  const content = name
    ? `<h1>Pickup booked</h1><p>For ${refs[name] ? name : "you"}, ${url.searchParams.get("city") ?? ""}</p><p>Reference</p><p class="ref" id="reference">${refs[name] ?? "PK-1000"}</p>`
    : `<h1>Book a pickup</h1><form>
       <label>Name <input name="name" autocomplete="off"></label>
       <label>City <select name="city"><option>Berlin</option><option>Paris</option><option>Rome</option></select></label>
       <label class="line"><input type="checkbox" name="mail"> Send a confirmation</label>
       <button id="${buttonId}">Book pickup</button></form>
       ${notice ? '<div id="cookies"><b>We value your privacy</b><p>This page uses cookies.</p></div>' : ""}`;
  response.setHeader("content-type", "text/html");
  response.end(template.replace("<!--content-->", content));
});
await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));

const ext = await launchExtension({
  viewport: { width: 440, height: 590 },
  deviceScaleFactor: 1.5,
});
const { editor } = ext;
await editor.setViewportSize({ width: 780, height: 590 });
await editor.emulateMedia({ colorScheme: "dark" });

/** A pointer drawn for the recording only. It is not part of the extension. */
async function point(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("Nothing to point at");
  await page.evaluate(
    ([x, y]) => {
      let dot = document.getElementById("demo-pointer");
      if (!dot) {
        dot = document.createElement("div");
        dot.id = "demo-pointer";
        Object.assign(dot.style, {
          position: "fixed",
          left: "0",
          top: "0",
          width: "18px",
          height: "18px",
          margin: "-9px 0 0 -9px",
          borderRadius: "50%",
          background: "rgba(255,196,84,.8)",
          border: "2px solid #0a100d",
          transform: "translate(220px,300px)",
          transition: "transform .35s ease-out",
          pointerEvents: "none",
          zIndex: "2147483647",
        });
        document.documentElement.append(dot);
        dot.getBoundingClientRect();
      }
      dot.style.transform = `translate(${x}px,${y}px)`;
    },
    [box.x + box.width / 2, box.y + box.height / 2] as const,
  );
  await wait(450);
}
async function click(page: Page, target: Locator) {
  await point(page, target);
  await target.click();
  await wait(300);
}
const button = (name: string) =>
  editor.getByRole("button", { name, exact: true });

// Both pages are photographed together, so that cause and effect stay in step. The left picture
// follows the newest page that is not the editor.
const frames: { at: number; id: string }[] = [];
const captions: { at: number; text: string }[] = [];
const started = performance.now();
const now = () => (performance.now() - started) / 1000;
let running = true;
let lastLeft: Buffer | undefined;
const blank = (page: Page) =>
  page.url() === "about:blank" || page.url().startsWith("chrome");
const capture = async () => {
  while (running) {
    const at = now();
    const page = ext.context.pages().findLast((p) => p !== editor && !blank(p));
    const left = await page
      ?.screenshot({ type: "jpeg", quality: 95, timeout: 2000 })
      .catch(() => undefined);
    lastLeft = left ?? lastLeft;
    const right = await editor.screenshot({ type: "jpeg", quality: 95 });
    if (!lastLeft) continue;
    const id = String(frames.length).padStart(4, "0");
    await writeFile(path.join(work, `l${id}.jpg`), lastLeft);
    await writeFile(path.join(work, `r${id}.jpg`), right);
    frames.push({ at, id });
  }
};
const caption = (text: string) => captions.push({ at: now(), text });

const desk = await ext.context.newPage();
await desk.goto(DESK);
await desk.bringToFront();
await ext.ask({ from: "ui", type: "record" });
await desk.locator("tabrote-bar").waitFor({ state: "attached" });
const capturing = capture();

caption("Do the task once while tabrote records it");
await wait(1800);
await click(desk, desk.getByLabel("Name"));
await desk.keyboard.type("Ada Lovelace", { delay: 55 });
await click(desk, desk.getByText("Send a confirmation"));
await click(desk, desk.locator("button"));
await desk.locator("#reference").waitFor();
await wait(900);
// "Read text" is the first button of the bar, which is in a closed shadow root.
await desk.mouse.click(243, 554);
await wait(500);
await click(desk, desk.locator("#reference"));
await wait(900);
const opening = ext.context.waitForEvent("page");
await ext.ask({ from: "ui", type: "stop-recording" });
const extra = await opening;
await extra.waitForURL(/#/);
const id = extra.url().split("#")[1] ?? "";
await extra.close();
const flow = (await ext.local()).workflows?.[id];
if (!flow) throw new Error("Nothing was recorded");
await editor.evaluate((hash) => {
  location.hash = hash;
}, id);
await editor.bringToFront();
caption("Every action becomes a step you can edit");
await wait(1200);
await click(editor, editor.locator(".summary").nth(3));
await wait(2600);
await click(editor, editor.locator(".summary").nth(3));

buttonId = "submit-7f3";
caption("The site renames its button: a fallback selector takes over");
await click(editor, button("Run"));
await editor.getByText("Needed a fallback:").waitFor();
await wait(700);
await point(editor, button("Use it first"));
await wait(2600);

notice = true;
await ext.save({ ...flow, name: "Book a pickup", timeoutMs: 700 });
caption("When a step does fail, it says why");
await click(editor, button("Breakpoint at step 4"));
await click(editor, button("Debug"));
await editor.getByText("Paused before step 4.").waitFor();
await editor.bringToFront();
await wait(1500);
await click(editor, button("Next step"));
await editor.getByText("Step 4 failed.").waitFor();
await editor.locator(".diagnosis").scrollIntoViewIfNeeded();
await wait(3000);
await editor.evaluate(() => scrollTo(0, 0));
await click(editor, button("Stop"));
await until("the end", async () => !(await ext.session()).live);
notice = false;
for (const page of ext.context.pages())
  if (page !== editor && page !== desk) await page.close();

caption("Put {{name}} in a step and run it once per CSV row");
await click(editor, editor.locator(".summary").nth(1));
const text = editor.getByLabel("Text", { exact: true });
await click(editor, text);
await text.fill("");
await text.pressSequentially("{{name}}", { delay: 60 });
await editor.keyboard.press("Tab");
await wait(900);
await editor.evaluate(() => scrollTo(0, 0));
await point(editor, button("Run over CSV"));
const [chooser] = await Promise.all([
  editor.waitForEvent("filechooser"),
  button("Run over CSV").click(),
]);
await chooser.setFiles({
  name: "pickups.csv",
  mimeType: "text/csv",
  buffer: Buffer.from("name\nGrace Hopper\nAlan Turing\nMary Jackson\n"),
});
await wait(1300);
delay = 300;
await click(editor, button("Start"));
await until("the CSV run", async () => !(await ext.session()).live);
await editor.bringToFront();
await wait(600);
await point(editor, button("Download CSV").first());
await wait(2600);
caption("Export JSON or a Playwright script. No server, no account.");
await editor.evaluate(() => scrollTo(0, 0));
await point(editor, button("Export JSON"));
await wait(1200);
await point(editor, button("Export Playwright"));
await wait(2200);
const end = now();
running = false;
await capturing;

// The preview image shows the explained failure, drawn from the stored result of that run.
const logo = `data:image/svg+xml;base64,${await readFile(path.join(root, "src/icons/icon.svg"), "base64")}`;
const stage = await ext.context.newPage();
await stage.setViewportSize({ width: 1920, height: 1080 });
await stage.setContent(
  (await readFile(path.join(here, "stage.html"), "utf8")).replace(
    "logo.svg",
    logo,
  ),
);
for (const [index, item] of captions.entries()) {
  await stage.locator("#text").evaluate((element, value) => {
    element.textContent = value;
  }, item.text);
  await stage.screenshot({
    path: path.join(work, `s${index}.png`),
    scale: "css",
  });
}
const failure =
  frames.findLast((f) => f.at < (captions[4]?.at ?? 0) - 1.2) ?? frames[0];
const shot = await readFile(path.join(work, `r${failure?.id}.jpg`), "base64");
await stage.setViewportSize({ width: 1280, height: 640 });
await stage.setContent(
  (await readFile(path.join(here, "og.html"), "utf8"))
    .replace("logo.svg", logo)
    .replace("shot.png", `data:image/jpeg;base64,${shot}`),
);
await stage.screenshot({
  path: path.join(work, "og-preview.png"),
  scale: "css",
});
await ext.close();
server.closeAllConnections();
server.close();

/** Writes an ffmpeg concat list in which each image lasts until the next one. */
async function list(name: string, items: { at: number; file: string }[]) {
  const lines = items.map(
    (item, i) =>
      `file '${item.file}'\nduration ${((items[i + 1]?.at ?? end) - item.at).toFixed(3)}`,
  );
  await writeFile(
    path.join(work, name),
    `${lines.join("\n")}\nfile '${items.at(-1)?.file}'\n`,
  );
}
for (const first of [captions[0], frames[0]]) if (first) first.at = 0;
await list(
  "stage.txt",
  captions.map((c, i) => ({ at: c.at, file: `s${i}.png` })),
);
await list(
  "left.txt",
  frames.map((f) => ({ at: f.at, file: `l${f.id}.jpg` })),
);
await list(
  "right.txt",
  frames.map((f) => ({ at: f.at, file: `r${f.id}.jpg` })),
);
const input = (name: string) => ["-f", "concat", "-safe", "0", "-i", name];
ffmpeg(
  ...input("stage.txt"),
  ...input("left.txt"),
  ...input("right.txt"),
  "-filter_complex",
  "[0]fps=30[s];[1]fps=30[l];[2]fps=30[r];[s][l]overlay=30:165[a];[a][r]overlay=720:165,format=yuv420p",
  "-t",
  end.toFixed(2),
  "-c:v",
  "libx264",
  "-preset",
  "slow",
  "-crf",
  "20",
  "-movflags",
  "+faststart",
  "demo.mp4",
);
ffmpeg(
  "-i",
  "demo.mp4",
  "-vf",
  "fps=8,scale=960:-2:flags=lanczos,palettegen",
  "-frames:v",
  "1",
  "-update",
  "1",
  "palette.png",
);
ffmpeg(
  "-i",
  "demo.mp4",
  "-i",
  "palette.png",
  "-lavfi",
  "fps=8,scale=960:-2:flags=lanczos[v];[v][1:v]paletteuse=dither=none:diff_mode=rectangle",
  "demo.gif",
);
ffmpeg(
  "-ss",
  (failure?.at ?? 0).toFixed(2),
  "-i",
  "demo.mp4",
  "-frames:v",
  "1",
  "-update",
  "1",
  "-q:v",
  "4",
  "poster.jpg",
);
for (const [name, target] of [
  ["demo.mp4", "assets"],
  ["demo.gif", "assets"],
  ["og-preview.png", "assets"],
  ["demo.mp4", "website"],
  ["poster.jpg", "website"],
  ["og-preview.png", "website"],
] as const) {
  await copyFile(path.join(work, name), path.join(root, target, name));
  console.log(
    `${target}/${name}: ${((await stat(path.join(work, name))).size / 1e6).toFixed(2)} MB`,
  );
}
console.log(
  `${end.toFixed(1)} s, ${frames.length} captured frames, captions at ${captions.map((c) => c.at.toFixed(1)).join(", ")}`,
);
await rm(work, { recursive: true, force: true, maxRetries: 5 });
if (end < 30 || end > 60)
  throw new Error("The video must be 30 to 60 seconds long");
