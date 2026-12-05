// Every destination type, the screenshot pipeline and retry behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { env, open, draw, pin, center, send, validate } from './helpers.mjs';

const e = env();
const withMark = async (opts) => {
  const p = await e.page('/fixtures/basic.html', opts);
  await open(p);
  const [x, y] = await center(p, '#c2');
  await pin(p, x, y, 'a note');
  return p;
};

test('function destination gets the report plus screenshot, mark crops, dom and markdown', async () => {
  const p = await withMark();
  const out = await send(p, { screenshot: 'dom' });
  assert.equal(out.ok, true);
  assert.deepEqual(out.results, [{ ok: true, msg: 'handled' }]);
  const r = out.report;
  assert.equal(r.screenshot.mode, 'dom');
  assert.ok(r.screenshot.width >= 1280 && r.screenshot.height >= 800 && r.screenshot.scale > 0, JSON.stringify(r.screenshot));
  assert.ok(out.screenshotBytes > 1000);
  assert.deepEqual(out.marks, ['mark-1.png']);
  assert.equal(r.annotations[0].mark, 'mark-1.png');
  assert.equal(r.dom.bytes, out.dom.length);
  assert.match(out.markdown, /^# Feedback: Fixture page/);
  assert.match(out.markdown, /## 1\. Bug \(pin\)\na note\n- Target: `#c2` "Two"/);
  assert.ok(out.dom.startsWith('<!DOCTYPE html>') && out.dom.includes('<base href="http://127.0.0.1'));
  // sending clears the draft
  assert.equal(await p.evaluate(() => Barnacle.report().annotations.length), 0);
});

test('a failing screenshot does not stop the report', async () => {
  const p = await withMark();
  const out = await send(p, { screenshot: 'dom', html2canvasUrl: '/vendor/missing.js' });
  assert.equal(out.ok, true);
  assert.match(out.report.screenshot.error, /could not load/);
  assert.equal(out.report.annotations[0].mark, null);
});

test('webhook posts the report with markdown and attachments', async () => {
  const p = await withMark();
  const before = e.server.posts.length;
  const r = await p.evaluate(async (hook) => {
    Barnacle.init({ screenshot: 'dom', destinations: [{ type: 'webhook', url: hook, headers: { 'x-test': '1' } }] });
    const x = await Barnacle.send(); return { ok: x.ok, msg: x.results[0].msg };
  }, e.origin + '/hook');
  assert.deepEqual(r, { ok: true, msg: 'delivered' });
  const post = e.server.posts.at(-1);
  assert.equal(e.server.posts.length, before + 1);
  const body = JSON.parse(post.body);
  validate((({ markdown, attachments, ...rep }) => rep)(body), 'webhook body');
  assert.match(body.markdown, /## 1\./);
  assert.match(body.attachments.screenshot, /^data:image\/png;base64,/);
  assert.equal(body.attachments.marks[0].name, 'mark-1.png');
  assert.ok(body.attachments.dom.includes('<html'));
});

test('pop destination posts multipart form data to a same-origin form', async () => {
  const p = await withMark();
  const r = await p.evaluate(async (url) => { Barnacle.init({ screenshot: 'off', destinations: [{ type: 'pop', url }] }); const x = await Barnacle.send(); return x.results[0]; }, '/feedback');
  assert.equal(r.msg, 'stored');
  const post = e.server.posts.at(-1);
  assert.match(post.type, /^multipart\/form-data/);
  const text = post.body.toString('latin1');
  for (const name of ['summary', 'url', 'title', 'count', 'report', 'dom']) assert.ok(text.includes(`name="${name}"`), name);
  assert.ok(text.includes('filename="report.json"'));
});

test('download saves a JSON file with attachments embedded', async () => {
  const p = await withMark();
  const [dl] = await Promise.all([
    p.waitForEvent('download'),
    p.evaluate(() => { Barnacle.init({ screenshot: 'off', destinations: [{ type: 'download' }] }); Barnacle.send(); }),
  ]);
  assert.match(dl.suggestedFilename(), /^feedback-.*\.json$/);
  const body = JSON.parse(await readFile(await dl.path(), 'utf8'));
  validate((({ markdown, attachments, ...rep }) => rep)(body), 'download body');
  assert.ok(body.markdown && 'attachments' in body);
});

test('clipboard copies the markdown and a report without console and network', async () => {
  const p = await withMark({ permissions: ['clipboard-read', 'clipboard-write'] });
  const r = await p.evaluate(async () => { Barnacle.init({ screenshot: 'off', destinations: [{ type: 'clipboard' }] }); const x = await Barnacle.send(); return x.results[0]; });
  assert.deepEqual(r, { d: { type: 'clipboard' }, ok: true, msg: 'copied' });
  const text = await p.evaluate(() => navigator.clipboard.readText());
  assert.match(text, /^# Feedback: /);
  const json = JSON.parse(text.slice(text.indexOf('```json\n') + 8, text.lastIndexOf('\n```')));
  assert.ok(!('console' in json) && !('network' in json) && json.annotations.length === 1);
});

test('a failed destination keeps the marks; a retry skips destinations that already succeeded', async () => {
  const p = await withMark();
  const res = await p.evaluate(async () => {
    window.__calls = { a: 0, b: 0 };
    Barnacle.init({ screenshot: 'off', destinations: [{ type: 'function', label: 'a', fn: () => { window.__calls.a++; } }, { type: 'function', label: 'b', fn: () => { if (window.__calls.b++ === 0) throw new Error('down'); } }, { type: 'nope' }] });
    const first = await Barnacle.send();
    const kept = Barnacle.report().annotations.length;
    Barnacle.init({ destinations: [{ type: 'function', label: 'a', fn: () => { window.__calls.a++; } }, { type: 'function', label: 'b', fn: () => { if (window.__calls.b++ === 0) throw new Error('down'); } }] });
    const second = await Barnacle.send();
    return { first: first.results.map((x) => [x.ok, x.msg]), kept, second: second.results.map((x) => [x.ok, x.msg]), calls: window.__calls, left: Barnacle.report().annotations.length };
  });
  assert.deepEqual(res.first, [[true, 'handled'], [false, 'down'], [false, 'unknown destination type "nope"']]);
  assert.equal(res.kept, 1);
  assert.deepEqual(res.second, [[true, 'already sent'], [true, 'handled']]);
  assert.deepEqual(res.calls, { a: 1, b: 2 });
  assert.equal(res.left, 0);
});

test('send() with nothing to say still resolves, onSend is called', async () => {
  const p = await e.page('/fixtures/basic.html');
  const r = await p.evaluate(async () => {
    let seen; Barnacle.init({ screenshot: 'off', destinations: [() => {}], onSend: (rep, results) => { seen = [rep.schema, results.length]; } });
    const x = await Barnacle.send(); return { ok: x.ok, seen };
  });
  assert.deepEqual(r, { ok: true, seen: [1, 1] });
});
