// Toolbar: drag, edge docking, persistence, clamping and panel placement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, inUi, open, clickUi } from './helpers.mjs';

const e = env();
const fresh = async (opts) => { const p = await e.page('/fixtures/basic.html', opts); await open(p); return p; };
const grip = async (p) => { const g = await inUi(p, '.grip'); return [g.x + g.w / 2, g.y + g.h / 2]; };
async function drag(p, x, y) {
  const [gx, gy] = await grip(p);
  await p.mouse.move(gx, gy); await p.mouse.down(); await p.mouse.move(x, y, { steps: 10 }); await p.mouse.up();
}

test('starts centered at the bottom; dragging moves it and the move survives a reload', async () => {
  const p = await fresh();
  const start = await inUi(p, '.bar');
  assert.ok(Math.abs(start.x + start.w / 2 - 640) <= 1, 'centered');
  assert.ok(start.y + start.h > 800 - 30, 'at the bottom');
  await drag(p, 60, 40);
  const moved = await inUi(p, '.bar');
  assert.ok(moved.x < 100 && moved.y < 80 && !moved.v, JSON.stringify(moved));
  await p.reload(); await open(p);
  assert.deepEqual(await inUi(p, '.bar'), moved);
  await p.keyboard.press('e'); // a re-render keeps the position
  assert.deepEqual(await inUi(p, '.bar'), moved);
  assert.equal(await p.evaluate(() => Barnacle.report().annotations.length), 0, 'dragging draws nothing');
});

test('is clamped to the viewport, also after the window shrinks', async () => {
  const p = await fresh();
  await drag(p, 600, 400);
  await drag(p, 5000, 5000);
  const r = await inUi(p, '.bar');
  assert.ok(r.x + r.w <= 1280 && r.y + r.h <= 800, JSON.stringify(r));
  await p.setViewportSize({ width: 700, height: 500 });
  await p.waitForFunction(() => { const b = document.querySelector('barnacle-feedback').shadowRoot.querySelector('.bar').getBoundingClientRect(); return b.right <= 700 && b.bottom <= 500; });
});

test('docks to the left and right edges, turns vertical and stays after reload', async () => {
  const p = await fresh();
  await drag(p, 20, 300);
  let r = await inUi(p, '.bar');
  assert.ok(r.v && r.x < 20, JSON.stringify(r));
  await p.reload(); await open(p);
  r = await inUi(p, '.bar');
  assert.ok(r.v && r.x < 20, 'left dock persisted');
  await drag(p, 1270, 200);
  r = await inUi(p, '.bar');
  assert.ok(r.v && r.x + r.w > 1280 - 20, JSON.stringify(r));
  await clickUi(p, '.bar button', 'Items & send');
  const panel = await inUi(p, '.panel');
  assert.ok(panel.x + panel.w < r.x, 'panel opens on the side away from the toolbar');
  await drag(p, 600, 400);
  r = await inUi(p, '.bar');
  assert.ok(!r.v, 'dragging away from the edge makes it horizontal again');
});

test('double-clicking the grip resets the position', async () => {
  const p = await fresh();
  await drag(p, 60, 40);
  const [gx, gy] = await grip(p);
  await p.mouse.dblclick(gx, gy);
  const r = await inUi(p, '.bar');
  assert.ok(Math.abs(r.x + r.w / 2 - 640) <= 1 && r.y > 700, JSON.stringify(r));
  assert.equal(await p.evaluate(() => localStorage.getItem('barnacle:bar')), null);
});
