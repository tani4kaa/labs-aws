import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handler } from '../../src/authorizer.js';

process.env.API_TOKEN = 'secret-token';
const call = (authorization) => handler({ headers: authorization === undefined ? {} : { authorization } });

test('authorizer: правильний токен -> isAuthorized true', async () => {
  assert.deepEqual(await call('Bearer secret-token'), { isAuthorized: true });
});

test('authorizer: хибний токен, без Bearer, порожній, без заголовка -> false', async () => {
  for (const h of ['Bearer nope', 'secret-token', 'Bearer ', undefined])
    assert.deepEqual(await call(h), { isAuthorized: false });
});

test('authorizer: без headers у події -> false', async () => {
  assert.deepEqual(await handler({}), { isAuthorized: false });
});
