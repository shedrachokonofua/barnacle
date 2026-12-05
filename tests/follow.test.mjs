// Marks stay on their element when it moves without the page: sticky bars, scrolled containers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, pin, pick, center, report } from './helpers.mjs';

const e = env();
const fresh = async () => { const p = await e.page('/fixtures/sticky.html'); await open(p); return p; };
// Viewport position of mark n's badge (its center is the mark's anchor).
const badge = (p, n) => p.evaluate((n) => {
  const r = document.querySelector('barnacle-feedback').shadowRoot.querySelectorAll('.mk')[n - 1].getBoundingClientRect();
  return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
}, n);
const corner = (p, sel) => p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }, sel);
const settle = (p) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const near = (a, b, what) => assert.ok(Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1, `${what}: ${a} vs ${b}`);

test('a mark on a sticky sidebar stays on it when the page scrolls', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#n2');
  await pick(p, x, y, 'sidebar item');
  await p.evaluate(() => scrollTo(0, 900)); await settle(p);
  near(await badge(p, 1), await corner(p, '#n2'), 'after scroll');
  await p.evaluate(() => scrollTo(0, 0)); await settle(p);
  near(await badge(p, 1), await corner(p, '#n2'), 'back at the top');
  const r = await report(p);
  assert.equal(r.annotations[0].targets.primary.selector, '#n2');
});

test('a mark inside a scrolled container follows the container', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#r2');
  await pin(p, x, y, 'row');
  const before = await badge(p, 1);
  await p.evaluate(() => { document.getElementById('box').scrollTop = 60; }); await settle(p);
  const after = await badge(p, 1);
  near(after, [before[0], before[1] - 60], 'after container scroll');
});

test('a mark on ordinary content scrolls with the page', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#title');
  await pick(p, x, y, 'heading');
  await p.evaluate(() => scrollTo(0, 300)); await settle(p);
  near(await badge(p, 1), await corner(p, '#title'), 'after scroll');
});

test('the editor moves with a sticky mark while it is open', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#n1');
  await p.keyboard.press('e'); await p.mouse.move(x, y);
  await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
  await p.mouse.click(x, y); await p.keyboard.type('half a comm');
  await p.evaluate(() => scrollTo(0, 500)); await settle(p);
  const ed = await p.evaluate(() => { const r = document.querySelector('barnacle-feedback').shadowRoot.querySelector('.editor').getBoundingClientRect(); return r.top; });
  const [, ny] = await corner(p, '#n1');
  assert.ok(ed > ny && ed < ny + 120, `editor at ${ed}, item at ${ny}`);
  await p.keyboard.type('ent'); // focus survived the scroll
  await p.keyboard.press('Control+Enter');
  assert.equal((await report(p)).annotations[0].comment, 'half a comment');
});

test('after a reload, an element mark finds its element again', async () => {
  const p = await fresh();
  const [x, y] = await center(p, '#n2');
  await pick(p, x, y, 'sidebar item');
  await p.evaluate(() => scrollTo(0, 700));
  await p.reload(); await p.waitForFunction(() => document.querySelector('barnacle-feedback')?.shadowRoot.querySelector('.mk'));
  await p.evaluate(() => scrollTo(0, 1200)); await settle(p);
  near(await badge(p, 1), await corner(p, '#n2'), 'after reload and scroll');
});
