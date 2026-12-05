<div align="center">

# barnacle

**Feedback that sticks to any site.**

One script tag adds a markup toolbar to any web page. Box it, point at it, circle it, pin a note on it.<br>
When you hit send, barnacle ships your comments together with everything a developer (or an agent) needs to act on them:<br>
the exact elements, their components and source files, a screenshot, and the console, errors and network calls that led up to it.

![barnacle in action](docs/demo.gif)

</div>

```html
<script src="https://barnacle.pop.home.shdr.ch/barnacle.js"></script>
```

Press <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>F</kbd> or click **Feedback**. No build step, no dependencies, no account.

---

- [Why](#why)
- [What you can do](#what-you-can-do)
- [What gets captured](#what-gets-captured)
- [Install and configure](#install-and-configure)
- [Destinations](#destinations)
- [JavaScript API](#javascript-api)
- [Report format](#report-format)
- [Privacy and redaction](#privacy-and-redaction)
- [Receiving reports on pop](#receiving-reports-on-pop)
- [Browser support and limits](#browser-support-and-limits)
- [Development](#development)

## Why

"The button on the dashboard looks off" turns into a thread of screenshots, *which button?*, *which browser?*, *can you open the console?*. barnacle collapses that into one send. Every mark carries a selector you can paste into DevTools, the React or Vue component that rendered it, the computed styles, and the runtime state of the page at the moment you noticed the problem. The same report reads well to a person and parses cleanly for a coding agent.

## What you can do

![Marks on a page with an open comment](docs/hero.png)

| Tool | Key | What it captures |
|---|---|---|
| **Box** | <kbd>B</kbd> | The region, the element under its center, the container that holds it, and every element fully inside |
| **Arrow** | <kbd>A</kbd> | The element the arrowhead points at, and the element at its tail |
| **Draw** | <kbd>P</kbd> | Freehand ink, with the elements inside its bounds |
| **Pin** | <kbd>N</kbd> | A comment pinned to one point and the element beneath it |
| **Pick element** | <kbd>E</kbd> | Hover to highlight, <kbd>↑</kbd>/<kbd>↓</kbd> to walk to the parent or back, click to select |
| **Browse** | <kbd>V</kbd> | Use the page normally (open menus, change state) without leaving barnacle |

Each mark gets a comment and a type (**bug**, **change** or **question**), a color, and a number. <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Enter</kbd> saves a comment, <kbd>Esc</kbd> cancels, <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes the last mark.

<table>
<tr>
<td width="62%"><img src="docs/picker.png" alt="Element picker with selector label"></td>
<td><img src="docs/docked.png" alt="Toolbar docked to the right edge"></td>
</tr>
<tr>
<td>The picker labels what you're hovering with its selector, size and component name.</td>
<td>Drag the toolbar anywhere. Drop it on the left or right edge and it docks vertically.</td>
</tr>
</table>

Marks are kept per tab across reloads and page navigations, so you can review a whole flow and send once. The panel lists every mark with its target, takes overall notes, and shows what was captured before you send.

![Review panel](docs/panel.png)

## What gets captured

**For each mark**

- A unique CSS selector (preferring `id` and `data-testid`), an XPath, the accessible name, text, attributes, and redacted `outerHTML`
- Computed styles that matter for layout bugs (display, position, box model, typography, colors, flex)
- Form state: value, disabled, required, validity and the browser's validation message
- **Component context**: the React component chain with props and the source file (dev builds), Vue 2/3 component and file, Svelte `file:line`, Angular component
- Geometry in page coordinates plus the scroll position and viewport size when it was made

**For the page**

| | |
|---|---|
| Console | Every `log`, `info`, `warn`, `error` and `debug` call since load, serialized safely (errors with stacks, DOM nodes as selectors, cycles handled) |
| Errors | Uncaught exceptions with stacks, unhandled promise rejections, failed image/script/style loads |
| Network | Every `fetch` and XHR: method, URL, status, duration, and the response body of failed requests |
| Breadcrumbs | Clicks, form changes and route changes (`pushState`, `popstate`, `hashchange`) |
| Performance | Navigation timing, LCP, CLS, long tasks, JS heap, the slowest resources |
| Environment | URL, user agent, platform, viewport and pixel ratio, color scheme, reduced motion, timezone, connection |
| Storage | `localStorage` and `sessionStorage` keys with value sizes, cookie names. Never values unless you opt in |

**Files**

| File | |
|---|---|
| `screenshot.png` | The full page with every mark drawn on it |
| `mark-N.png` | A crop around each mark |
| `dom.html` | A snapshot of the live DOM, including typed form values, CSS-in-JS rules and a `<base>` so it opens with styles |
| `report.json` | Everything above, see [Report format](#report-format) |

Plus a Markdown summary, written to be pasted straight into an issue or an agent prompt:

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
<summary>The screenshot and crops barnacle produced for the session above</summary>

![Full-page screenshot with marks](docs/output-screenshot.png)

| | | | |
|---|---|---|---|
| ![mark 1](docs/output-mark-1.png) | ![mark 2](docs/output-mark-2.png) | ![mark 3](docs/output-mark-3.png) | ![mark 4](docs/output-mark-4.png) |

</details>

## Install and configure

Add the script to `<head>`, before your app's own scripts, so it sees console and network activity from the first line of your code:

```html
<script src="https://barnacle.pop.home.shdr.ch/barnacle.js"></script>
```

Configure it with a global set **before** the script, with `data-*` attributes on the script tag, or at runtime with `Barnacle.init()`:

```html
<script>
  window.BarnacleConfig = {
    destinations: [{ type: 'webhook', url: 'https://hooks.example.com/feedback' }],
    meta: () => ({ release: window.APP_VERSION, route: location.pathname }),
    user: () => ({ id: window.currentUser?.id }),
  };
</script>
<script src="https://barnacle.pop.home.shdr.ch/barnacle.js"></script>
```

| Option | Default | |
|---|---|---|
| `destinations` | this site's pop form | Where reports go. See [Destinations](#destinations) |
| `hotkey` | `'alt+shift+f'` | Toggle shortcut. Modifiers `alt`, `shift`, `ctrl`, `meta`/`cmd` plus one key |
| `launcher` | `true` | Show the floating **Feedback** button. With `false`, open with the hotkey or `Barnacle.open()` |
| `screenshot` | `'dom'` | `'dom'` renders the page with html2canvas (full page, no prompt). `'tab'` uses screen capture (pixel exact, asks permission, visible area only). `'off'` |
| `domSnapshot` | `true` | Attach `dom.html` |
| `captureConsole` | `true` | Record console calls |
| `captureNetwork` | `true` | Record fetch and XHR |
| `captureFailedBodies` | `true` | Keep up to 2 KB of the response body for failed requests |
| `storage` | `'keys'` | `'keys'` (names and sizes), `'values'` (values except secret-looking keys) or `'off'` |
| `redact` | password, card and `[data-barnacle-redact]` fields | CSS selector for elements to redact everywhere |
| `redactParams` | `/token\|key\|secret\|pass\|auth\|session\|sig\|jwt\|code/i` | URL query parameters to mask |
| `maxEntries` | `200` | Ring-buffer size for each of console, errors, network and breadcrumbs |
| `meta` | `null` | Object, or function returning one, copied into `report.meta` |
| `user` | `null` | Object, or function returning one, copied into `report.user` |
| `onSend` | `null` | `(report, results) => void`, called after every send |
| `html2canvasUrl` | next to `barnacle.js` | Where to lazy-load the screenshot renderer from |

Script-tag shortcuts: `data-pop="<url>"`, `data-webhook="<url>"`, `data-download`, `data-clipboard`, `data-hotkey`, `data-screenshot`, `data-launcher="false"`.

## Destinations

A report can go to any number of destinations at once. Each one gets the same report and files.

```js
destinations: [
  { type: 'pop', url: 'https://barnacle.pop.home.shdr.ch/feedback' },
  { type: 'webhook', url: 'https://example.com/hook', headers: { authorization: 'Bearer …' } },
  async (report, files) => { await myTracker.createIssue(report, files); },
  { type: 'download' },
  { type: 'clipboard' },
]
```

| Type | Sends | Notes |
|---|---|---|
| `pop` | `multipart/form-data` to a [pop form](#receiving-reports-on-pop): fields `summary`, `url`, `title`, `count`; files `report`, `screenshot`, `dom`, `marks` | Cross-origin posts are fire-and-forget (`no-cors`), so delivery is reported as unconfirmed |
| `webhook` | `POST` JSON: the report plus `markdown` and `attachments` (images as data URLs, `dom` as a string). Options `method`, `headers`, `attachments: false` | The endpoint must allow CORS from your site |
| `function` | Calls `fn(report, { screenshot, marks, dom, markdown })` with `Blob`s. A bare function in the array works too | Throw to report a failure |
| `download` | Saves `feedback-<time>.json` with attachments embedded | Handy offline or for one-off bugs |
| `clipboard` | Copies the Markdown summary and the report (without console and network) | Paste straight into an issue or an agent |

If any destination fails, your marks stay in place and the panel shows which one failed and why.

## JavaScript API

```js
Barnacle.open()                // show the toolbar
Barnacle.close()
Barnacle.toggle()
Barnacle.init({ ...options })  // merge options at runtime; returns Barnacle
Barnacle.report()              // build the report now (no screenshot), e.g. to inspect it
await Barnacle.send()          // capture and deliver → { ok, results: [{ d, ok, msg }], report }
Barnacle.clear()               // discard all marks and notes
Barnacle.version               // "0.1.0"
```

## Report format

`report.json` is a single JSON object. The full field-by-field reference, with a JSON Schema you can validate against, is in **[docs/report-format.md](docs/report-format.md)** and **[docs/report.schema.json](docs/report.schema.json)**. A real report from the demo is in [docs/sample-report.json](docs/sample-report.json).

```jsonc
{
  "barnacle": "0.1.0",                 // format version
  "id": "f8255345-…",
  "createdAt": "2026-12-05T05:29:02.369Z",
  "notes": "Overview page pass before the Q1 launch…",
  "page": { "url": "…", "title": "…" },
  "annotations": [{
    "n": 1, "kind": "bug", "tool": "box", "comment": "Avg. order shows $NaN…",
    "geometry": { "x": 829, "y": 94, "w": 295, "h": 131 },
    "targets": {
      "primary":   { "selector": "#aov", "text": "$NaN", "styles": { … }, "html": "…", "framework": { … } },  // framework: React/Vue/Svelte/Angular info when present
      "container": { "selector": "div[data-testid=\"kpi-aov\"]", … },
      "elements":  [ … ]
    }
  }],
  "errors": [ … ], "console": [ … ], "network": [ … ], "breadcrumbs": [ … ],
  "environment": { … }, "performance": { … }, "storage": { … },
  "screenshot": { "mode": "dom", "width": 2880, "height": 1838, "scale": 2, "marks": ["mark-1.png", …] },
  "meta": { … }, "user": { … }
}
```

## Privacy and redaction

barnacle runs entirely in the page and sends only when you press send, only to the destinations you configured.

- **Fields**: password inputs, credit-card autocomplete fields and anything matching `redact` (add `data-barnacle-redact` to any element) are stripped from captured text, attributes, HTML and the DOM snapshot, and painted over in the screenshot.
- **URLs**: query parameters that look like secrets (`token`, `key`, `auth`, `session`, …) are replaced with `[redacted]` in network logs, errors and breadcrumbs.
- **Storage**: only key names and value sizes by default.
- **Nothing ambient**: there is no tracking, no beacon and no request at all until you send. The screenshot renderer is fetched on first send, from wherever `barnacle.js` is hosted.

Console messages and failed response bodies are captured as-is. If your app logs secrets, turn those off with `captureConsole: false` or `captureFailedBodies: false`.

## Receiving reports on pop

This repo is a [pop](https://gitlab.home.shdr.ch/so/pop) site. It serves `barnacle.js`, the demo, and a pop form named `feedback` that stores reports, scans attachments and fires webhooks:

```sh
pop forms ls barnacle feedback                      # list reports
pop forms download barnacle <submission-id>         # fetch report.json, screenshot, marks, dom
pop hooks add barnacle https://ntfy.example/feedback form.submitted   # forward anywhere
```

The form is declared in [`site/index.html`](site/index.html). To receive reports on another pop site, copy that `<form data-pop-form="feedback" …>` block into it and point `destinations` at its URL.

## Browser support and limits

- Built for current evergreen browsers. Tested end to end in Chromium; Firefox and Safari are expected to work but haven't been through the same test pass yet.
- No build step and no framework requirement. Under a Content Security Policy, allow the script's origin in `script-src` and your destinations in `connect-src`. The toolbar's styles use constructable stylesheets, so it doesn't need `'unsafe-inline'`.
- The toolbar lives in a shadow root, so page styles can't break it and it never leaks styles into the page.
- `'dom'` screenshots re-render the page with [html2canvas-pro](https://github.com/yorickshan/html2canvas-pro). They are very close but not pixel-perfect: cross-origin images without CORS, `<canvas>` content drawn by WebGL and some advanced CSS may differ. Use `screenshot: 'tab'` when pixels matter.
- Full-page screenshots are capped at 15,000 px tall and 30 megapixels.
- Component names and source files depend on what your framework exposes: React `_debugSource` is only present in development builds with the JSX source transform.
- Captured history starts when the script loads. Load it early.

## Development

```text
site/barnacle.js              the widget: one dependency-free file
site/vendor/html2canvas.min.js screenshot renderer (html2canvas-pro, MIT), loaded on first send
site/index.html               landing page and the `feedback` pop form
site/demo.html                demo app used for the screenshots
scripts/capture.mjs           regenerates everything in docs/
pop.toml                      build (esbuild minify + source map into dist/) and deploy
```

```sh
pop dev                         # http://127.0.0.1:8888; submissions land in .pop/
pop deploy --prod               # https://barnacle.pop.home.shdr.ch
CHROME=/path/to/chrome node scripts/capture.mjs   # refresh screenshots and the demo GIF source
```

`demo.gif` is made from `docs/demo.webm`:

```sh
ffmpeg -i docs/demo.webm -vf "fps=14,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" docs/demo.gif
```

The canonical repo is [gitlab.home.shdr.ch/so/barnacle](https://gitlab.home.shdr.ch/so/barnacle), mirrored to [github.com/shedrachokonofua/barnacle](https://github.com/shedrachokonofua/barnacle).
