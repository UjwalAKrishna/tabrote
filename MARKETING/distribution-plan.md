# Distribution plan

Audience: people with a repeated browser chore (forms, orders, copying numbers) who do not want a cloud service for it, and testers who want a recording they can turn into a Playwright script.

Position: a small local recorder that explains failures. The explanation is the reason to choose it, so lead with a failed step and what it says. Do not lead with the comparison to other tools.

## Order of work

1. **Make the repository public.** Check the README images and the CI badge while logged out. Turn on private vulnerability reporting, which SECURITY.md refers to.
2. **Run CI once on `develop`.** The archives from Linux, macOS and Windows are compared there.
3. **Release v1.0.0.** Merge `develop` into `main`, set the date in CHANGELOG.md, tag `v1.0.0`. The workflow attaches the zip and `SHA256SUMS`. Download the zip and load it in Chrome and Edge.
4. **Deploy the site** to the Cloudflare Pages project `tabrote`, or change the address in `website/` if the name is taken.
5. **Submit to the stores** (below). Access to all sites usually means a manual review.
6. **Announce** once a store listing is live. Most of this audience will not load an unpacked extension.

## Stores

| Store | Upload | Notes |
| :-- | :-- | :-- |
| Chrome Web Store | `tabrote-1.0.0-chrome.zip` | Paid one-time developer registration. Needs an answer for each permission. |
| Edge Add-ons | the same zip | Partner Center account |

Answers for the permission questions:

- **Single purpose:** record and replay browser tasks that the user defines, on this device.
- **Host access to all sites:** the user can record a task on any site. Code runs only in tabs that are being recorded or replayed.
- **scripting:** adds the recorder and the step code to those tabs.
- **webNavigation:** knows when a page of the task has loaded, and finds its iframes and new tabs.
- **storage:** keeps workflows and results on the device.
- **alarms:** starts scheduled workflows.
- **Remote code:** none. Workflows are data; there is no JavaScript step.
- **Data use:** page text the user chooses to extract, and typed values in recorded steps, stay on the device.

Do not use other products' names in the title or the keywords.

## Channels

| Channel | When | What |
| :-- | :-- | :-- |
| Show HN | after the release | The debugger and its limits. Expect questions about synthetic events and Playwright's own recorder. |
| r/chrome_extensions, r/automation | after a store listing | Read the rules on self-promotion first. One chore, start to end, as a short video. |
| r/QualityAssurance | after a store listing | From recording to Playwright script, with fallback selectors |
| dev.to or a blog | the week after | How an extension can tell that an element is covered, disabled or in the wrong frame |
| Threads by people leaving Automa | when they come up | Answer the question, say that you are the author, and say that conditions, custom JavaScript and loops over spreadsheets do not convert |

## Watch

- Issues with exported Automa files: real files are the best way to improve the importer.
- Sites that ignore scripted events. Collect which ones before thinking about the `debugger` permission.
- Requests for custom JavaScript. This is the most common reason an Automa workflow does not convert.

There are no usage numbers, because the extension does not report any. Use store statistics, stars and issues.
