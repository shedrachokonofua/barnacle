// Shared test plumbing: server + browser lifecycle, widget helpers and report validation.
import { before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { startServer } from './server.mjs';

const schema = JSON.parse(readFileSync(new URL('../docs/report.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const check = ajv.compile(schema);

/** Throws unless `report` is valid against docs/report.schema.json. */
export function validate(report, what = 'report') {
  if (!check(report)) throw new Error(`${what} does not match the schema:\n` + ajv.errorsText(check.errors, { separator: '\n', dataVar: 'report' }));
  return report;
}

/** Starts a server and a browser for the file; returns an object whose fields are filled in by `before`. */
export function env() {
  const e = {};
  before(async () => {
    e.server = await startServer();
    e.origin = e.server.origin;
    // CHROME: path to a Chrome/Chromium binary. Unset: playwright-core's own browser resolution.
    e.browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  });
  after(async () => { await e.browser?.close(); await e.server?.close(); });
  /** A page in a fresh context (own storage). Page errors are collected in `page.errors`. */
  e.page = async (path = '/demo.html', { viewport = { width: 1280, height: 800 }, route, init, ...ctxOpts } = {}) => {
    const ctx = await e.browser.newContext({ viewport, ...ctxOpts });
    if (init) await ctx.addInitScript(init);
    const p = await ctx.newPage();
    p.errors = [];
    p.on('pageerror', (err) => p.errors.push(err.message));
    if (route) await route(p);
    await p.goto(e.origin + path);
    return p;
  };
  return e;
}

export const shadow = (p) => p.evaluateHandle(() => document.querySelector('barnacle-feedback').shadowRoot);
/** Viewport rect of an element inside the widget's shadow root, or null. */
export const inUi = (p, sel) => p.evaluate((sel) => {
  const el = document.querySelector('barnacle-feedback').shadowRoot.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), v: el.classList.contains('v') };
}, sel);
export const clickUi = (p, sel, text) => p.evaluate(([sel, text]) => {
  const els = [...document.querySelector('barnacle-feedback').shadowRoot.querySelectorAll(sel)];
  const el = text ? els.find((x) => x.textContent.includes(text) || x.title === text) : els[0];
  if (!el) throw new Error('no ' + sel + ' ' + (text || ''));
  el.click();
}, [sel, text]);

export const open = (p) => p.evaluate(() => Barnacle.open());
export const save = (p) => p.keyboard.press('Control+Enter');

/** Draws with the current tool from (x0,y0) to (x1,y1) in viewport coordinates, then types the comment and saves. */
export async function draw(p, tool, [x0, y0], [x1, y1], comment = 'c') {
  await p.keyboard.press(tool);
  await p.mouse.move(x0, y0); await p.mouse.down(); await p.mouse.move(x1, y1, { steps: 4 }); await p.mouse.up();
  await p.keyboard.type(comment); await save(p);
}
export async function pin(p, x, y, comment = 'pin') {
  await p.keyboard.press('n'); await p.mouse.click(x, y); await p.keyboard.type(comment); await save(p);
}
export async function pick(p, x, y, comment = 'el') {
  await p.keyboard.press('e'); await p.mouse.move(x, y);
  await p.waitForFunction(() => document.querySelector('barnacle-feedback').shadowRoot.querySelector('.hover').style.display === 'block');
  await p.mouse.click(x, y); await p.keyboard.type(comment); await save(p);
}
export const center = async (p, sel) => { const b = await p.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

/**
 * Sends through a function destination and returns what it received. The report is validated against the schema.
 * `opts` are merged into the widget config first (screenshot defaults to 'off' to keep tests fast).
 */
export async function send(p, opts = {}) {
  const out = await p.evaluate(async (opts) => {
    let got;
    Barnacle.init({ screenshot: 'off', ...opts, destinations: [(report, files) => { got = { report, files }; }] });
    const r = await Barnacle.send();
    return {
      ok: r.ok, results: r.results.map((x) => ({ ok: x.ok, msg: x.msg })), error: r.error,
      report: got && JSON.parse(JSON.stringify(got.report)), markdown: got && got.files.markdown, dom: got && got.files.dom,
      marks: got ? got.files.marks.map((m) => m.name) : [], screenshotBytes: got && got.files.screenshot ? got.files.screenshot.size : 0,
    };
  }, opts);
  if (out.report) validate(out.report);
  return out;
}
/** Barnacle.report(), validated. */
export async function report(p) { return validate(await p.evaluate(() => JSON.parse(JSON.stringify(Barnacle.report())))); }
