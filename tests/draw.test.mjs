// Drawing tools, targets, undo, persistence and redaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, draw, pin, pick, center, report, send, clickUi } from './helpers.mjs';

const e = env();
const fresh = async () => { const p = await e.page('/fixtures/basic.html'); await open(p); return p; };

test('box records the container and the elements fully inside it', async () => {
  const p = await fresh();
  const [a1, b1] = [await p.locator('#c1').boundingBox(), await p.locator('#c3').boundingBox()];
  await draw(p, 'b', [a1.x - 6, a1.y - 6], [b1.x + b1.width + 6, b1.y + b1.height + 6], 'cards are cramped');
  const r = await report(p);
  const a = r.annotations[0];
  assert.equal(a.tool, 'box'); assert.equal(a.kind, 'bug'); assert.equal(a.comment, 'cards are cramped');
  assert.equal(a.n, 1); assert.deepEqual(a.bbox, a.geometry);
  assert.equal(a.targets.container.selector, 'section[data-testid="cards"]');
  assert.deepEqual(a.targets.elements.map((x) => x.selector), ['#c1', '#c2', '#c3']);
  assert.equal(a.targets.primary.selector, '#c2'); // several inside: the one at the center
  assert.match(a.targets.primary.xpath, /^\/html\[1\]\/body\[1\]/);
  assert.equal(a.targets.primary.styles.display, 'block');
  assert.deepEqual(a.viewport, { width: 1280, height: 800 });
});

test('arrow: primary is at the head, from at the tail', async () => {
  const p = await fresh();
  const [x1, y1] = await center(p, '#c1'), [x2, y2] = await center(p, '#c3');
  await draw(p, 'a', [x1, y1], [x2, y2], 'move this');
  const a = (await report(p)).annotations[0];
  assert.equal(a.tool, 'arrow');
  assert.deepEqual([a.targets.primary.selector, a.targets.from.selector], ['#c3', '#c1']);
  assert.ok(a.geometry.x2 > a.geometry.x1);
});

test('pen: a closed loop around one element targets it (and is not mistaken for a click)', async () => {
  const p = await fresh();
  const b = await p.locator('#c2').boundingBox();
  await p.keyboard.press('p');
  await p.mouse.move(b.x - 3, b.y - 3); await p.mouse.down();
  for (const [x, y] of [[b.x + b.width + 3, b.y - 3], [b.x + b.width + 3, b.y + b.height + 3], [b.x - 3, b.y + b.height + 3], [b.x - 3, b.y - 3]]) await p.mouse.move(x, y, { steps: 3 });
  await p.mouse.up(); await p.keyboard.type('this one'); await p.keyboard.press('Control+Enter');
  const a = (await report(p)).annotations[0];
  assert.equal(a.tool, 'pen'); assert.ok(a.geometry.points.length > 4);
  assert.equal(a.targets.primary.selector, '#c2');
});

test('pin targets the element under the point', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#save');
  await pin(p, x, y, 'label?');
  const a = (await report(p)).annotations[0];
  assert.equal(a.tool, 'pin'); assert.equal(a.targets.primary.selector, '#save');
  assert.equal(a.bbox.width, 120); assert.equal(a.bbox.height, 80);
  assert.equal(a.targets.primary.text, 'Save');
});

test('pick element: parent via ArrowUp, geometry is the element rect', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#c1');
  await p.keyboard.press('e'); await p.mouse.move(x, y);
  await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
  await p.keyboard.press('ArrowUp');
  await p.mouse.click(x, y); await p.keyboard.type('whole row'); await p.keyboard.press('Control+Enter');
  const a = (await report(p)).annotations[0];
  assert.equal(a.tool, 'element');
  assert.equal(a.targets.primary.selector, 'section[data-testid="cards"]');
  const r = await p.locator('.cards').boundingBox();
  assert.equal(a.geometry.width, Math.round(r.width));
  assert.equal(a.targets.container.tag, 'body');
});

test('picking does not click through to the page', async () => {
  const p = await fresh();
  await p.evaluate(() => { window.__clicks = 0; document.getElementById('save').addEventListener('click', () => window.__clicks++); });
  const [x, y] = await center(p, '#save');
  await pick(p, x, y, 'btn');
  assert.equal(await p.evaluate(() => window.__clicks), 0);
});

test('kind chips, undo and delete', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#c1');
  await pin(p, x, y, 'one');
  await pin(p, x + 300, y, 'two');
  await p.keyboard.press('v');
  await p.keyboard.press('Control+z');
  let r = await report(p);
  assert.deepEqual(r.annotations.map((a) => a.comment), ['one']);
  await clickUi(p, '.mk'); // reopen the editor of mark 1
  await clickUi(p, '.chip', 'Question');
  r = await report(p);
  assert.equal(r.annotations[0].kind, 'question');
  await clickUi(p, '.btn.ghost', 'Delete');
  assert.equal((await report(p)).annotations.length, 0);
});

test('marks survive a reload and keep their numbers', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#c1');
  await pin(p, x, y, 'a'); await pin(p, x + 250, y, 'b');
  await p.reload(); await open(p);
  const r = await report(p);
  assert.deepEqual(r.annotations.map((a) => [a.n, a.comment]), [[1, 'a'], [2, 'b']]);
  assert.equal(await p.evaluate(() => document.querySelector('barnacle-feedback').shadowRoot.querySelectorAll('.mk').length), 2);
});

test('redacted fields never reach the report', async () => {
  const p = await fresh();
  const [x, y] = await center(p, 'input[type=password]');
  await pin(p, x, y, 'needs a show toggle');
  const out = await send(p);
  assert.equal(out.ok, true);
  const pw = out.report.annotations[0].targets.primary;
  assert.equal(pw.text, '[redacted]'); assert.equal(pw.state.value, '[redacted]');
  assert.ok(!pw.attributes.value);
  assert.ok(!JSON.stringify(out.report).includes('hunter2'));
  assert.ok(!out.dom.includes('hunter2'));
});

test('console, errors, network and breadcrumbs are recorded', async () => {
  const p = await fresh();
  await p.evaluate(async () => {
    console.warn('careful', { a: 1 }); console.error(new Error('boom'));
    setTimeout(() => { throw new Error('uncaught one'); });
    await fetch('/api/missing?token=abc&x=1');
    await fetch('/api/ok');
    const x = new XMLHttpRequest(); x.open('GET', '/api/nope'); x.send(); await new Promise((r) => x.addEventListener('loadend', r));
    const img = new Image(); img.src = '/nope.png'; document.body.append(img); await new Promise((r) => img.addEventListener('error', r));
    Promise.reject(new Error('rejected'));
  });
  await p.keyboard.press('v'); // browse: let clicks through to the page
  await p.click('#save');
  await p.waitForFunction(() => Barnacle.report().errors.length >= 3);
  const r = await report(p);
  assert.deepEqual(r.console.map((c) => c.level), ['warn', 'error']);
  assert.match(r.console[0].message, /careful \{a: 1\}/);
  assert.deepEqual(r.errors.map((x) => x.type).sort(), ['error', 'resource', 'unhandledrejection']);
  const net = Object.fromEntries(r.network.map((n) => [new URL(n.url).pathname, n]));
  assert.equal(net['/api/missing'].status, 404); assert.equal(net['/api/missing'].ok, false);
  assert.ok(net['/api/missing'].url.includes('token=%5Bredacted%5D') && net['/api/missing'].url.includes('x=1'));
  assert.equal(net['/api/ok'].ok, true);
  assert.equal(net['/api/nope'].type, 'xhr');
  assert.deepEqual(r.breadcrumbs.map((b) => [b.type, b.selector]), [['click', '#save']]);
  await p.waitForFunction(() => Barnacle.report().network.find((n) => n.status === 404 && n.body));
});

test('pick mode: no hover highlight while a comment is open or over our own UI; a page click only saves the comment', async () => {
  const p = await fresh();
  await p.evaluate(() => { window.__clicks = 0; document.addEventListener('click', () => window.__clicks++); });
  const hover = () => p.evaluate(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display);
  const editor = () => p.evaluate(() => !!document.querySelector('barnacle-feedback').shadowRoot.querySelector('.editor'));
  const [x, y] = await center(p, '#c1');
  const cards = await p.locator('.cards').boundingBox();
  await p.keyboard.press('e'); await p.mouse.move(x, y);
  await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
  await p.mouse.click(x, y);
  assert.equal(await editor(), true);
  assert.equal(await hover(), 'none', 'picking hides the highlight');
  // moving across the container's padding must not highlight the parent
  await p.mouse.move(cards.x + 4, cards.y + 4, { steps: 5 });
  await p.mouse.move(x + 20, y + 10, { steps: 5 });
  assert.equal(await hover(), 'none');
  // arrow keys must not act on a stale highlight
  await p.keyboard.press('Escape'); // cancels the empty new mark and closes the editor
  assert.equal(await editor(), false);
  // restored once the editor is gone
  await p.mouse.move(x, y + 1); await p.mouse.move(x + 2, y + 3);
  await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
  // over our own toolbar: hidden
  const bar = await p.evaluate(() => { const r = document.querySelector('barnacle-feedback').shadowRoot.querySelector('.bar').getBoundingClientRect(); return [r.left + 5, r.top + r.height / 2]; });
  await p.mouse.move(...bar, { steps: 4 });
  assert.equal(await hover(), 'none');
  await p.keyboard.press('ArrowUp');
  assert.equal(await hover(), 'none');
  // second pick: a click on the page while the editor is open saves it and is swallowed
  await p.mouse.move(x, y); await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
  await p.mouse.click(x, y);
  await p.keyboard.type('first');
  const [x3, y3] = await center(p, '#c3');
  await p.mouse.click(x3, y3);
  assert.equal(await editor(), false, 'editor closed by the click');
  const r = await report(p);
  assert.deepEqual(r.annotations.map((a) => [a.comment, a.targets.primary.selector]), [['first', '#c1']], 'no new pick');
  assert.equal(await p.evaluate(() => window.__clicks), 0, 'the page saw no click');
  assert.equal(await hover(), 'none');
  // and picking works again afterwards
  await p.mouse.move(x3, y3, { steps: 3 });
  await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
});
