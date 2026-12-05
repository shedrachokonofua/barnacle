// Optional turmeric integration and trace ids on network entries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, pin, center, send, report } from './helpers.mjs';

const e = env();
const TRACE = '0af7651916cd43dd8448eb211c80319c';
const withMark = async (query = '') => {
  const p = await e.page('/fixtures/turmeric.html' + query);
  await open(p);
  await pin(p, ...(await center(p, '#b')), 'hello');
  return p;
};

test('report.turmeric, the Replay line and the feedback_submitted event', async () => {
  const p = await withMark();
  const out = await send(p, { turmericUrl: 'https://turmeric.example.com/' });
  assert.equal(out.ok, true);
  assert.deepEqual(out.report.turmeric, { sessionId: 'sess-123', distinctId: 'user-9', url: 'https://turmeric.example.com/app/sessions/sess-123' });
  assert.match(out.markdown, /\nReplay: https:\/\/turmeric\.example\.com\/app\/sessions\/sess-123\n/);
  const [c, ...rest] = await p.evaluate(() => window.__captured);
  assert.equal(rest.length, 0);
  assert.deepEqual(c, { event: 'feedback_submitted', props: { reportId: out.report.id, marks: 1, kinds: ['bug'], url: out.report.page.url } });
});

test('without turmericUrl there is no link, only the session id', async () => {
  const p = await withMark();
  const out = await send(p);
  assert.deepEqual(out.report.turmeric, { sessionId: 'sess-123', distinctId: 'user-9' });
  assert.match(out.markdown, /\nReplay: turmeric session sess-123\n/);
});

test('without turmeric nothing is added', async () => {
  const p = await withMark('?none');
  const out = await send(p, { turmericUrl: 'https://t.example.com' });
  assert.ok(!('turmeric' in out.report));
  assert.doesNotMatch(out.markdown, /Replay:/);
});

test('send waits briefly for turmeric.ready when the instance is not there yet', async () => {
  const p = await withMark('?late');
  const out = await send(p);
  assert.equal(out.report.turmeric.sessionId, 'sess-123');
});

test('a throwing capture() never breaks sending; a failed send does not capture', async () => {
  let p = await withMark('?throws');
  let out = await send(p);
  assert.equal(out.ok, true);
  p = await withMark();
  const r = await p.evaluate(async () => { Barnacle.init({ screenshot: 'off', destinations: [() => { throw new Error('down'); }] }); return (await Barnacle.send()).ok; });
  assert.equal(r, false);
  assert.deepEqual(await p.evaluate(() => window.__captured), []);
});

test('trace ids come from fetch (every header form, Request) and XHR', async () => {
  const p = await e.page('/fixtures/turmeric.html');
  await p.evaluate(async () => {
    const own = (n) => `00-${String(n).repeat(32)}-${'b'.repeat(16)}-01`;
    await fetch('/api/ok?a'); // added by the wrapper outside barnacle
    await fetch('/api/untraced?obj', { headers: { TraceParent: own(1) } });
    await fetch('/api/untraced?arr', { headers: [['traceparent', own(2)]] });
    await fetch('/api/untraced?hdr', { headers: new Headers({ traceparent: own(3) }) });
    await fetch(new Request('/api/untraced?req', { headers: { traceparent: own(4) } }));
    await fetch('/api/untraced?bad', { headers: { traceparent: 'nonsense' } });
    await fetch('/api/untraced?plain');
    const x = new XMLHttpRequest(); x.open('GET', '/api/ok?xhr'); x.send(); await new Promise((r) => x.addEventListener('loadend', r));
  });
  const net = Object.fromEntries((await report(p)).network.map((n) => [new URL(n.url).search, n.traceId]));
  assert.deepEqual(net, { '?a': TRACE, '?obj': '1'.repeat(32), '?arr': '2'.repeat(32), '?hdr': '3'.repeat(32), '?req': '4'.repeat(32), '?bad': undefined, '?plain': undefined, '?xhr': TRACE });
});

test('failed requests in the summary carry their trace id', async () => {
  const p = await withMark();
  await p.evaluate(() => fetch('/api/missing'));
  const out = await send(p);
  assert.match(out.markdown, new RegExp(`GET http://127.0.0.1:\\d+/api/missing → 404 \\(trace ${TRACE}\\)`));
});
