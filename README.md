# barnacle

barnacle is a script you add to a web page to collect feedback on it. Reviewers draw boxes, arrows and pins on the page and comment on each one. When they send, the report includes those comments along with the elements they point at, a screenshot, and the console, error and network activity from the session.

![barnacle in action](docs/images/demo.gif)

```html
<script src="/barnacle.js"></script>
```

Open it with <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>F</kbd> or the **Feedback** button. It's a single file with no dependencies and no build step.

- [Why](#why)
- [Marking up a page](#marking-up-a-page)
- [What gets captured](#what-gets-captured)
- [Install and configure](#install-and-configure)
- [Destinations](#destinations)
- [JavaScript API](#javascript-api)
- [Report format](#report-format)
- [Privacy and redaction](#privacy-and-redaction)
- [turmeric](#turmeric)
- [Receiving reports on pop](#receiving-reports-on-pop)
- [Browser support and limits](#browser-support-and-limits)
- [Development](#development)

## Why

A screenshot with "this looks wrong" usually takes a few rounds of questions before anyone can fix it: which element, which browser, was there an error in the console. barnacle records that context when the feedback is written. Each mark comes with a CSS selector, the component that rendered the element (React, Vue, Svelte, Angular), its computed styles, and the page's recent errors and requests. The report is JSON plus a Markdown summary, so it works for a person triaging and as input to a coding agent.

## Marking up a page

![Marks on a page with an open comment](docs/images/hero.png)

| Tool | Key | Records |
|---|---|---|
| Box | <kbd>B</kbd> | The region, the elements fully inside it and the element that contains it |
| Arrow | <kbd>A</kbd> | The element at the head and the element at the tail |
| Draw | <kbd>P</kbd> | A freehand stroke and the elements inside its bounds |
| Pin | <kbd>N</kbd> | A point and the element under it |
| Pick element | <kbd>E</kbd> | One element. Hover to highlight, <kbd>↑</kbd>/<kbd>↓</kbd> to move to the parent or back, click to select |
| Comment on text | <kbd>T</kbd> | A passage of text: select it and the mark is made. The quote and the element that contains it |
| Browse | <kbd>V</kbd> | Nothing. Use the page normally (open a menu, change state) with the toolbar still open. Selecting text shows a **Comment** button beside it |

Each mark has a number, a color, a comment and a type: bug, change or question.

![A comment on highlighted text](docs/images/text.png)

Text marks work like comments in a document editor. The passage is highlighted and the report quotes it (`quote`: the exact text plus up to 32 characters either side). The highlight follows the text when the page reflows or re-renders it, is found again from the quote after a reload, and hides while the text is gone. Text inside a redacted element is quoted as `[redacted]`.

Marks stay on what they were placed on: a mark on a sticky header, a scrolled container or a drawer moves with it and hides while it's closed. <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Enter</kbd> saves a comment, <kbd>Esc</kbd> cancels, <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Z</kbd> removes the last mark on the page.

![Element picker with selector label](docs/images/picker.png)

The picker shows the selector, size and component of the element under the pointer.

<img align="right" width="260" src="docs/images/docked.png" alt="Toolbar docked to the right edge">

The toolbar can be dragged anywhere by its grip. Dropped on the left or right edge, it turns vertical and stays there across reloads. Double-click the grip to put it back at the bottom.

The panel opens on the side away from the toolbar.

<br clear="right">

Marks are stored per tab (sessionStorage), so they survive reloads and navigation within the site. One report can cover several pages. The panel lists the marks, takes general notes, and shows what will be sent and where.

![Review panel](docs/images/panel.png)

## What gets captured

**Per mark**

- CSS selector (preferring `id` and `data-testid`), XPath, accessible name, text, attributes and `outerHTML` with redacted content removed
- A set of computed styles: display, position, box model, typography, colors, flex
- The CSS rules that currently match the element: selector, stylesheet and declarations (same-origin stylesheets only, up to 30)
- For form controls: value, disabled, required, validity and the validation message
- Component context where the framework exposes it: React component chain, props and source file (development builds), Vue 2/3 component and file, Svelte `file:line`, Angular component
- Geometry in page coordinates, plus scroll position and viewport size at the time

**Per page**

| | |
|---|---|
| Console | `log`, `info`, `warn`, `error` and `debug` calls since the script loaded. Errors include stacks, DOM nodes are written as selectors. Identical consecutive entries are stored once with a `count` |
| Errors | Uncaught exceptions, unhandled promise rejections, failed image, script and stylesheet loads, Content Security Policy violations |
| Network | `fetch`, XHR, WebSocket connections and `sendBeacon` calls: method, URL, status, duration, and up to 2 KB of the body of failed responses. The trace id when a request carries a `traceparent` header |
| Breadcrumbs | Clicks, form changes and client-side navigation |
| Performance | Navigation timing, LCP, CLS, long tasks, slowest interaction (INP), JS heap, slowest resources |
| Environment | User agent, platform, viewport and pixel ratio, color scheme, reduced motion, timezone, connection |
| Page state | When the report is built: the focused element, selected text, open dialogs and popovers, which width media queries match, zoom, and scroll positions of scrolled containers |
| Storage | `localStorage` and `sessionStorage` key names with value lengths, cookie names. Values only if you enable them |
| Replay | The [turmeric](#turmeric) session id and a link to the replay, if turmeric is on the page |
| Your context | Whatever the `context` option returns |

**Files**

| File | |
|---|---|
| `report.json` | All of the above. See [Report format](#report-format) |
| `screenshot.png` | The full page with the marks drawn on it |
| `mark-N.png` | A crop around each mark |
| `dom.html` | A snapshot of the DOM with current form values, CSS-in-JS rules, adopted stylesheets, open shadow roots (as declarative shadow DOM) and a `<base>` tag so it renders with the site's styles |

Each report also has a Markdown summary, for pasting into an issue tracker or a prompt:

```markdown
## 1. Bug (box)
Avg. order shows $NaN after "Refresh data"
- Target: `#aov` "$NaN"

---
1 error · 1 console error · 1 failed request
- error: Uncaught TypeError: Cannot read properties of undefined (reading 'rows')
- GET /api/metrics?range=30d&token=[redacted] → 404
```

<details>
<summary>Screenshot and crops from the session above</summary>

![Full-page screenshot with marks](docs/images/output-screenshot.png)

| | | | | |
|---|---|---|---|---|
| ![mark 1](docs/images/output-mark-1.png) | ![mark 2](docs/images/output-mark-2.png) | ![mark 3](docs/images/output-mark-3.png) | ![mark 4](docs/images/output-mark-4.png) | ![mark 5](docs/images/output-mark-5.png) |

</details>

## Install and configure

barnacle is self-hosted. Copy [`src/barnacle.js`](src/barnacle.js) and [`vendor/html2canvas.min.js`](vendor/html2canvas.min.js) to your site, keeping `vendor/` next to `barnacle.js`:

```text
barnacle.js                  the widget (or the minified build, see `pop.toml`)
vendor/html2canvas.min.js    screenshot renderer, loaded on first send
```

Put the script in `<head>` before your own scripts, without `defer` or `async`. It only sees console output and requests that happen after it loads.

```html
<script src="/barnacle.js"></script>
```

To load it from another origin, serve both files with `Access-Control-Allow-Origin` (see [`site/_headers`](site/_headers)) and use the full URL.

Options can be set with a global defined before the script, with `data-*` attributes on the script tag, or later with `Barnacle.init()`:

```html
<script>
  window.BarnacleConfig = {
    destinations: [{ type: 'webhook', url: 'https://hooks.example.com/feedback' }],
    meta: () => ({ release: window.APP_VERSION }),
    user: () => ({ id: window.currentUser?.id }),
  };
</script>
<script src="/barnacle.js"></script>
```

| Option | Default | |
|---|---|---|
| `destinations` | The `feedback` pop form next to `barnacle.js` | Where reports go. See [Destinations](#destinations) |
| `hotkey` | `'alt+shift+f'` | Toggle shortcut: any of `alt`, `shift`, `ctrl`, `meta`/`cmd` plus a letter, digit or F-key |
| `launcher` | `true` | Show the **Feedback** tab on the edge of the window. Drag it along an edge or to the other side (remembered per site); it steps aside when the page has a link, button or field under it. If `false`, open with the hotkey or `Barnacle.open()` |
| `screenshot` | `'dom'` | `'dom'`: render the full page with html2canvas, no prompt. `'tab'`: screen capture of the visible area, pixel-accurate, asks for permission. `'off'` |
| `domSnapshot` | `true` | Include `dom.html` |
| `captureConsole` | `true` | Record console calls |
| `captureNetwork` | `true` | Record fetch and XHR |
| `captureFailedBodies` | `true` | Keep up to 2 KB of failed response bodies |
| `storage` | `'keys'` | `'keys'`, `'values'` (except keys matching `redactParams`) or `'off'` |
| `redact` | Password, card-number and `[data-barnacle-redact]` fields | CSS selector for elements whose content is never captured |
| `redactParams` | `/token\|key\|secret\|pass\|auth\|session\|sig\|jwt\|code/i` | Query parameter names to mask in URLs, and the input and textarea names and ids whose values are never captured. RegExp or string |
| `maxEntries` | `200` | How many console, error, network and breadcrumb entries to keep (each) |
| `meta` | `null` | Object, or function returning one, stored as `report.meta` |
| `user` | `null` | Object, or function returning one, stored as `report.user` |
| `context` | `null` | Object, or function returning one, stored as `report.context`. JSON only, capped at about 50 KB: past that, long strings and lists are cut, and as a last resort a preview replaces it |
| `turmericUrl` | `null` | Base URL of your [turmeric](#turmeric) app, to put a replay link in reports |
| `onSend` | `null` | `(report, results) => void`, called after each send attempt |
| `html2canvasUrl` | `vendor/html2canvas.min.js` next to `barnacle.js` | Where to load the screenshot renderer from |

Script tag attributes: `data-pop="<url>"`, `data-webhook="<url>"`, `data-download`, `data-clipboard`, `data-hotkey`, `data-screenshot`, `data-launcher="false"`, `data-turmeric-url="<url>"`.

## Destinations

A report is sent to every configured destination.

```js
destinations: [
  { type: 'pop', url: '/feedback' },
  { type: 'webhook', url: 'https://example.com/hook', headers: { authorization: 'Bearer …' } },
  async (report, files) => { await tracker.createIssue(report, files); },
  { type: 'download' },
  { type: 'clipboard' },
]
```

| Type | Sends | Notes |
|---|---|---|
| `pop` | `multipart/form-data` to a [pop form](#receiving-reports-on-pop). Fields `summary`, `url`, `title`, `count`; files `report`, `screenshot`, `dom`, `marks` | Cross-origin posts use `no-cors`, so success can't be confirmed |
| `webhook` | `POST` JSON: the report plus `markdown` and `attachments` (images as data URLs, DOM as a string). Options: `method`, `headers`, `attachments: false` | The endpoint must allow CORS from your origin |
| `function` | `fn(report, { screenshot, marks, dom, markdown })` with images as `Blob`s. A bare function in the array is the same | Throw to mark it failed |
| `download` | Saves `feedback-<time>.json` with attachments embedded | |
| `clipboard` | The Markdown summary followed by the report without `console` and `network` | |

If a destination fails, the marks are kept and the panel shows the error. Sending again skips destinations that already succeeded, unless the marks or notes changed in between.

## JavaScript API

```js
Barnacle.open()
Barnacle.close()
Barnacle.toggle()
Barnacle.init(options)   // merge options; returns Barnacle
Barnacle.report()        // the report as it would be sent now, without screenshot or DOM
await Barnacle.send()    // → { ok, results: [{ d, ok, msg }], report }, or { ok: false, results: [], error }
Barnacle.clear()         // remove all marks and notes
Barnacle.version         // "0.3.0"
```

`send()` resolves rather than rejects. `results` has one entry per destination: `d` is the destination object and `msg` is the status or error text.

## Report format

`report.json` is documented field by field in [docs/report-format.md](docs/report-format.md), with a JSON Schema in [docs/report.schema.json](docs/report.schema.json). [docs/sample-report.json](docs/sample-report.json) is a full report from the demo page.

```jsonc
{
  "schema": 1, "generator": "barnacle", "version": "0.3.0",
  "id": "…", "createdAt": "2026-12-05T05:39:41.000Z",
  "notes": "Overview page pass before the Q1 launch…",
  "page": { "url": "https://…/demo.html", "title": "…", "state": { "focused": "…", "zoom": { "dpr": 2, "scale": 1 } } },
  "annotations": [{
    "n": 1, "tool": "box", "kind": "bug", "comment": "Avg. order shows $NaN after \"Refresh data\"",
    "geometry": { "x": 829, "y": 94, "width": 295, "height": 131 },
    "bbox":     { "x": 829, "y": 94, "width": 295, "height": 131 },
    "targets": {
      "primary":   { "selector": "#aov", "text": "$NaN", "rect": { … }, "styles": { … }, "html": "…", "framework": { … } },
      "container": { "selector": "div[data-testid=\"kpi-aov\"]", … },
      "elements":  [ … ]
    },
    "mark": "mark-1.png"
  }],
  "errors": [ … ], "console": [ … ], "network": [ … ], "breadcrumbs": [ … ],
  "environment": { … }, "performance": { … }, "storage": { … },
  "screenshot": { "mode": "dom", "width": 2880, "height": 1838, "scale": 2, "origin": { "x": 0, "y": 0 } },
  "dom": { "bytes": 8296 },
  "meta": null, "user": null
  // also, when present: "turmeric": { … }, "context": { … }
}
```

`schema` changes only for breaking changes; new optional fields can appear without it.

## Privacy and redaction

barnacle makes no network requests until someone sends a report, and then only to the configured destinations. The screenshot renderer is downloaded on the first send, from the same place as `barnacle.js`.

- **Fields**: password inputs, card-number fields and anything matching `redact` (for example, elements with `data-barnacle-redact`) are removed from captured text, attributes, HTML and the DOM snapshot, and blacked out in `'dom'` screenshots. This includes the selected text in page state.
- **Hidden and secret-named inputs**: the value of every `input[type=hidden]` and of any input or textarea whose `name` or `id` matches `redactParams` (`csrf_token`, `api_key`, …) is blanked in `dom.html` (also inside shadow roots) and in element descriptions. The element itself stays.
- **URLs**: query parameters whose names match `redactParams` are replaced with `[redacted]` everywhere in the report.
- **Storage**: key names and value lengths only, by default. Cookie values are never captured.
- **Not redacted**: console messages and failed response bodies are captured as they are. If your app logs secrets, set `captureConsole: false` or `captureFailedBodies: false`. `'tab'` screenshots capture the screen as displayed.

## turmeric

turmeric is a self-hosted analytics and session replay service. barnacle works with it if its SDK is on the page, and doesn't need it: nothing is loaded or required, and without `window.turmeric` none of this happens.

```js
Barnacle.init({ turmericUrl: 'https://turmeric.example.com' });
```

- The report gets `turmeric: { sessionId, distinctId, url }`. `url` is `<turmericUrl>/app/sessions/<sessionId>` and needs the `turmericUrl` option.
- The Markdown summary gets a `Replay:` line with the link.
- After a send that succeeded for every destination, barnacle calls `turmeric.instance.capture('feedback_submitted', { reportId, marks, kinds, url })`. An error from turmeric never affects the send.
- Network entries get a `traceId` when the request has a `traceparent` header. turmeric sets it by wrapping `fetch` and XHR, so load turmeric after barnacle; the wrapper then calls barnacle's. A request that bypasses barnacle's wrapper isn't recorded at all.

If turmeric is still starting, `send()` waits up to 300 ms for `turmeric.ready`.

## Receiving reports on pop

This repo is also a site for pop, a private self-hosted static hosting platform. Deployed, it serves `barnacle.js`, the demo page, and a pop form named `feedback` that stores reports:

```sh
pop forms ls barnacle feedback                     # list reports
pop forms download barnacle <submission-id>        # report.json, screenshot, marks, dom
pop hooks add barnacle https://ntfy.example/feedback form.submitted
```

The form is declared in [`site/index.html`](site/index.html). To receive reports on another pop site, copy the `<form data-pop-form="feedback" …>` block into it and point `destinations` at its URL.

## Browser support and limits

- Supports Chrome and other Chromium browsers (Edge, Arc, Brave). Other browsers aren't supported.
- Under a Content Security Policy, allow the script's origin in `script-src` and the destinations in `connect-src`. Styles are applied with constructable stylesheets, so `'unsafe-inline'` isn't needed. The toolbar works with Trusted Types enforced (allow the `barnacle` policy), but html2canvas doesn't: on those pages use `screenshot: 'tab'`. A failed screenshot doesn't stop the report from being sent.
- The UI lives in a shadow root: page CSS doesn't affect it and its CSS doesn't leak into the page.
- `'dom'` screenshots are rendered by [html2canvas-pro](https://github.com/yorickshan/html2canvas-pro), not taken from the screen. Cross-origin images without CORS, WebGL canvases and some CSS can come out differently. Use `'tab'` when exact pixels matter.
- Full-page screenshots are capped at 15,000 px tall and 30 megapixels.
- Element picking and selectors work inside open shadow roots. Selectors there have the form `host >>> inner`, resolved one root at a time.
- React source locations need a development build with the JSX source transform.

## Development

```text
src/barnacle.js              the widget, one dependency-free file
vendor/html2canvas.min.js    screenshot renderer (html2canvas-pro, MIT), loaded on first send
site/                        the barnacle website: landing page with the `feedback` pop form, demo app
docs/                        report reference (report-format.md), JSON Schema, sample report
docs/images/                 README screenshots and demo, regenerated by scripts/capture.mjs
tests/                       Playwright tests (node:test) and the static server they use
.gitlab-ci.yml               runs the tests in the Playwright image
pop.toml                     builds dist/ (site/ + vendor/ + minified src/barnacle.js) and deploys it
```

```sh
pop dev                                           # http://127.0.0.1:8888, submissions go to .pop/
pop deploy --prod
npm install                                       # dev dependencies only: playwright-core, ajv
CHROME=/path/to/chrome npm test                   # the test suite; without CHROME, playwright-core's own browser
npm run serve                                     # tests/server.mjs: site/ + src/ + vendor/ on :8888, if you don't use pop
CHROME=/path/to/chrome node scripts/capture.mjs   # needs a server on :8888 (pop dev or npm run serve)
ffmpeg -i docs/images/demo.webm -vf "fps=14,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" docs/images/demo.gif
```

The tests drive Chromium against the site served from `site/`, `src/` and `vendor/`, and validate every report they produce against [`docs/report.schema.json`](docs/report.schema.json). CI runs them in the matching `mcr.microsoft.com/playwright` image; keep its tag in step with the `playwright-core` version in `package.json`.

To release, bump `version` in `package.json` and `VERSION` in `src/barnacle.js`, then push a `vX.Y.Z` tag. CI runs the tests and publishes the minified `barnacle.js`, `html2canvas.min.js` and a `SHA256SUMS` to this project's generic package registry as `barnacle/X.Y.Z`. pop pins a version from there.

Development happens on a private GitLab instance; [github.com/shedrachokonofua/barnacle](https://github.com/shedrachokonofua/barnacle) is a read-only mirror.
