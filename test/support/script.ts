import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Workflow } from "../../src/core/model.ts";
import { toPlaywright } from "../../src/core/playwright.ts";

/** Inside the repository, so that the scripts can import playwright. */
const folder = fileURLToPath(
  new URL("../../test-results/scripts/", import.meta.url),
);

/** Exports a workflow as a Playwright script, runs it and gives what it prints. */
export async function execute(
  flow: Workflow,
  inputs?: object,
): Promise<Record<string, string>[]> {
  await mkdir(folder, { recursive: true });
  const script = `${folder}${flow.id}.mjs`;
  await writeFile(script, toPlaywright(flow));
  const args = [script];
  if (inputs) {
    await writeFile(`${folder}${flow.id}.json`, JSON.stringify(inputs));
    args.push(`${folder}${flow.id}.json`);
  }
  const { stdout } = await promisify(execFile)(process.execPath, args, {
    env: { ...process.env, HEADLESS: "1" },
  });
  return stdout.trim() === "" ? [] : JSON.parse(stdout);
}

export const removeScripts = () => rm(folder, { recursive: true, force: true });
