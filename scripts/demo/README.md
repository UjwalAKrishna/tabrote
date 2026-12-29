# Demo media

Regenerates `assets/demo.mp4`, `assets/demo.gif`, `assets/og-preview.png` and the copies in `website/`.

Needs `ffmpeg` on PATH and the Chromium that the end-to-end tests use. From the repository root:

```sh
npm ci && npx playwright install chromium
npm run demo
```

`record.ts` loads the built extension and records, replays and repairs a task on a small local page, served on port
18870. The page changes its button and shows a cookie notice on purpose, and answers slower during the CSV run so that
the rows can be seen. The pointer dot, the captions and the window frames are added for the recording. Everything else
is the extension as shipped.
