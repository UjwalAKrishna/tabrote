# Changelog

All notable changes to this project are documented here. The format follows Keep a Changelog and the project uses Semantic Versioning.

## [1.0.0] - 2026-12-29

First version.

### Added

- Recorder for clicks, typing, selects, checkboxes, keys, navigation, scrolling, opened and closed tabs, inside iframes and open shadow roots
- Editable steps with several selectors each, and a mark on steps that needed a fallback
- Debugger with breakpoints, single steps, retry, skip and an element picker, and an explanation for each failed step
- Extraction of single values and lists, with results as CSV
- One run per row of a CSV file
- Loops over matching elements, a fixed number of times, or over the rows of an attached CSV file, with a limit on the number of passes
- Steps that open a page in a new tab, and that switch to or close a tab by number, address or title
- Scrolling to a position or by a distance, in the page or in an element
- Schedules while the browser is open
- Workflows as JSON files
- Import of Automa workflows, with a list of the blocks that are not converted
- Export as a Playwright script
