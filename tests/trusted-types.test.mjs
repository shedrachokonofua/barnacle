// With Trusted Types enforced the toolbar must still work (html2canvas can't, so the screenshot fails but the report goes out).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, draw, send, shadow } from './helpers.mjs';

const e = env();

test('toolbar, marks and send work under require-trusted-types-for', async () => {
  const p = await e.page('/fixtures/basic.html', {
    route: (p) => p.route('**/fixtures/basic.html', async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': "require-trusted-types-for 'script'; trusted-types barnacle" } });
    }),
  });
  await open(p);
  const root = await shadow(p);
  assert.ok(await root.evaluate((rt) => rt.querySelectorAll('svg').length) > 5, 'icons rendered');
  await draw(p, 'b', [100, 300], [300, 450], 'tt');
  const out = await send(p, { screenshot: 'dom' });
  assert.equal(out.ok, true);
  assert.equal(out.report.annotations.length, 1);
  assert.ok(out.report.screenshot.error, 'html2canvas is blocked by Trusted Types: ' + JSON.stringify(out.report.screenshot));
  assert.deepEqual(p.errors, []);
});
