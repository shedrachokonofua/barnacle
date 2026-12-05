// dom.html: form state, redaction, open shadow roots as declarative shadow DOM, adopted stylesheets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, send, pin, center, pick } from './helpers.mjs';

const e = env();
const snap = async (p, opts) => (await send(p, opts)).dom;

test('snapshot keeps current form state and the script trimming, and blanks secrets', async () => {
  const p = await e.page('/fixtures/basic.html');
  await p.evaluate(() => {
    document.querySelector('[name=user]').value = 'grace';
    document.querySelector('[name=notes]').value = 'edited note';
    document.querySelector('[name=plan]').value = 'b';
    document.querySelector('[name=agree]').checked = true;
    const s = document.createElement('script'); s.textContent = '/*' + 'x'.repeat(600) + '*/'; document.body.append(s);
  });
  const dom = await snap(p);
  assert.match(dom, /<input name="user" value="grace">/);
  assert.match(dom, /<textarea name="notes">edited note<\/textarea>/);
  assert.match(dom, /<option value="b" selected="">B<\/option>/);
  assert.doesNotMatch(dom, /<option value="a" selected/);
  assert.match(dom, /name="agree" checked=""/);
  assert.match(dom, /inline script omitted \(\d+ chars\)/);
  assert.match(dom, /<base href="http:\/\/127\.0\.0\.1:\d+\/fixtures\/basic\.html">/);
  assert.doesNotMatch(dom, /barnacle-feedback/);
  // secrets: password (redact option), hidden, and name/id matching redactParams, in inputs and textareas
  for (const secret of ['hunter2', 'csrf-abc123', 'tok-999', 'tell-no-one']) assert.ok(!dom.includes(secret), secret + ' leaked');
  assert.match(dom, /<input type="hidden" name="csrf">/);
  assert.match(dom, /<input name="api_token">/);
  assert.match(dom, /<textarea id="auth_note"><\/textarea>/);
  assert.match(dom, /<input name="city" value="London">/);
});

test('redactParams controls which fields are blanked', async () => {
  const p = await e.page('/fixtures/basic.html');
  const dom = await snap(p, { redactParams: 'city' });
  assert.ok(!dom.includes('London'));
  assert.ok(dom.includes('tok-999'), 'api_token no longer matches');
  assert.ok(!dom.includes('csrf-abc123'), 'hidden inputs are always blanked');
});

test('element descriptions blank the same fields', async () => {
  const p = await e.page('/fixtures/basic.html');
  await open(p);
  await pick(p, ...(await center(p, '[name=api_token]')), 'token field');
  const form = await p.locator('#f').boundingBox();
  await pin(p, form.x + form.width - 4, form.y + 4, 'form'); // lands on the form itself: its html contains every field
  const out = await send(p);
  const [tok, f] = out.report.annotations.map((a) => a.targets.primary);
  assert.equal(tok.tag, 'input');
  assert.equal(tok.text, '[redacted]'); assert.equal(tok.state.value, '[redacted]');
  assert.ok(!('value' in tok.attributes) && tok.attributes.name === 'api_token');
  assert.match(tok.html, /^<input name="api_token">$/);
  assert.equal(f.selector, '#f');
  assert.doesNotMatch(f.html, /csrf-abc123|tok-999|hunter2|tell-no-one/);
  assert.match(f.html, /value="London"/);
  assert.ok(!JSON.stringify(out.report).match(/csrf-abc123|tok-999|hunter2|tell-no-one/));
});

test('open shadow roots are kept as declarative shadow DOM, with redaction, state and adopted styles', async () => {
  const p = await e.page('/fixtures/shadow.html');
  await p.evaluate(() => { document.getElementById('host').shadowRoot.querySelector('.in').value = 'Rome'; });
  const dom = await snap(p);
  assert.match(dom, /<x-card id="host"><template shadowrootmode="open"[^>]*>/);
  assert.match(dom, /<button id="deep" data-testid="deep-btn">Deep button<\/button>/);
  assert.match(dom, /class="in" name="city" value="Rome"/);
  assert.doesNotMatch(dom, /shadow-secret-1|hidden-secret-2/);
  assert.match(dom, /name="api_token"/);
  // adopted sheets: the document's in <head>, the shadow root's inside the template
  assert.match(dom, /<style data-barnacle-adopted="">\.doc-adopted \{ color: rgb\(1, 2, 3\); \}<\/style>/);
  assert.match(dom, /<style data-barnacle-adopted="">\.in \{ border: 3px solid rgb\(4, 5, 6\); \}<\/style><\/template>/);
  assert.ok(dom.indexOf('rgb(1, 2, 3)') < dom.indexOf('<body'), 'document sheets go in the head');
  // CSSOM-only rules still get inlined
  assert.match(dom, /\.from-cssom \{ color: rgb\(7, 8, 9\); \}/);
  // the live page is untouched
  assert.equal(await p.evaluate(() => document.getElementById('host').shadowRoot.querySelectorAll('input').length), 3);
});

test('the snapshot renders: shadow content comes back as a shadow root', async () => {
  const p = await e.page('/fixtures/shadow.html');
  const dom = await snap(p);
  const ctx = await e.browser.newContext({ javaScriptEnabled: false }); // scripts would re-attach the shadow root
  const q = await ctx.newPage();
  await q.route('**/*', (r) => r.abort()); // no subresources
  await q.setContent(dom, { waitUntil: 'domcontentloaded' });
  const got = await q.evaluate(() => { const sr = document.getElementById('host').shadowRoot; return sr && [sr.querySelector('#deep').textContent, sr.adoptedStyleSheets.length, sr.querySelectorAll('style').length]; });
  assert.deepEqual(got, ['Deep button', 0, 1]);
});
