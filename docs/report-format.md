# Report format

This is the shape of `report.json`, schema version 1. The machine-readable definition is [report.schema.json](report.schema.json) (JSON Schema 2020-12), and [sample-report.json](sample-report.json) is a real report from the demo page that validates against it.

The report is the same in every destination:

| Destination | Report | Files |
|---|---|---|
| `pop` | `report.json` file part | `screenshot.png`, `dom.html` and `mark-N.png` (form field `marks`) as file parts. A `summary` field holds the Markdown |
| `webhook`, `download` | JSON body / file | Inline, in `attachments`, together with a `markdown` field (see below) |
| `function` | First argument | Second argument: `{ screenshot: Blob, marks: [{ n, id, name, blob }], dom: string, markdown: string }` |
| `clipboard` | Without `console` and `network` | None. The Markdown summary comes first |

`Barnacle.report()` returns the report without `screenshot` and `dom` (those are filled in by `send()`).

## Conventions

- **Coordinates** are CSS pixels relative to the top-left of the document (page coordinates), not the viewport. Rectangles are `{ x, y, width, height }`.
- **Times** are ISO 8601 strings in UTC: `createdAt` on the report and on annotations, `time` on log entries.
- **URLs** everywhere in the report have secret-looking query parameters (`redactParams`) replaced with `[redacted]`.
- **Optional fields are omitted**, not set to `null`. The exceptions are `annotation.mark`, `meta` and `user`, which are always present.
- **Log arrays** (`errors`, `console`, `network`, `breadcrumbs`) hold the most recent `maxEntries` (default 200) entries since barnacle loaded, oldest first.
- **Repeats**: consecutive identical `console` and `errors` entries are stored once, with `count` (at least 2) and `lastTime` (when the last one happened). `time` is the first one.

## Top level

| Field | Type | |
|---|---|---|
| `schema` | `1` | Format version. Changes only on breaking changes |
| `generator` | `"barnacle"` | |
| `version` | string | barnacle.js version, e.g. `"0.3.0"` |
| `id` | string | UUID of this report |
| `createdAt` | time | |
| `notes` | string | Overall notes from the panel, `""` when empty |
| `page` | object | `{ url, title, referrer?, state? }` at send time. [State](#page-state) is what the page looked like when the report was built |
| `annotations` | array | [Annotation](#annotation), in the order they were made |
| `environment` | object | [Environment](#environment) |
| `errors` | array | [Error entry](#error-entry) |
| `console` | array | [Console entry](#console-entry) |
| `network` | array | [Network entry](#network-entry) |
| `breadcrumbs` | array | [Breadcrumb](#breadcrumb) |
| `performance` | object | [Performance](#performance) |
| `storage` | object? | [Storage](#storage). Absent when `storage: 'off'` |
| `screenshot` | object? | [Screenshot](#screenshot). Set by `send()` |
| `dom` | object? | `{ bytes }` on success or `{ error }`. Absent when `domSnapshot: false` |
| `turmeric` | object? | [turmeric](#turmeric) session, when the SDK is on the page |
| `meta` | any | Value of the `meta` option, or `null` |
| `user` | any | Value of the `user` option, or `null` |
| `context` | any? | Value of the `context` option, as JSON and capped at about 50 KB. Absent when the option is unset |

## Annotation

| Field | Type | |
|---|---|---|
| `n` | integer | The number shown on the page and in the screenshot, starting at 1 |
| `id` | string | |
| `tool` | `box` `arrow` `pen` `pin` `element` | |
| `kind` | `bug` `change` `question` | |
| `color` | string | CSS color of the mark |
| `comment` | string | `""` when left empty |
| `url` | string | Page the mark was made on (origin, path and query). Marks can span pages, so this can differ from `page.url` |
| `title` | string | Document title on that page |
| `createdAt` | time | |
| `geometry` | object | Depends on `tool`, see below |
| `bbox` | rect | Bounding box of the geometry, for every tool |
| `scroll` | `{ x, y }` | Window scroll position when the mark was made |
| `viewport` | `{ width, height }` | Viewport size when the mark was made |
| `targets` | object | [Targets](#targets) |
| `mark` | string \| null | Crop file for this mark, e.g. `"mark-2.png"`. `null` when there's no screenshot or the mark is on a different page than the one that was captured |

`geometry` by tool:

| Tool | Geometry |
|---|---|
| `box`, `element` | `{ x, y, width, height }` |
| `arrow` | `{ x1, y1, x2, y2 }`, the head is at `(x2, y2)` |
| `pen` | `{ points: [[x, y], …] }` |
| `pin` | `{ x, y }`. Its `bbox` is a 120×80 box centered on the point |

### Targets

Targets are captured when the mark is made, so they reflect the page at that moment.

| Field | Present for | |
|---|---|---|
| `primary` | all | Full [element](#element) description. **element**: the picked element. **pin**: the element under the point. **arrow**: the element at the head. **box**, **pen**: the single element inside the shape, or the element at its center if there are several |
| `container` | box, pen, element | [Element summary](#element). The smallest element containing the whole shape, or the parent of a picked element |
| `elements` | box, pen | Up to 8 outermost elements fully inside the shape, when there is more than one |
| `from` | arrow | Element summary of the element at the tail |
| `error` | any | Set when describing the targets failed |

### Element

An element summary has:

| Field | |
|---|---|
| `selector` | CSS selector, unique within its root where possible. Prefers `id`, then `data-testid`/`data-test`/`data-cy`, then `:nth-of-type` paths. Inside shadow DOM it reads `host-selector >>> inner-selector`, which you resolve one root at a time |
| `tag` | Element name |
| `name` | Accessible name |
| `text` | Visible text, truncated (300 characters for `primary`, 120 otherwise). `"[redacted]"` inside redacted elements |
| `rect` | Page rect at capture time |
| `framework` | Component context, when available (below) |

`primary` adds:

| Field | |
|---|---|
| `xpath` | Absolute XPath |
| `role` | `role` attribute |
| `attributes` | All attributes, values truncated to 200 characters. Long `style` attributes and redacted `value`s are dropped |
| `styles` | Computed `display`, `position`, `width`, `height`, `margin`, `padding`, `color`, `background-color`, `font-family`, `font-size`, `font-weight`, `line-height`, `border`, `border-radius`, `opacity`, `visibility`, `overflow`, `z-index`, `transform`, `cursor`, `flex-direction`, `gap`, `justify-content`, `align-items` |
| `state` | Form controls: `{ value, disabled, required, valid, message?, checked? }` |
| `aria` | `{ expanded, disabled, invalid }` when any of those attributes is set |
| `ancestors` | Up to 6 parents, nearest first, as `tag#id.class` |
| `html` | `outerHTML` with redacted content removed, truncated to about 4 KB |
| `cssRules` | Style rules that matched the element when the mark was made: `{ selector, source, declarations, media? }`. See [below](#matched-css-rules). Omitted when none matched |

#### Matched CSS rules

`cssRules` lists the rules whose selector matched the element at that moment, in cascade order, keeping the last 30. `source` is the stylesheet URL (query parameters redacted) or `"inline"` for `<style>` elements and constructable stylesheets, `declarations` is the rule's CSS text and `media` the enclosing `@media` condition. Only same-origin stylesheets are read. `@media` and `@supports` conditions are evaluated, so rules that don't apply right now are left out. `@container` rules and rules nested inside style rules are skipped. For an element inside a shadow root, the shadow root's own stylesheets are used. This tells you which rules apply, not which one wins: that is what `styles` (computed values) is for.

`framework`:

| Key | Shape | Notes |
|---|---|---|
| `react` | `{ components: string[], props?, source? }` | Nearest component first. `source` is `file:line` and only exists in development builds with the JSX source transform. `props` are summarized (functions, arrays and objects become labels) |
| `vue` | `{ components: string[], file?, props? }` | Vue 3 and Vue 2 |
| `svelte` | `{ file, line, column }` | Development builds |
| `angular` | `{ component }` | Development mode (`window.ng`) |

## Error entry

`{ time, type, … }` where `type` is:

- `error`: an uncaught exception. `message`, `source`, `line`, `column`, `stack`
- `unhandledrejection`: `message`, `stack`
- `resource`: an image, script or stylesheet that failed to load. `tag`, `url`, `selector`
- `csp`: a Content Security Policy violation, enforced or report-only. `directive` (e.g. `img-src`), `blocked` (a URL, or a keyword such as `inline`, `eval`, `data`), `source`, `line`, `column`. `message` reads `img-src blocked https://…`, with `(report-only)` appended for report-only policies

Any entry can carry `count` and `lastTime` (see [Conventions](#conventions)).

## Console entry

`{ time, level, message, count?, lastTime? }`. `level` is `log`, `info`, `warn`, `error` or `debug`. Arguments are serialized and joined with spaces: errors include their stack, DOM nodes become `<selector>`, objects are expanded three levels deep, cycles become `[Circular]`. Messages are truncated to 4,000 characters.

## Network entry

`{ time, type, method, url, status?, ok?, opaque?, duration?, body?, error?, traceId? }`, where `type` is `fetch`, `xhr`, `websocket` or `beacon`.

- `ok` is true for status 200–299. It is absent while a request is in flight, for opaque (`no-cors`) responses (`opaque: true`) and on network failure (`error`).
- `body` holds up to 2 KB of the response body of failed requests, when `captureFailedBodies` is on.
- Request and response headers and request bodies are never captured. The one exception is `traceId`: when a request carries a W3C `traceparent` header (`00-<32 hex>-<16 hex>-<flags>`, set by tracing SDKs such as turmeric's), its 32-character trace id is recorded, for `fetch` (from the init headers or the `Request`) and `xhr` (`setRequestHeader`). It is only seen when the request goes through barnacle's wrapper, so the SDK that adds the header has to wrap `fetch` and XHR after barnacle loads.

`websocket` and `beacon` entries:

| Type | Fields |
|---|---|
| `websocket` | `method: 'WS'`, `url`, `state` (`connecting`, `open`, `closed`), `status: 101` once the handshake succeeded, `duration` (ms until it opened or failed), `closeCode`, `closeReason`, `error`. A socket that errors, or closes with a code from 1002 to 1015 other than 1005, has `error` set and counts as a failed request. Messages are not recorded |
| `beacon` | `method: 'POST'`, `url`, `queued` (whether the browser accepted the call; `error: 'not queued'` when it didn't), `size` in bytes when known. The response isn't observable |

## Breadcrumb

`{ time, type, … }` where `type` is:

- `click`: `selector`, `text` (up to 80 characters; never input values)
- `change`: `selector`, `name` (never the value)
- `navigate`: `how` (`pushState`, `replaceState`, `popstate`, `hashchange`), `url`

## Environment

`userAgent`, `platform`, `language`, `timezone`, `viewport { width, height, dpr }`, `screen { width, height }`, `scroll { x, y }`, `document { width, height, readyState }`, `colorScheme` (`light` | `dark`), `reducedMotion`, `online`, `connection { effectiveType, rtt, downlink }?`, `deviceMemory?`, `cores`, `touchPoints`.

## Performance

| Field | |
|---|---|
| `navigation` | `{ type, ttfb, domContentLoaded, load, transferSize }` in milliseconds and bytes |
| `vitals` | `{ lcp?, cls?, longTasks?, inp?, inpEvent?, inpTarget? }`. `inp` is the duration in ms of the slowest click, tap or key interaction so far (an approximation of INP: the maximum rather than the 98th percentile; interactions under 40 ms are not observed), with `inpEvent` its event type and `inpTarget` a selector for its target if still in the page. Interactions with barnacle's own UI are ignored |
| `memory` | `{ usedMB, limitMB }`, Chromium only |
| `resources` | Number of resource timing entries |
| `slowest` | The 5 slowest resources: `{ url, ms, type }` |
| `uptimeMs` | Time since navigation start |

## Page state

`page.state` is read when the report is built (by `send()` or `Barnacle.report()`), not when marks are made. Every field is optional.

| Field | |
|---|---|
| `focused` | Selector of the focused element. Focus is lost as soon as someone draws on the overlay, so barnacle remembers the last focused page element and reports that, unless the page itself was clicked since |
| `selection` | Selected text, up to 300 characters. `"[redacted]"` when the selection is in or touches a redacted field, or is inside a hidden or secret-named input |
| `dialogs` | Up to 10 visible `dialog[open]`, `[aria-modal=true]` and `:popover-open` elements: `{ selector, type: 'dialog' \| 'aria-modal' \| 'popover', modal?, name? }`. `modal` is true for `showModal()` dialogs. Open shadow roots are not searched |
| `breakpoints` | `{ matched, total }`. barnacle collects the distinct `@media` conditions that mention `width` from readable stylesheets (up to 200) and `matched` lists those that match now (first 20), e.g. `["(min-width: 640px)", "(max-width: 1023px)"]`. Absent when there are none |
| `zoom` | `{ dpr, scale }`: `devicePixelRatio` (browser zoom changes it) and the pinch-zoom scale of the visual viewport |
| `scrolled` | Up to 10 scrolled elements other than the page: `{ selector, x, y, max: { x, y } }` where `max` is the furthest the element can scroll |

## Turmeric

When the [turmeric](../README.md#turmeric) SDK is on the page (`window.turmeric` with an `instance`), the report has `turmeric: { sessionId?, distinctId?, url? }`. `url` is `<turmericUrl>/app/sessions/<sessionId>` and is only there if the `turmericUrl` option is set. The Markdown summary gets a `Replay:` line. barnacle waits up to 300 ms for `turmeric.ready` if the instance isn't there yet. After a send that succeeded for every destination, it calls `instance.capture('feedback_submitted', { reportId, marks, kinds, url })`, where `marks` is the number of annotations, `kinds` the distinct kinds (`["bug", "question"]`) and `url` the page URL. Errors from turmeric are swallowed.

## Storage

`{ localStorage, sessionStorage, cookies }`. Storage maps keys to `"(N chars)"`, or to the value (truncated to 500 characters) with `storage: 'values'`, except for keys matching `redactParams`. `cookies` lists names only. barnacle's own `barnacle:*` keys are excluded.

## Screenshot

| Field | |
|---|---|
| `mode` | `dom`, `tab` or `off` |
| `width`, `height` | Image size in pixels |
| `scale` | Image pixels per CSS pixel |
| `origin` | Page coordinate of the image's top-left corner. `{0, 0}` for `dom` (full page), the scroll position for `tab` (visible area) |
| `error` | Why capture failed. The report is still delivered without images |

To find a mark in the full screenshot: `((x - origin.x) * scale, (y - origin.y) * scale)`.

## Attachments (`webhook` and `download`)

```jsonc
{
  "...": "every report field",
  "markdown": "# Feedback: …",
  "attachments": {
    "screenshot": "data:image/png;base64,…",
    "marks": [{ "n": 1, "name": "mark-1.png", "dataUrl": "data:image/png;base64,…" }],
    "dom": "<!DOCTYPE html>…"
  }
}
```

`webhook` destinations can drop `attachments` with `attachments: false`.

## Versioning

Additive changes (new optional fields) keep `schema: 1`. Renaming or removing fields, or changing a field's type or meaning, bumps `schema`. Check `schema` before parsing.
