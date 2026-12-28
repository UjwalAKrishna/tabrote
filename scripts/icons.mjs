// Renders src/icons/icon-<size>.png from icon.svg. Run by hand when the logo changes; the PNG
// files are committed so that a build does not need a browser.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const folder = new URL("../src/icons/", import.meta.url);
const svg = await readFile(new URL("icon.svg", folder), "utf8");
const browser = await chromium.launch();
for (const size of [16, 32, 48, 128]) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
  });
  await page.setContent(
    `<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
  );
  await page.screenshot({
    path: fileURLToPath(new URL(`icon-${size}.png`, folder)),
    omitBackground: true,
  });
}
await browser.close();
