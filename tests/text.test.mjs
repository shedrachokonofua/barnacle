// Comments on text: select, comment, and the highlight stays on that text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, report, send } from './helpers.mjs';

const e = env();
const fresh = async (opts) => { const p = await e.page('/fixtures/text.html', opts); await open(p); return p; };

// Selects `text` (its nth occurrence) inside the element, possibly across child elements, as a person would.
const select = (p, sel, text, nth = 0) => p.evaluate(([sel, text, nth]) => {
  const root = document.querySelector(sel), nodes = [], starts = []; let all = '';
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { nodes.push(n); starts.push(all.length); all += n.data; }
  let at = -1; for (let i = 0; i <= nth; i++) at = all.indexOf(text, at + 1);
  if (at < 0) throw new Error('not found: ' + text);
  const pos = (o) => { let i = starts.length - 1; while (starts[i] > o) i--; return [nodes[i], o - starts[i]]; };
  const r = document.createRange(); r.setStart(...pos(at)); r.setEnd(...pos(at + text.length));
  getSelection().removeAllRanges(); getSelection().addRange(r);
}, [sel, text, nth]);
// Viewport rects of the highlight bars drawn for mark n, and of the text itself.
const bars = (p, n) => p.evaluate((n) => [...document.querySelector('barnacle-feedback').shadowRoot.querySelectorAll('svg.shapes > g')[n - 1].querySelectorAll('g > rect:first-child')].map((r) => { const b = r.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width)]; }), n);
const textRects = (p, sel, text, nth = 0) => p.evaluate(([sel, text, nth]) => {
  const root = document.querySelector(sel), nodes = [], starts = []; let all = '';
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { nodes.push(n); starts.push(all.length); all += n.data; }
  let at = -1; for (let i = 0; i <= nth; i++) at = all.indexOf(text, at + 1);
  const pos = (o) => { let i = starts.length - 1; while (starts[i] > o) i--; return [nodes[i], o - starts[i]]; };
  const r = document.createRange(); r.setStart(...pos(at)); r.setEnd(...pos(at + text.length));
  const b = r.getBoundingClientRect();
  const tops = new Set([...r.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top)));
  return [Math.round(b.left), Math.round(b.top), tops.size];
}, [sel, text, nth]);
const shown = (p, n) => p.evaluate((n) => getComputedStyle(document.querySelector('barnacle-feedback').shadowRoot.querySelectorAll('.mk')[n - 1]).display !== 'none', n);
const settle = (p) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 450)))));
const comment = async (p, text) => { await p.keyboard.type(text); await p.keyboard.press('Control+Enter'); };
const near = (a, b, what) => assert.ok(Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2, `${what}: ${a} vs ${b}`);

test('select text, press T, comment: the report quotes it', async () => {
  const p = await fresh();
  await select(p, '#p1', 'moves to the annual plan for every team');
  await p.keyboard.press('t');
  await comment(p, 'is this monthly too?');
  const r = await report(p);
  const a = r.annotations[0];
  assert.equal(a.tool, 'text');
  assert.equal(a.comment, 'is this monthly too?');
  assert.equal(a.quote.exact, 'moves to the annual plan for every team');
  assert.ok(a.quote.prefix.endsWith('today. Pricing '), JSON.stringify(a.quote.prefix));
  assert.ok(a.quote.suffix.startsWith(' on the platform.'));
  assert.equal(a.targets.primary.selector, '#p1');
  assert.ok(a.geometry.lines.length >= 1);
  assert.equal(await p.evaluate(() => getSelection().isCollapsed), true, 'selection cleared so the highlight shows');
  const out = await send(p, { screenshot: 'dom' });
  assert.match(out.markdown, /## 1\. Bug \(text\)\n> moves to the annual plan for every team\nis this monthly too\?/);
  assert.deepEqual(out.marks, ['mark-1.png']);
});

test('with the text tool, selecting makes the mark; in browse, a Comment bubble does', async () => {
  const p = await fresh();
  await p.keyboard.press('t');
  const b = await p.locator('#h').boundingBox();
  await p.mouse.click(b.x + 5, b.y + b.height / 2, { clickCount: 3 }); // triple-click: the whole heading
  await comment(p, 'title case?');
  assert.equal((await report(p)).annotations[0].quote.exact.trim(), 'Release notes');
  await p.keyboard.press('v');
  await select(p, '#p2', 'ends in March');
  await p.keyboard.down('Shift'); await p.keyboard.up('Shift'); // a keyboard selection ends on a Shift keyup
  const bubble = p.locator('barnacle-feedback .bubble');
  await bubble.waitFor({ state: 'visible' });
  await bubble.click();
  await comment(p, 'which March?');
  const r = await report(p);
  assert.deepEqual(r.annotations.map((a) => a.quote.exact.trim()), ['Release notes', 'ends in March']);
  assert.equal(await bubble.isVisible(), false);
});

test('the highlight sits on the text and covers each line', async () => {
  const p = await fresh({ viewport: { width: 300, height: 800 } }); // narrow: the phrase wraps
  await select(p, '#p1', 'Pricing moves to the annual plan for every team on the platform');
  await p.keyboard.press('t'); await comment(p, 'wraps');
  const phrase = 'Pricing moves to the annual plan for every team on the platform';
  const hl = await bars(p, 1), t = await textRects(p, '#p1', phrase);
  assert.ok(t[2] >= 3, `the phrase wraps: ${t[2]} lines`);
  assert.equal(hl.length, t[2], 'one bar per line');
  near(hl[0], await textRects(p, '#p1', 'Pricing'), 'first bar starts at the text');
  await p.setViewportSize({ width: 1000, height: 800 }); await settle(p);
  const wide = await bars(p, 1), tw = await textRects(p, '#p1', phrase);
  assert.ok(tw[2] < t[2], `fewer lines once it is wide: ${tw[2]} vs ${t[2]}`);
  assert.equal(wide.length, tw[2], 'bars follow the reflow');
  near(wide[0], await textRects(p, '#p1', 'Pricing'), 'still on the text after reflow');
});

test('a repeated phrase: the mark stays on the occurrence that was selected, through a re-render and a reload', async () => {
  const p = await fresh();
  await select(p, '#doc', 'The quick fox ships today', 1); // the one in #p2
  await p.keyboard.press('t'); await comment(p, 'EU date?');
  const second = () => textRects(p, '#doc', 'The quick fox ships today', 1);
  near((await bars(p, 1))[0], await second(), 'on the second one');
  await p.evaluate(() => { for (const el of document.querySelectorAll('#p1, #p2')) el.innerHTML = el.innerHTML; }); // a framework re-render: new text nodes
  await settle(p);
  near((await bars(p, 1))[0], await second(), 'after re-render');
  await p.reload(); await p.waitForFunction(() => document.querySelector('barnacle-feedback')?.shadowRoot.querySelector('.mk'));
  await settle(p);
  near((await bars(p, 1))[0], await second(), 'after reload');
});

test('the mark hides when its text is gone and comes back with it', async () => {
  const p = await fresh();
  await select(p, '#p2', 'Support for the old API');
  await p.keyboard.press('t'); await comment(p, 'link the migration guide');
  const html = await p.evaluate(() => document.getElementById('p2').outerHTML);
  await p.evaluate(() => document.getElementById('p2').remove()); await settle(p);
  assert.equal(await shown(p, 1), false);
  await p.evaluate((html) => document.getElementById('p1').insertAdjacentHTML('afterend', html), html); await settle(p);
  assert.equal(await shown(p, 1), true);
  near((await bars(p, 1))[0], await textRects(p, '#p2', 'Support for the old API'), 'back on it');
});

test('text in a redacted element is not quoted', async () => {
  const p = await fresh();
  await select(p, '#p3', 'margin is 41 percent');
  await p.keyboard.press('t'); await comment(p, 'should this be here?');
  const a = (await report(p)).annotations[0];
  assert.deepEqual(a.quote, { exact: '[redacted]', prefix: '', suffix: '' });
  assert.doesNotMatch(JSON.stringify(a), /41 percent/);
});
