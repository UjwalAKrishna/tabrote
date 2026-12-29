# tabrote specification

## Problem

People automate small browser chores with a recorder extension: fill the same form, collect the same numbers. The
widely used one, Automa, had its last release in August 2025 and ties some features to a hosted account. When a
recorded step stops working, the tools usually say only that an element was not found.

tabrote records a task, replays it, and explains why a step failed. Everything is stored in the browser and nothing is
sent anywhere by the extension itself.

## Scope of version 1

Manifest V3 extension for Chrome and Edge.

- **Record** clicks, double clicks, typing, selects, checkboxes, Enter and Escape in fields, address-bar navigation,
  tab changes, closed tabs and scrolling that the next step needs, in the page, its iframes and open shadow roots. Passwords are never recorded; they become an input that is asked for.
- **Steps** are editable: open, click, double click, type, select, check, press key, extract, wait, wait for element,
  scroll, switch tab, close tab, loop. Each element step holds several selectors in order, and the first one that matches exactly one element is used.
- **Tabs.** Open can use a new tab. Switch tab and close tab find a tab of the run by number, or by its whole address or title
  with `*` for any text. After the current tab is closed the run goes on in the one used before.
- **Scroll** to the end of the page, to an element, to a position or by a distance in pixels, in the page or in an element.
- **Loops** over the elements that match a selector, a fixed number of times, or over the rows of a CSV file attached to the
  loop. They can be nested. Steps can look inside the element of the current pass. All loops of a run together make at most
  10,000 passes, and a run can be stopped from the editor and the popup.
- **Extract** the text, value or an attribute of one element or of every match into a named column.
- **Debugger.** Run step by step, set breakpoints, skip, edit and retry. A failed step says what each selector matched, and whether
  the element was hidden, disabled, covered or in a missing frame. A step that needed a fallback selector is marked.
- **CSV.** One run per row, `{{column}}` in any field, results as CSV.
- **Schedules** with `chrome.alarms`: every N minutes, or at a time on chosen weekdays, while the browser is open.
- **JSON** import and export of workflows. Import shows the sites a file opens before anything is saved.
- **Automa import** of exported workflow JSON: a single path of supported blocks, with loops over elements, numbers and
  data in the block, repeated tasks, tabs of the run and scrolling. Every block that is not converted is listed.
- **Playwright export** as a standalone script, loops included.

## Permissions

| Permission | Why |
| :-- | :-- |
| `http://*/*`, `https://*/*` host access | a workflow may target any site |
| `scripting` | run the recorder and the step code in the tab being recorded or replayed, and only there |
| `webNavigation` | follow page loads, frames and tabs opened by the task |
| `storage` | keep workflows and results on this device |
| `alarms` | schedules |

Extension pages and the worker run under `default-src 'none'` and `connect-src 'none'`.

## Structure

TypeScript bundled by esbuild without minification; no framework and no runtime dependency.
A loop is stored as a `loop` and an `end` step in the flat list of steps, always in pairs.
`src/core` is pure and runs in Node tests, `src/page` runs in web pages, `src/extension` is the worker and `src/ui` the pages.

Development dependencies: `typescript`; `esbuild` (bundles page scripts, which cannot be modules); `@biomejs/biome`
(lint, format); `@types/chrome`, `@types/node`; `playwright` (tests drive the built extension and the exported scripts).

## Test plan

- Unit: validation, templates, CSV, schedules, Automa importer, Playwright writer, result tables, zip writer.
- End to end in Chromium with the built extension and local pages: recording and replay including iframes, shadow DOM and
  new tabs; tabs found, closed and closing themselves; scrolling, also on a page that grows; loops, their limit and stopping them; fallback selectors; every failure explanation; debugger; CSV runs;
  schedules; import and export; popup.
- The exported Playwright script is executed against the same pages.
- Builds on Linux, macOS and Windows must give identical archives.

Local servers use ports 18800-18899.

## Left out

AI agents, marketplace, cloud, accounts, CAPTCHA handling, anything that hides automation from a site, custom JavaScript
steps, conditions and loops that depend on one, file uploads, Firefox, store submission.
