// docs/sample-report.json and the schema itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validate } from './helpers.mjs';

const sample = () => JSON.parse(readFileSync(new URL('../docs/sample-report.json', import.meta.url), 'utf8'));

test('docs/sample-report.json validates', () => { validate(sample(), 'sample-report.json'); });

test('the schema rejects broken reports', () => {
  for (const [what, mutate] of [
    ['wrong schema number', (r) => { r.schema = 2; }],
    ['missing page', (r) => { delete r.page; }],
    ['bad tool', (r) => { r.annotations[0].tool = 'lasso'; }],
    ['bad time', (r) => { r.createdAt = 'yesterday'; }],
    ['bad geometry', (r) => { r.annotations[0].geometry = { nope: 1 }; }],
  ]) {
    const r = sample(); mutate(r);
    assert.throws(() => validate(r), /does not match the schema/, what);
  }
});

test('the sample was produced by the current version', () => {
  const v = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal(sample().version, v, 'regenerate docs/sample-report.json with scripts/capture.mjs after a version bump');
});
