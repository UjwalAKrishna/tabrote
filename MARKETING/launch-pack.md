# Launch pack

Text to adapt before posting. Replace the parts in square brackets. Check every claim against the README on the day.

## One line

Record a browser task, run it over a CSV, and see why a step failed.

## Short description

tabrote is an extension for Chrome and Edge that records clicks and typing into steps you can edit. It replays them, runs them once per CSV row and collects values into a CSV. When a step fails it lists what every selector matched and what was in the way. No account and no server. MIT licensed.

## Show HN

Title:

> Show HN: Tabrote – a browser task recorder that explains why a step failed

First comment:

> Recorders usually tell you "element not found" and leave the rest to you. tabrote stores several selectors per step and only accepts one that matches exactly one element. If none does, or the element is hidden, disabled or covered, it says so, names the covering element, and lets you pick the right one in the page and retry.
>
> Workflows are JSON files. You can also export a Playwright script that keeps the fallback selectors.
>
> What it does not do: it sends synthetic events, so some sites ignore it. No conditions or custom JavaScript, no CAPTCHA handling, and it does not hide from bot detection. It needs access to all sites because a task can start anywhere; its code runs only in tabs you record or replay.
>
> It imports Automa files, one straight path of blocks with simple loops. I wrote that from published workflow files, and most of those did not convert completely, mainly because of custom JavaScript. The import lists everything it left out.
>
> [Your own reason for building it.]

## Reddit

### r/chrome_extensions

Title: I made a local task recorder that tells you why a step failed

> Record a task once, put {{name}} in a field, and run it for each row of a CSV. Results come back as CSV, with the reason next to each failed row. No account, nothing leaves the browser except what your own steps send to the site.
>
> Limits: no conditions or custom JavaScript, and sites that ignore scripted clicks will not work.
>
> [link]

### r/QualityAssurance

Title: Recorder that exports Playwright scripts with fallback selectors

> The recorder keeps an id, a label or text, and a path for each element where they exist. The exported script tries them in the same order and fails if none is unique. Iframes and open shadow roots are included. It exports steps, not assertions, so it is a start for a test and not a finished one.
>
> [link]

## X or Mastodon

1. "Element not found" is not an explanation. tabrote says what each selector matched and which element was in the way. [demo video]
2. Record a form once, then run it for every row of a CSV. No account, no server. [link]
3. Start with a recording and leave with a Playwright script. The fallback selectors come along. [link]

## Gallery captions

1. A failed step names the element that covers the button
2. A renamed button: the second selector took over, and one press puts it first
3. One run per CSV row, results ready to download
4. An Automa import lists what was not converted before anything is saved

## Questions to expect

- **Why not Playwright's own recorder?** Use it if you write tests. tabrote runs in your normal browser with your logins, takes a CSV, and does not need a terminal.
- **Why all sites?** A task can start anywhere. Access can be narrowed in the browser's settings.
- **Will it get past bot checks?** No, and it does not try.
- **Is it affiliated with Automa?** No.
