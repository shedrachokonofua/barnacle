// The notes field lives in the panel, which is rebuilt on every render: focus and caret must survive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, clickUi, shadow } from './helpers.mjs';

const e = env();

test('notes keep focus and caret across a re-render, and typing in them does not switch tools', async () => {
  const p = await e.page('/fixtures/basic.html');
  await open(p);
  await clickUi(p, '.bar button', 'Items & send');
  const root = await shadow(p);
  await root.evaluate((rt) => rt.querySelector('.notes').focus());
  await p.keyboard.type('abcdef');
  await root.evaluate((rt) => rt.querySelector('.notes').setSelectionRange(3, 3));
  await p.evaluate(() => Barnacle.init({})); // re-renders the whole chrome
  await p.keyboard.type('X'); // no refocusing: the field must still have focus and the caret
  assert.equal(await p.evaluate(() => Barnacle.report().notes), 'abcXdef');
  await clickUi(p, '.dot'); // so does a click on a color
  await root.evaluate((rt) => rt.querySelector('.notes').focus());
  await p.keyboard.type('!');
  assert.match(await p.evaluate(() => Barnacle.report().notes), /!/);
  const tool = await root.evaluate((rt) => rt.querySelector('.bar button.on').title);
  assert.match(tool, /Box/, 'typing "b" or "a" in notes must not pick a tool');
});
