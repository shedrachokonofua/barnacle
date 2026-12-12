// Regenerates the README screenshots and demo video from site/demo.html.
//
//   npm run serve                 # tests/server.mjs: site/ on :8888 (or: pop dev)
//   CHROME=/path/to/chrome node scripts/capture.mjs [http://127.0.0.1:8888]
//
// Needs playwright-core (npm install). Writes docs/images/*.png, docs/sample-*.{json,md} and docs/images/demo.webm;
// set OUT=some/dir/ to write somewhere else.
import { chromium } from 'playwright-core';
import { mkdir, writeFile, rename, readdir, rm } from 'node:fs/promises';

const BASE = (process.argv[2] || 'http://127.0.0.1:8888').replace(/\/$/, '');
const OUT = process.env.OUT || new URL('../docs/', import.meta.url).pathname;
const IMG = OUT + 'images/';
const exe = process.env.CHROME;
await mkdir(IMG, { recursive: true });

const browser = await chromium.launch({ executablePath: exe });
const W = 1440, H = 900;

const root = (p) => p.evaluateHandle(() => document.querySelector('barnacle-feedback').shadowRoot);
const box = (p, sel) => p.locator(sel).first().boundingBox();
async function fresh(p) {
  await p.goto(BASE + '/demo.html');
  await p.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await p.reload();
  await p.waitForLoadState('networkidle');
}
async function type(p, text, delay = 0) { await p.keyboard.type(text, { delay }); }
async function save(p) { await p.keyboard.press('Meta+Enter'); }

// A visible cursor for the video (headless recordings have none).
const CURSOR = `(() => {
  const c = document.createElement('div');
  c.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transition:transform .02s linear;filter:drop-shadow(0 1px 2px rgba(0,0,0,.4))';
  c.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 2l15 11-7 1.5L8.5 21z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + (e.clientX - 3) + 'px,' + (e.clientY - 2) + 'px)'; }, true);
  addEventListener('DOMContentLoaded', () => document.documentElement.append(c));
})()`;

async function annotate(p, { slow = 0 } = {}) {
  const steps = slow ? 25 : 6;
  // Trigger some runtime noise first so the report has errors to show.
  await p.click('#refresh'); await p.click('#export'); await p.waitForTimeout(200);
  await p.keyboard.press('Alt+Shift+KeyF'); await p.waitForTimeout(slow ? 500 : 50);

  const aov = await box(p, '[data-testid="kpi-aov"]');
  await p.keyboard.press('b');
  await p.mouse.move(aov.x - 8, aov.y - 8, { steps }); await p.mouse.down();
  await p.mouse.move(aov.x + aov.width + 8, aov.y + aov.height + 8, { steps }); await p.mouse.up();
  await type(p, 'Avg. order shows $NaN after "Refresh data"', slow ? 28 : 0); await p.waitForTimeout(slow ? 400 : 0); await save(p);

  const failed = await box(p, '.pill.failed');
  await p.keyboard.press('a'); await p.waitForTimeout(slow ? 300 : 0);
  await p.mouse.move(failed.x + 190, failed.y + 70, { steps }); await p.mouse.down();
  await p.mouse.move(failed.x + failed.width + 6, failed.y + failed.height / 2 + 4, { steps }); await p.mouse.up();
  await type(p, 'Failed orders need a retry action', slow ? 28 : 0); await save(p);

  const chart = await box(p, '[data-testid="revenue-chart"] svg');
  await p.keyboard.press('p'); await p.waitForTimeout(slow ? 300 : 0);
  const cx = chart.x + chart.width * 0.86, cy = chart.y + chart.height * 0.24;
  await p.mouse.move(cx + 44, cy, { steps: 4 }); await p.mouse.down();
  for (let i = 0; i <= 36; i++) { const t = (i / 36) * Math.PI * 2.1; await p.mouse.move(cx + Math.cos(t) * 44, cy + Math.sin(t) * 26); }
  await p.mouse.up();
  await type(p, 'Label the peak (Black Friday)', slow ? 28 : 0); await save(p);

  await p.keyboard.press('e'); await p.waitForTimeout(slow ? 300 : 0);
  const exp = await box(p, '#export');
  await p.mouse.move(exp.x + 20, exp.y + 12, { steps }); await p.waitForTimeout(slow ? 700 : 80);
  await p.mouse.click(exp.x + 20, exp.y + 12);
  await type(p, 'Export throws (see errors)', slow ? 28 : 0); await save(p);
  await p.keyboard.press('v');
  await commentOnText(p, { slow });
  await type(p, '"2 min ago" is wrong: this data refreshes hourly', slow ? 28 : 0); await save(p);
}

// Select part of the page subtitle with the mouse, as a person would, then press the Comment bubble.
async function commentOnText(p, { slow = 0 } = {}) {
  const steps = slow ? 25 : 6;
  const [sx, sy, ex] = await p.evaluate(() => {
    const n = document.querySelector('.sub').firstChild, i = n.data.indexOf('updated');
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, n.data.length);
    const b = r.getBoundingClientRect(); return [b.left + 1, b.top + b.height / 2, b.right + 2];
  });
  await p.mouse.move(sx, sy, { steps }); await p.mouse.down();
  await p.mouse.move(ex, sy, { steps: slow ? 30 : 8 }); await p.mouse.up();
  await p.waitForTimeout(slow ? 700 : 80);
  const bubble = await (await root(p)).evaluate((rt) => { const r = rt.querySelector('.bubble').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await p.mouse.move(...bubble, { steps }); await p.waitForTimeout(slow ? 300 : 0);
  await p.mouse.click(...bubble);
}

// 1. Hero: marks + an open comment.
{
  const p = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await fresh(p); await annotate(p);
  const aovMarker = await (await root(p)).evaluateHandle((rt) => rt.querySelectorAll('.mk')[1]);
  await aovMarker.asElement().click();
  await p.waitForTimeout(100);
  await p.screenshot({ path: IMG + 'hero.png' });

  // 2. Panel with notes.
  await p.keyboard.press('Escape');
  const r = await root(p);
  await r.evaluate((rt) => [...rt.querySelectorAll('.bar button')].find((b) => b.title === 'Items & send').click());
  await r.evaluate((rt) => rt.querySelector('.notes').focus());
  await type(p, 'Overview page pass before the Q1 launch. AOV bug is the blocker.');
  await p.waitForTimeout(100);
  await p.screenshot({ path: IMG + 'panel.png' });

  // 3. The output: capture what a destination receives.
  await p.evaluate(() => Barnacle.init({ destinations: [(report, files) => { window.__out = { report, files }; }] }));
  await r.evaluate((rt) => [...rt.querySelectorAll('.panel .btn')].find((b) => /Send/.test(b.textContent)).click());
  await p.waitForFunction(() => window.__out, null, { timeout: 30000 });
  const out = await p.evaluate(async () => {
    const b64 = (blob) => new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
    const { report, files } = window.__out;
    return { report, markdown: files.markdown, screenshot: await b64(files.screenshot), marks: await Promise.all(files.marks.map(async (m) => ({ name: m.name, data: await b64(m.blob) }))) };
  });
  await writeFile(IMG + 'output-screenshot.png', Buffer.from(out.screenshot, 'base64'));
  for (const m of out.marks) await writeFile(IMG + 'output-' + m.name, Buffer.from(m.data, 'base64'));
  await writeFile(OUT + 'sample-report.json', JSON.stringify(out.report, null, 2));
  await writeFile(OUT + 'sample-summary.md', out.markdown);
  await p.close();
}

// 4. Element picker hover label.
{
  const p = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await fresh(p);
  await p.keyboard.press('Alt+Shift+KeyF'); await p.keyboard.press('e');
  // Put the hovered row ~300px above the toolbar, then crop from above the table to the bottom so the whole bar shows.
  const row = '[data-testid="recent-orders"] tr:nth-child(4)';
  await p.evaluate(([sel, y]) => { const r = document.querySelector(sel).getBoundingClientRect(); scrollBy(0, r.top - y); }, [row, H - 340]);
  const t = await box(p, row);
  await p.mouse.move(t.x + 300, t.y + t.height / 2); await p.waitForTimeout(150);
  const top = t.y - 230;
  const card = await box(p, '[data-testid="recent-orders"]');
  await p.screenshot({ path: IMG + 'picker.png', clip: { x: card.x - 24, y: top, width: card.width + 48, height: H - top } });
  await p.close();
}

// 5. A comment on text: the highlighted passage with its comment open.
{
  const p = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await fresh(p);
  await p.keyboard.press('Alt+Shift+KeyF'); await p.keyboard.press('v'); // browse: the page selects text normally
  await commentOnText(p);
  await type(p, '"2 min ago" is wrong: this data refreshes hourly');
  await p.waitForTimeout(120);
  const head = await box(p, '.sub');
  await p.screenshot({ path: IMG + 'text.png', clip: { x: Math.max(0, head.x - 40), y: Math.max(0, head.y - 70), width: 560, height: 300 } });
  await p.close();
}

// 6. Docked vertical toolbar.
{
  const p = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await fresh(p); await annotate(p);
  const g = await (await root(p)).evaluate((rt) => { const r = rt.querySelector('.grip').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await p.mouse.move(...g); await p.mouse.down(); await p.mouse.move(W - 10, 260, { steps: 15 }); await p.mouse.up();
  await p.waitForTimeout(250);
  await p.screenshot({ path: IMG + 'docked.png', clip: { x: W - 520, y: 0, width: 520, height: H } });
  await p.close();
}

// 7. Video of the whole flow.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: IMG + 'video-tmp', size: { width: 1280, height: 800 } } });
  await ctx.addInitScript(CURSOR);
  const p = await ctx.newPage();
  await fresh(p); await p.waitForTimeout(600);
  await annotate(p, { slow: 1 });
  await p.waitForTimeout(500);
  const r = await root(p);
  await r.evaluate((rt) => [...rt.querySelectorAll('.bar button')].find((b) => b.title === 'Items & send').click());
  await p.waitForTimeout(1600);
  await p.evaluate(() => Barnacle.init({ destinations: [() => new Promise((res) => setTimeout(res, 600))] }));
  await r.evaluate((rt) => [...rt.querySelectorAll('.panel .btn')].find((b) => /Send/.test(b.textContent)).click());
  await p.waitForTimeout(3000);
  await ctx.close();
  const [f] = await readdir(IMG + 'video-tmp');
  await rename(IMG + 'video-tmp/' + f, IMG + 'demo.webm');
  await rm(IMG + 'video-tmp', { recursive: true });
}

await browser.close();
console.log('wrote', (await readdir(IMG)).join(', '), '+ sample-report.json, sample-summary.md');
