// page.state, matched CSS rules, report.context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, open, pin, center, send, report } from './helpers.mjs';

const e = env();
const withMark = async (path = '/fixtures/basic.html', opts) => {
  const p = await e.page(path, opts);
  await open(p);
  await pin(p, ...(await center(p, '#c2')), 'x');
  return p;
};

test('page.state: focus survives the overlay taking it, scroll containers, zoom, breakpoints', async () => {
  const p = await e.page('/fixtures/basic.html', { deviceScaleFactor: 2 });
  await open(p);
  await p.focus('#q');
  await p.evaluate(() => { document.getElementById('scroller').scrollTop = 120; });
  await pin(p, ...(await center(p, '#c2')), 'x'); // pressing on the overlay blurs the input
  assert.equal(await p.evaluate(() => document.activeElement === document.body), true);
  const st = (await send(p)).report.page.state;
  assert.equal(st.focused, '#q');
  assert.deepEqual(st.scrolled, [{ selector: '#scroller', x: 0, y: 120, max: { x: 0, y: 350 } }]);
  assert.deepEqual(st.zoom, { dpr: 2, scale: 1 });
  assert.deepEqual(st.breakpoints, { matched: ['(min-width: 600px)'], total: 3 });
  assert.ok(!('dialogs' in st) && !('selection' in st));
});

test('page.state: focus is dropped when the page itself was clicked elsewhere', async () => {
  const p = await e.page('/fixtures/basic.html');
  await open(p);
  await p.keyboard.press('v');
  await p.focus('#q');
  await p.mouse.click(5, 700); // plain page area: focus goes to the body
  const st = (await send(p)).report.page.state;
  assert.ok(!('focused' in st));
});

test('page.state: focus inside barnacle itself is never reported', async () => {
  const p = await e.page('/fixtures/basic.html');
  await open(p);
  await p.keyboard.press('v');
  await p.click('#q');
  await p.evaluate(() => { Barnacle.open(); });
  await p.evaluate(() => { const rt = document.querySelector('barnacle-feedback').shadowRoot; [...rt.querySelectorAll('.bar button')].find((b) => b.title === 'Items & send').click(); rt.querySelector('.notes').focus(); });
  assert.equal(await p.evaluate(() => document.activeElement.localName), 'barnacle-feedback');
  assert.equal((await send(p)).report.page.state.focused, '#q', 'falls back to the last focused page element');
  await p.mouse.click(5, 700);
  await p.evaluate(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.notes').focus());
  assert.ok(!('focused' in (await send(p)).report.page.state));
});

test('page.state: viewport width decides the matched breakpoints', async () => {
  const p = await e.page('/fixtures/basic.html', { viewport: { width: 800, height: 600 } });
  const st = (await send(p)).report.page.state;
  assert.deepEqual(st.breakpoints.matched, ['(min-width: 600px)', '(max-width: 900px)']);
});

test('page.state: selected text, redaction-aware', async () => {
  const p = await e.page('/fixtures/basic.html');
  const sel = (f) => p.evaluate(f);
  await sel(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('title')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  assert.equal((await send(p)).report.page.state.selection, 'Fixture');
  await sel(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('secret-para')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  assert.equal((await send(p)).report.page.state.selection, '[redacted]');
  await sel(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.cards')); r.setStartBefore(document.getElementById('title')); r.setEndAfter(document.getElementById('secret-para')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  assert.equal((await send(p)).report.page.state.selection, '[redacted]', 'a selection that merely touches a redacted element');
  // inside inputs
  await sel(() => { const i = document.querySelector('[name=city]'); i.focus(); i.setSelectionRange(1, 4); });
  assert.equal((await send(p)).report.page.state.selection, 'ond');
  await sel(() => { const i = document.querySelector('[name=pw]'); i.focus(); i.select(); });
  assert.equal((await send(p)).report.page.state.selection, '[redacted]');
  await sel(() => { const i = document.querySelector('[name=api_token]'); i.focus(); i.select(); });
  assert.equal((await send(p)).report.page.state.selection, '[redacted]');
  await sel(() => { const i = document.querySelector('[name=city]'); i.focus(); i.setSelectionRange(0, 300); });
  assert.equal((await send(p)).report.page.state.selection, 'London');
  await sel(() => { const t = document.createElement('p'); t.id = 'long'; t.textContent = 'y'.repeat(1000); document.body.prepend(t); document.activeElement.blur(); const r = document.createRange(); r.selectNodeContents(t); getSelection().removeAllRanges(); getSelection().addRange(r); });
  assert.match((await send(p)).report.page.state.selection, /^y{300}… \[\+700\]$/);
});

test('page.state: open dialogs, modals and popovers', async () => {
  const p = await e.page('/fixtures/basic.html');
  await p.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', `
      <dialog id="d1" aria-label="Confirm delete">hello</dialog><dialog id="d2">closed</dialog><dialog id="d3">non-modal</dialog>
      <div id="m1" aria-modal="true" role="dialog">modal</div><div id="m2" aria-modal="true" style="display:none">hidden</div>
      <div id="p1" popover>pop</div><div id="p2" popover>closed pop</div>`);
    document.getElementById('d1').showModal(); document.getElementById('d3').show(); document.getElementById('p1').showPopover();
  });
  const dialogs = (await send(p)).report.page.state.dialogs;
  assert.deepEqual(dialogs.map((d) => [d.selector, d.type, d.modal, d.name]), [['#d1', 'dialog', true, 'Confirm delete'], ['#d3', 'dialog', false, undefined], ['#m1', 'aria-modal', undefined, undefined], ['#p1', 'popover', undefined, undefined]]);
});

test('cssRules: matched same-origin rules in cascade order, conditions evaluated', async () => {
  const p = await e.page('/fixtures/basic.html');
  await open(p);
  // a cross-origin copy of the same stylesheet (localhost is another origin than 127.0.0.1) must not be listed
  await p.evaluate((href) => new Promise((r) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.onload = l.onerror = r; document.head.append(l); }), e.origin.replace('127.0.0.1', 'localhost') + '/fixtures/basic.css');
  const sheet = new URL('/fixtures/basic.css', e.origin).href;
  await pin(p, ...(await center(p, '#c1')), 'one');
  await pin(p, ...(await center(p, '#c2')), 'two');
  const [a, b] = (await send(p)).report.annotations.map((x) => x.targets.primary.cssRules);
  assert.deepEqual(a.map((r) => [r.selector, r.source, r.media, r.declarations]), [
    ['.card', sheet, undefined, 'border-radius: 4px;'],
    ['.card', 'inline', undefined, 'width: 200px; height: 100px; border: 1px solid rgb(153, 153, 153); padding: 8px; box-sizing: border-box;'],
    ['#c1', 'inline', undefined, 'color: rgb(10, 20, 30);'],
    ['.card', 'inline', '(min-width: 600px)', 'background: rgb(240, 240, 250);'],
  ]); // not (max-width: 900px), (min-width: 2000px) or print
  assert.deepEqual(b.map((r) => [r.selector, r.media]), [['.card', undefined], ['.card', undefined], ['.card', '(min-width: 600px)'], ['#c2', undefined]]);
  // Chrome versions order shorthand values differently ("rgb() solid 1px" vs "1px solid rgb()"): compare as a set.
  const outline = /outline: ([^;]+);/.exec(b.at(-1).declarations);
  assert.ok(outline, b.at(-1).declarations);
  assert.deepEqual(outline[1].split(/ (?![^(]*\))/).sort(), ['1px', 'rgb(1, 1, 1)', 'solid']);
});

test('cssRules: adopted and shadow-root stylesheets, capped at 30', async () => {
  const p = await e.page('/fixtures/shadow.html');
  await open(p);
  await p.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('.in { color: rgb(1, 2, 3); }'); document.getElementById('host').shadowRoot.adoptedStyleSheets.push(s); });
  await p.keyboard.press('e');
  await p.mouse.move(60, 330);
  const sh = await p.evaluate(() => document.getElementById('host').shadowRoot.querySelector('.in').getBoundingClientRect().toJSON());
  await p.mouse.move(sh.x + 5, sh.y + 5); await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
  await p.mouse.click(sh.x + 5, sh.y + 5); await p.keyboard.type('in'); await p.keyboard.press('Control+Enter');
  const rules = (await report(p)).annotations[0].targets.primary.cssRules;
  assert.deepEqual(rules.map((r) => [r.selector, r.source]), [['.in', 'inline'], ['.in', 'inline']]);
  assert.match(rules[0].declarations, /border: 3px solid/); // the document's adopted sheet is not consulted for shadow content, but the shadow root's own is
  // many matching rules: only the last 30 are kept
  const q = await e.page('/fixtures/basic.html');
  await q.evaluate(() => { const st = document.createElement('style'); st.textContent = Array.from({ length: 80 }, (_, i) => `#c1 { --r${i}: ${i}; }`).join('\n'); document.head.append(st); });
  await open(q); await pin(q, ...(await center(q, '#c1')), 'x');
  const many = (await report(q)).annotations[0].targets.primary.cssRules;
  assert.equal(many.length, 30);
  assert.equal(many.at(-1).declarations, '--r79: 79;');
});

test('context option: object, function, circular, big', async () => {
  const p = await e.page('/fixtures/basic.html');
  assert.ok(!('context' in (await report(p))));
  let r = (await send(p, { context: { build: 'abc', flags: ['a', 'b'], nested: { n: 1 } } })).report;
  assert.deepEqual(r.context, { build: 'abc', flags: ['a', 'b'], nested: { n: 1 } });
  await p.evaluate(() => Barnacle.init({ context: () => ({ now: 1, undef: undefined }) }));
  r = (await send(p)).report;
  assert.deepEqual(r.context, { now: 1 });
  await p.evaluate(() => Barnacle.init({ context: () => { throw new Error('nope'); } }));
  r = (await send(p)).report;
  assert.deepEqual(r.context, { error: 'nope' });
  r = await p.evaluate(() => {
    const o = { name: 'loop', f() {}, big: 10n, err: new Error('e'), date: new Date(0) }; o.self = o;
    Barnacle.init({ context: o }); return JSON.parse(JSON.stringify(Barnacle.report().context));
  });
  assert.equal(r.self, '[Circular]'); assert.equal(r.big, '10'); assert.equal(r.err.message, 'e'); assert.equal(r.date, '1970-01-01T00:00:00.000Z'); assert.ok(!('f' in r));
  // oversized: long strings and lists are cut first
  let big = (await send(p, { context: { text: 'x'.repeat(200000), list: Array.from({ length: 5000 }, (_, i) => i) } })).report;
  assert.ok(JSON.stringify(big.context).length < 50000);
  assert.equal(big.context.list.length, 201); // 200 + the "… +N more" marker
  assert.match(big.context.text, /… \[\+196000\]$/);
  // still too big after cutting: a preview
  big = (await send(p, { context: { rows: Array.from({ length: 100 }, () => Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['k' + i, 'v'.repeat(500)]))) } })).report;
  assert.equal(big.context.truncated, true); assert.ok(big.context.bytes > 50000 && big.context.preview.length === 2000);
});
