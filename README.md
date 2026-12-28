<img src="assets/logo.svg" alt="" width="240">

# tabrote

Records a task in your browser, replays it, runs it once per CSV row, and says why a step failed. A Chrome and Edge extension with no server and no account.

[![CI](https://img.shields.io/github/actions/workflow/status/UjwalAKrishna/tabrote/ci.yml?branch=main&label=CI)](https://github.com/UjwalAKrishna/tabrote/actions/workflows/ci.yml)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-green)](LICENSE)

**Install:** download the zip from [Releases](https://github.com/UjwalAKrishna/tabrote/releases), unzip it, and load the folder with *Load unpacked* on `chrome://extensions` (Developer mode on). Or build it:

```sh
git clone https://github.com/UjwalAKrishna/tabrote && cd tabrote && npm ci && npm run build
```

and load `dist/extension`. There is no store listing yet. Needs Chrome or Edge 125 or later; building needs Node.js 22.18 or later.

[![Recording a form, repairing a step, and running it over a CSV](assets/demo.gif)](assets/demo.mp4)

## Quick start

1. Open the page where your task starts, click the tabrote icon and choose **Record this tab**.
2. Do the task once. To keep a value, press **Read text** in the bar at the bottom of the page and click the value.
3. Press **Stop**. The editor opens with the steps.
4. Press **Run**. The task runs in a window of its own, and the values appear under **Results**.

## When a step fails

Press **Debug** to pause before the first step, or click the dot next to a step to pause there. A failed step shows the reason and what each selector found:

```text
Another element covers it: div#cookies.
#book                       no match
text button "Book pickup"   1 match, chosen
```

Change the step, or press **Choose element** and click the right one in the page. Then **Retry**, **Skip** or **Stop**.

Every element step has several selectors, tried in order. A selector counts only if it matches exactly one element, unless you tick *Use the first match when there are several*. If a later selector had to help out, the step is marked and **Use it first** moves that selector up.

| Kind | Finds | Example |
| :-- | :-- | :-- |
| CSS | a CSS selector; ` >>> ` enters an open shadow root | `my-form >>> #save` |
| Label | a field by its label | `Email` |
| Text | an element by its whole text | `Send order` |
| XPath | an XPath expression | `//table//tr[2]/td[1]` |

## Steps

Open, click, double click, type, select, check, press key, extract, wait, wait for element, scroll, switch tab, close tab, loop. Each step waits up to 10 seconds for its element, which you can change per workflow or per step. Opening a page may take at least 30 seconds. With *Go on if this step fails* a step does not stop the run.

**Extract** reads the text, the value or an attribute of one element, or of all that match. Several lists in one run are joined by position: first with first, second with second.

**Scroll** goes to the end of the page, to an element, to a position, or by a distance, the last two also inside an element. If the page is shorter than the position, it is scrolled to its end, and again for as long as it keeps growing within a second. The recorder keeps where you scrolled to only if the next step needs it: steps bring their element into view themselves.

## Tabs

**Open** loads its page in the current tab, or *in a new tab*. **Switch tab** and **Close tab** find a tab by its number, its address or its title.

- Only tabs that the run has opened count, never your others.
- Numbers go by the open tabs, oldest first. When one closes, those after it move up.
- An address or a title has to match as a whole, and `*` stands for any text: `https://shop.example/orders/*`. The part after `#` counts only if you write one. **Switch tab** takes the oldest tab that matches, **Close tab** closes all of them.
- After its own tab is closed, the run goes on in the one it was in before. If none is left, it goes on in an empty tab, which needs an **Open** step.
- When a page closes its own tab, put a **Close tab** step after the step that causes it. The recorder does this.

A tab that you open by hand while recording is not recorded.

## Loops

A **Loop** step repeats the steps down to its *End of loop*. **Up** and **Down** move a step into or out of it, and loops can be put inside each other.

| Repeat for | In each pass |
| :-- | :-- |
| every matching element | steps with *Look in* set to the loop element search only inside that element; the CSS selector `:scope` is the element itself |
| a number of times | give the pass number a name such as `n` and write `{{n}}`, counted from 1 or another number |
| every row of a CSV file | `{{column}}` is the cell of that row |

While a run is paused at a step inside a loop, **Choose element** writes a selector relative to the current element if you click inside it. At the loop step itself it selects the whole list that the clicked entry belongs to.

The elements are looked up once, when the loop starts. A pass may remove its element or leave the page and come back. If the page has been loaded again and the list has a different length, the step fails instead of taking a wrong element. An element that appears later is not visited.

Each pass adds its own result rows, and values read outside the loop are repeated on them. Values read in one pass are not carried into the next.

A loop over CSV rows stays within one run, for example to add twenty lines to one order. **Run over CSV** starts the whole workflow again for each row. The rows of a loop are saved in the workflow, unencrypted, and are part of its exports.

All loops together may make at most 10,000 passes in one run (one row, in a CSV run). A loop that would exceed this fails before it starts. **Stop** is shown in the editor and in the popup for as long as a run lasts.

## Inputs and CSV

Write `{{name}}` in a step to use an input. **Run** asks for missing values. **Run over CSV** takes them from a file whose first line has the column names, and runs the workflow once per row. A failed row is reported in the results and the next row starts. A value extracted earlier in the same run can be used the same way.

Inside an address, values are percent-encoded, except at the very start of the address.

Results can be downloaded as CSV with the input columns, the extracted columns, a status and the error. Cells that a spreadsheet would run as a formula get a leading apostrophe; you can turn that off. The last 30 runs are kept.

## Passwords

Password fields, card numbers and one-time codes are not recorded. They become secret inputs. A secret that you save as an input value is stored **unencrypted** in your browser profile. It is left out of exports.

## Schedules

Every few minutes, or at a time on chosen weekdays, but only while the browser is open. If a time passed while it was closed, one run starts when it opens again; if several workflows were due, each runs once. One run happens at a time and scheduled runs wait for their turn. Schedules are not part of an exported file.

## Playwright export

**Export Playwright** writes a script that needs only the `playwright` package and keeps the fallback selectors:

```sh
npm install playwright && npx playwright install chromium
node book-a-pickup.mjs inputs.json
```

`inputs.json` is one object, such as `{"name": "Ada Lovelace"}`, and is only needed for workflows with inputs. The script makes one run and prints the extracted records as JSON. Set `HEADLESS=1` to hide the browser. The script starts without your logins.

## Import from Automa

**Import** reads a tabrote file or a workflow exported from Automa. You see the sites it opens and everything that was not converted before you save it. Nothing runs on import.

| Automa block | Here |
| :-- | :-- |
| New tab | open; in a new tab only if the workflow also has Switch tab or Close tab blocks |
| Switch tab | switch tab by address or title, among the tabs of the run |
| Close tab | close tab, among the tabs of the run |
| Click element, Link | click (left click only) |
| Forms | type, select, check, or extract the value |
| Press key | press key (single keys only) |
| Delay | wait |
| Get text, Attribute value | extract |
| Element exists | wait for element; only the path where it exists is followed |
| Scroll element | scroll to the element, to a position or by a distance |
| Switch frame, blocks group | included in the steps |
| Loop elements | loop over the elements on the page when it starts; loading more is not converted |
| Loop data | loop, if it goes through numbers, elements or data written into the block |
| Repeat task | loop with a fixed number of passes |

Conversion follows one straight path. It stops at the first condition, while loop, or loop over data from elsewhere (a variable, a table, Google Sheets, a file). All other blocks, such as custom JavaScript, HTTP requests, Google Sheets and switching to the next or previous tab, are listed and left out.

There is no public description of the format. The field names were read from workflow files that people have published on GitHub, and no Automa code was used. In a check with 122 such files that contain a block list, 120 were read (the other two use an older layout and are refused with a message), but only 28 converted completely, meaning that no block was left out; some of these come with notes about differences. It was 16 before loops were added, and 21 before closing tabs and scrolling by pixels were. The most common obstacle is custom JavaScript, followed by loops over data that a script or a spreadsheet supplies. The converted workflows were not run against the sites they were made for. The files are not included here, and the ones in the tests are written by hand.

tabrote is not affiliated with Automa.

## Limits

- Clicks and keys are sent by a script, not by the browser itself. Some sites ignore such events, and some browser reactions to a real click do not happen. tabrote does not hide that a page is automated and does not deal with CAPTCHAs.
- Not supported: conditions, loops that run until something happens, custom JavaScript, file uploads, drag and drop, hover, dialogs opened by `alert` or `confirm`, closed shadow roots, and iframes inside shadow roots.
- An HTTP error page counts as loaded. Add a *wait for element* step to be sure that you are on the right page.
- Browser pages and the extension stores cannot be recorded.
- Pages change. Fallback selectors help with small changes, not with a redesign.

Automate only sites where you are allowed to.

## Permissions

| Permission | Why |
| :-- | :-- |
| access to all `http` and `https` sites | a workflow can start on any site; you can narrow this in the browser |
| `scripting` | runs the recorder and the steps in the tab being recorded or replayed, and only there |
| `webNavigation` | follows page loads, iframes and tabs that the task opens |
| `storage` | keeps workflows and results on this device |
| `alarms` | schedules |

The extension's own pages and its worker run under `connect-src 'none'`. The pages you automate load as usual, and a workflow sends to them whatever its steps contain. Read a workflow from someone else before you run it: it acts with your logins.

## Development

`npm run lint`, `npm run typecheck`, `npm test`, and `npm run test:e2e` for the browser tests. `npm run build` writes the extension, the zip and its SHA-256 to `dist/`. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SPEC.md](SPEC.md).

## Licence

[MIT](LICENSE)
