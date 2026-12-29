// Bundles the extension into dist/extension for loading unpacked, and writes
// dist/tabrote-<version>-chrome.zip and dist/SHA256SUMS.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { zip } from "./zip.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const at = (...parts) => path.join(root, ...parts);
const { version, description } = JSON.parse(
  await readFile(at("package.json"), "utf8"),
);

const icons = Object.fromEntries(
  [16, 32, 48, 128].map((size) => [size, `icons/icon-${size}.png`]),
);
const manifest = {
  manifest_version: 3,
  name: "tabrote: browser task recorder",
  short_name: "tabrote",
  version,
  description,
  homepage_url: "https://github.com/UjwalAKrishna/tabrote",
  minimum_chrome_version: "125",
  icons,
  action: {
    default_title: "tabrote",
    default_popup: "popup.html",
    default_icon: icons,
  },
  options_ui: { page: "editor.html", open_in_tab: true },
  background: { service_worker: "background.js" },
  permissions: ["alarms", "scripting", "storage", "webNavigation"],
  host_permissions: ["http://*/*", "https://*/*"],
  // connect-src keeps the extension's own pages and worker from contacting any server.
  content_security_policy: {
    extension_pages:
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  },
  incognito: "not_allowed",
};

async function bundle(entry) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    target: "chrome125",
    // Not minified, so that users and store reviewers can read what they install.
    minify: false,
    charset: "utf8",
    legalComments: "none",
  });
  return result.outputFiles[0].contents;
}

/** Git may check text files out with CRLF, which would change the archive. */
const text = async (file) =>
  Buffer.from((await readFile(at(file), "utf8")).replaceAll("\r\n", "\n"));

const files = new Map([
  ["manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
  ["LICENSE", await text("LICENSE")],
  ["background.js", Buffer.from(await bundle("src/extension/background.ts"))],
  ["actor.js", Buffer.from(await bundle("src/page/actor.ts"))],
  ["recorder.js", Buffer.from(await bundle("src/page/recorder.ts"))],
]);
for (const page of ["popup", "editor"]) {
  files.set(`${page}.html`, await text(`src/ui/${page}.html`));
  files.set(`${page}.js`, Buffer.from(await bundle(`src/ui/${page}.ts`)));
}
files.set("style.css", await text("src/ui/style.css"));
for (const file of Object.values(icons))
  files.set(file, await readFile(at("src", file)));

await rm(at("dist"), { recursive: true, force: true });
for (const [name, data] of files) {
  const target = at("dist/extension", name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data);
}
const archive = zip(files);
const name = `tabrote-${version}-chrome.zip`;
const sum = `${createHash("sha256").update(archive).digest("hex")}  ${name}\n`;
await writeFile(at("dist", name), archive);
await writeFile(at("dist/SHA256SUMS"), sum);
process.stdout.write(sum);
