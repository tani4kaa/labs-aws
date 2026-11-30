import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, parseBody, queryParam, handle } from '../../src/lib/http.js';

test('parseBody: порожнє тіло -> {}', () => {
  assert.deepEqual(parseBody({}), {});
});

test('parseBody: коректний JSON', () => {
  assert.deepEqual(parseBody({ body: '{"a":1}' }), { a: 1 });
});

test('parseBody: base64', () => {
  const body = Buffer.from('{"a":"б"}').toString('base64');
  assert.deepEqual(parseBody({ body, isBase64Encoded: true }), { a: 'б' });
});

test('parseBody: некоректний JSON -> 400', () => {
  assert.throws(() => parseBody({ body: '{oops' }), (e) => e.statusCode === 400);
});

test('parseBody: JSON, що не є об\'єктом -> 422', () => {
  for (const body of ['[]', '5', 'null', '"s"'])
    assert.throws(() => parseBody({ body }), (e) => e.statusCode === 422);
});

test('json: формує відповідь', () => {
  const r = json(201, { ok: true });
  assert.equal(r.statusCode, 201);
  assert.equal(r.headers['content-type'], 'application/json');
  assert.equal(r.body, '{"ok":true}');
});

test('queryParam: декодує %40 і зберігає плюс', () => {
  assert.equal(queryParam({ rawQueryString: 'email=a%40b.com' }, 'email'), 'a@b.com');
  assert.equal(queryParam({ rawQueryString: 'email=a+b@c.com' }, 'email'), 'a+b@c.com');
  assert.equal(queryParam({ rawQueryString: 'email=a%2Bb%40c.com' }, 'email'), 'a+b@c.com');
});

test('queryParam: відсутній параметр / запасний варіант', () => {
  assert.equal(queryParam({ rawQueryString: 'x=1' }, 'email'), undefined);
  assert.equal(queryParam({}, 'email'), undefined);
  assert.equal(queryParam({ queryStringParameters: { email: 'q@w.er' } }, 'email'), 'q@w.er');
});

test('handle: 4xx із statusCode, невідомі помилки -> 500 без деталей', async () => {
  const bad = await handle(async () => parseBody({ body: '{' }))({});
  assert.equal(bad.statusCode, 400);
  const log = console.error; console.error = () => {};
  const boom = await handle(async () => { throw new Error('secret'); })({});
  console.error = log;
  assert.equal(boom.statusCode, 500);
  assert.ok(!boom.body.includes('secret'));
});
