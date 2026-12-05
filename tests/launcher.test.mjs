// The launcher tab: where it sits, opening, dragging, and moving out of the page's way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env } from './helpers.mjs';

const e = env();
const tabRect = (p) => p.evaluate(() => { const r = document.querySelector('barnacle-feedback').shadowRoot.querySelector('.launch').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; });
const ready = async (p) => { await p.waitForFunction(() => document.querySelector('barnacle-feedback')?.shadowRoot.querySelector('.launch')); return tabRect(p); };
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const isOpen = (p) => p.evaluate(() => !!document.querySelector('barnacle-feedback').shadowRoot.querySelector('.bar'));
const addButton = (p, style) => p.evaluate((style) => {
  const b = document.createElement('button'); b.id = 'under'; b.textContent = 'Deploy';
  Object.assign(b.style, { position: 'fixed', ...style });
  document.body.append(b);
  dispatchEvent(new Event('resize'));
}, style);
const box = async (p, sel) => { const b = await p.locator(sel).boundingBox(); return { left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height }; };

test('sits on the right edge, clear of the bottom-right corner, and opens on click', async () => {
  const p = await e.page('/fixtures/basic.html');
  const r = await ready(p);
  const vw = await p.evaluate(() => document.documentElement.clientWidth);
  assert.ok(Math.abs(r.right - vw) <= 1, `flush with the edge: ${r.right} vs ${vw}`);
  assert.ok(r.width < 40, 'slim');
  assert.ok(r.bottom < 800 - 120, 'out of the corner');
  await p.mouse.click(r.left + r.width / 2, r.top + r.height / 2);
  assert.ok(await isOpen(p));
});

test('moves aside when the page puts a button under it, and back when it goes', async () => {
  const p = await e.page('/fixtures/basic.html');
  const r = await ready(p);
  await addButton(p, { right: '0', top: r.top - 20 + 'px', width: '160px', height: r.height + 40 + 'px' });
  await p.waitForTimeout(400);
  assert.ok(!overlaps(await tabRect(p), await box(p, '#under')), 'not over the button');
  await p.evaluate(() => document.getElementById('under').remove());
  await p.waitForTimeout(1800); // the periodic check
  assert.equal(Math.round((await tabRect(p)).top), Math.round(r.top));
});

test('a short button between the ends of the tab still counts', async () => {
  const p = await e.page('/fixtures/basic.html');
  const r = await ready(p);
  await addButton(p, { right: '0', top: Math.round(r.top + r.height / 2 - 5) + 'px', width: '60px', height: '14px', padding: '0' });
  await p.waitForTimeout(400);
  assert.ok(!overlaps(await tabRect(p), await box(p, '#under')), 'not over the button');
});

test('drags to the left edge, remembers it, and a drag does not open the toolbar', async () => {
  const p = await e.page('/fixtures/basic.html');
  const r = await ready(p);
  await p.mouse.move(r.left + r.width / 2, r.top + r.height / 2); await p.mouse.down();
  await p.mouse.move(200, 300, { steps: 6 }); await p.mouse.up();
  assert.equal(await isOpen(p), false);
  const l = await tabRect(p);
  assert.ok(l.left <= 3, `on the left edge: ${l.left}`); // 2px hover nudge
  await p.reload();
  const again = await ready(p);
  assert.ok(again.left <= 3);
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('barnacle:tab')));
  assert.equal(saved.side, 'left'); assert.equal(saved.y, 0.375); // where it was dropped; it may still step aside from the form there
});

test('opens from the keyboard', async () => {
  const p = await e.page('/fixtures/basic.html');
  await ready(p);
  await p.evaluate(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.launch').focus());
  await p.keyboard.press('Enter');
  assert.ok(await isOpen(p));
});
