import assert from 'node:assert/strict';
import { test } from 'node:test';

import { matches } from '../src/host.ts';

const request = { at: 1, kind: 'http_request', path: '/sensor', body: '{"mains":false,"source":"x"}' };

test('fields must be equal', () => {
  assert.ok(matches(request, { kind: 'http_request', path: '/sensor' }));
  assert.ok(!matches(request, { kind: 'http_request', path: '/status' }));
});

test('{re} matches strings', () => {
  assert.ok(matches({ kind: 'uart', line: 'ETB tick 1004' }, { line: { re: '^ETB tick \\d+$' } }));
  assert.ok(!matches({ kind: 'uart', line: 'boot' }, { line: { re: '^ETB' } }));
});

test('body_json matches the parsed body', () => {
  assert.ok(matches(request, { body_json: { mains: false } }));
  assert.ok(!matches(request, { body_json: { mains: true } }));
  assert.ok(!matches({ body: 'not json' }, { body_json: { mains: true } }));
});
