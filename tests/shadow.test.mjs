// Page shadow DOM: picking, selectors and keyboard handling inside open shadow roots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, pick, pin, center, report, inUi } from './helpers.mjs';

const e = env();

test('picking and pins resolve into open shadow roots', async () => {
  const p = await e.page('/fixtures/shadow.html');
  await open(p);
  const [x, y] = [70, 320]; // over the "Deep button" inside <x-card>
  await pick(p, x, y, 'shadow pick');
  await pin(p, x, y, 'shadow pin');
  const r = await report(p);
  for (const a of r.annotations) {
    assert.equal(a.targets.primary.selector, '#host >>> #deep');
    assert.equal(a.targets.primary.text, 'Deep button');
  }
});

test('typing in a page input inside shadow DOM does not trigger tool hotkeys', async () => {
  const p = await e.page('/fixtures/shadow.html');
  await open(p);
  await p.keyboard.press('v');
  await p.evaluate(() => document.getElementById('host').shadowRoot.querySelector('.in').focus());
  await p.keyboard.type('bea');
  assert.equal(await p.evaluate(() => document.getElementById('host').shadowRoot.querySelector('.in').value), 'beaParis');
  const on = await p.evaluate(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.bar button.on').title);
  assert.match(on, /Browse/);
});
