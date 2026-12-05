// Log channels: CSP violations, INP, WebSockets, beacons, and collapsing of repeated entries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, pin, center, send, report } from './helpers.mjs';

const e = env();

test('identical consecutive console and error entries collapse into one with a count', async () => {
  const p = await e.page('/fixtures/basic.html');
  await p.evaluate(async () => {
    for (let i = 0; i < 3; i++) console.error('same', { a: 1 });
    console.log('other'); console.error('same', { a: 1 });
    console.warn('w'); console.warn('w');
    const thrower = () => { throw new Error('again'); };
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(() => { r(); thrower(); }));
    await new Promise((r) => setTimeout(r, 10));
  });
  await p.waitForFunction(() => Barnacle.report().errors.length >= 1 && Barnacle.report().errors[0].count === 3);
  const out = await send(p);
  const c = out.report.console;
  assert.deepEqual(c.map((x) => [x.level, x.message, x.count]), [['error', 'same {a: 1}', 3], ['log', 'other', undefined], ['error', 'same {a: 1}', undefined], ['warn', 'w', 2]]);
  assert.ok(c[0].lastTime >= c[0].time && !('lastTime' in c[1]));
  assert.equal(out.report.errors.length, 1);
  assert.equal(out.report.errors[0].count, 3);
  assert.match(out.markdown, /3 errors · 4 console errors · 0 failed requests/);
  assert.match(out.markdown, /- error: Uncaught Error: again \(×3\)/);
});

test('CSP violations land in errors with type csp, enforced or report-only', async () => {
  const p = await e.page('/fixtures/basic.html', {
    route: (p) => p.route('**/fixtures/basic.html', async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': "img-src 'none'", 'content-security-policy-report-only': "connect-src 'none'" } });
    }),
  });
  await p.evaluate(async () => {
    const img = new Image(); img.src = '/pic.png?token=abc&x=1'; document.body.append(img); await new Promise((r) => img.addEventListener('error', r));
    await fetch('/api/ok');
  });
  await p.waitForFunction(() => Barnacle.report().errors.filter((x) => x.type === 'csp').length >= 2);
  const csp = (await report(p)).errors.filter((x) => x.type === 'csp');
  assert.equal(csp.length, 2, JSON.stringify(csp.map((c) => [c.message, c.count])));
  const [img, conn] = csp;
  assert.equal(img.directive, 'img-src'); assert.ok(!('count' in img));
  assert.ok(img.blocked.includes('/pic.png') && img.blocked.includes('%5Bredacted%5D') && img.blocked.includes('x=1'), img.blocked);
  assert.match(img.message, /^img-src blocked http/);
  assert.match(img.source ?? '', /basic\.html|^$/);
  assert.equal(conn.directive, 'connect-src'); assert.match(conn.message, /\(report-only\)$/);
});

test('slowest interaction is kept as performance.vitals.inp', async () => {
  const p = await e.page('/fixtures/basic.html');
  await p.evaluate(() => document.getElementById('save').addEventListener('click', () => { const t = performance.now(); while (performance.now() - t < 150); }));
  await p.click('#save');
  await p.waitForFunction(() => Barnacle.report().performance.vitals.inp >= 100);
  const v = (await report(p)).performance.vitals;
  assert.ok(v.inp >= 150 && v.inp < 1000, String(v.inp));
  assert.equal(v.inpTarget, '#save');
  assert.match(v.inpEvent, /^(click|pointerdown|pointerup|mousedown|mouseup)$/);
});

test('interactions with the barnacle UI do not count towards INP', async () => {
  const p = await e.page('/fixtures/basic.html');
  await open(p);
  await p.evaluate(() => { const o = new MutationObserver(() => { const t = performance.now(); while (performance.now() - t < 100); }); o.observe(document.querySelector('barnacle-feedback').shadowRoot, { subtree: true, childList: true }); });
  const tool = await p.evaluate(() => { const r = [...document.querySelector('barnacle-feedback').shadowRoot.querySelectorAll('.bar button')].find((b) => b.title.startsWith('Comment pin')).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await p.mouse.click(...tool); // each click re-renders the toolbar, and the observer above makes that take 100 ms
  await p.mouse.click(...tool);
  assert.equal((await report(p)).performance.vitals.inp, undefined);
});

test('WebSocket opens, closes and failures are recorded as network entries', async () => {
  const p = await e.page('/fixtures/basic.html');
  const ws = e.origin.replace('http', 'ws');
  await p.evaluate(async (ws) => {
    const wait = (s) => new Promise((r) => s.addEventListener('close', r));
    const a = new WebSocket(ws + '/ws?token=abc&room=1');
    await new Promise((r) => a.addEventListener('open', r)); a.close(); await wait(a);
    const b = new WebSocket(ws + '/ws/drop'); await wait(b);
    const c = new WebSocket('ws://127.0.0.1:1/'); await wait(c);
    class Sub extends WebSocket {} // subclasses and instanceof keep working
    const d = new Sub(ws + '/ws'); window.__sub = d instanceof WebSocket && d instanceof Sub;
    await new Promise((r) => d.addEventListener('open', r)); d.close(); await wait(d);
  }, ws);
  assert.equal(await p.evaluate(() => window.__sub), true);
  const net = (await report(p)).network.filter((n) => n.type === 'websocket');
  assert.equal(net.length, 4);
  const [a, b, c] = net;
  assert.deepEqual([a.method, a.state, a.status, a.closeCode, a.error], ['WS', 'closed', 101, 1000, undefined]);
  assert.match(a.url, /^ws:\/\/127\.0\.0\.1:\d+\/ws\?token=%5Bredacted%5D&room=1$/);
  assert.ok(a.duration >= 0);
  assert.deepEqual([b.state, b.status, b.closeCode, b.error], ['closed', 101, 1006, 'closed abnormally (1006)']);
  assert.deepEqual([c.state, c.status, c.closeCode], ['closed', undefined, 1006]);
  assert.equal(c.error, 'websocket error');
  const out = await send(p);
  assert.match(out.markdown, /2 failed requests/);
  assert.match(out.markdown, /- WS ws:\/\/127\.0\.0\.1:1\/ → websocket error/);
});

test('sendBeacon calls are recorded; captureNetwork: false turns all of it off', async () => {
  const p = await e.page('/fixtures/basic.html');
  const r = await p.evaluate(() => [navigator.sendBeacon('/api/beacon?token=abc&n=1', 'hello'), navigator.sendBeacon('/api/beacon', new Blob(['12345'])), navigator.sendBeacon('/api/beacon', 'x'.repeat(70000)), navigator.sendBeacon('/api/beacon')]);
  assert.deepEqual(r, [true, true, false, true]);
  const net = (await report(p)).network;
  assert.deepEqual(net.map((n) => [n.type, n.method, n.queued, n.size, n.error]), [['beacon', 'POST', true, 5, undefined], ['beacon', 'POST', true, 5, undefined], ['beacon', 'POST', false, 70000, 'not queued'], ['beacon', 'POST', true, undefined, undefined]]);
  assert.match(net[0].url, /\/api\/beacon\?token=%5Bredacted%5D&n=1$/);
  await p.evaluate(async (ws) => {
    Barnacle.init({ captureNetwork: false });
    navigator.sendBeacon('/api/beacon', 'z'); const s = new WebSocket(ws + '/ws'); await new Promise((r) => s.addEventListener('open', r)); s.close();
  }, e.origin.replace('http', 'ws'));
  assert.equal((await report(p)).network.length, 4);
});
