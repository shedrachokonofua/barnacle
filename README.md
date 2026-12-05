# barnacle

Page feedback collector that sticks to any site. One script tag adds a toolbar for drawing boxes, arrows, freehand marks and pins, picking elements and leaving comments. Sending packs the comments with a full-page screenshot, a crop around each mark, the DOM and component context of what was marked, a live DOM snapshot, and recent console, error and network activity, then delivers it to the destinations you configure.

```html
<script src="https://barnacle.pop.home.shdr.ch/barnacle.js"></script>
```

Open with Alt+Shift+F or the Feedback button. The demo page and full docs are at https://barnacle.pop.home.shdr.ch.

## Layout

- `site/barnacle.js`: the widget, no dependencies
- `site/vendor/html2canvas.min.js`: html2canvas-pro, lazy-loaded for screenshots
- `site/index.html`: demo, docs, and the `feedback` pop form that receives reports
- `pop.toml`: builds `dist/` (minified with esbuild) and deploys to pop

## Develop and deploy

```sh
pop dev            # http://127.0.0.1:8888, form submissions land in .pop/
pop deploy --prod  # https://barnacle.pop.home.shdr.ch
```

Read reports with `pop forms ls barnacle feedback` and `pop forms download barnacle <id>`.
