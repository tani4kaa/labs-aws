import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOrg, validateUser, validateVersion, validateEmailQuery } from '../../src/lib/validate.js';

const okUser = { userId: 'u1', name: 'Тетяна', email: 'tetiana@example.com' };

test('validateUser: коректні дані -> без помилок', () => {
  assert.deepEqual(validateUser(okUser), []);
});

test('validateUser: порожній об\'єкт -> три помилки', () => {
  assert.equal(validateUser({}).length, 3);
});

test('validateUser: userId із недозволеними символами', () => {
  assert.equal(validateUser({ ...okUser, userId: 'a#b' }).length, 1);
});

test('validateUser: name довше 100 символів', () => {
  assert.equal(validateUser({ ...okUser, name: 'x'.repeat(101) }).length, 1);
});

test('validateUser: name лише з пробілів', () => {
  assert.equal(validateUser({ ...okUser, name: '   ' }).length, 1);
});

for (const email of ['', 'abc', 'a@b', '@b.com', 'a b@c.com', 42, null]) {
  test(`validateUser: некоректний email ${JSON.stringify(email)}`, () => {
    assert.deepEqual(validateUser({ ...okUser, email }), ['email is not valid']);
  });
}

test('validateOrg: коректна організація', () => {
  assert.deepEqual(validateOrg({ orgId: '42', name: 'Кафедра МПУ', description: 'тест' }), []);
});

test('validateOrg: без orgId та name', () => {
  assert.equal(validateOrg({}).length, 2);
});

test('validateOrg: description не рядок', () => {
  assert.equal(validateOrg({ orgId: '1', name: 'x', description: 5 }).length, 1);
});

test('validateVersion: лише додатні цілі', () => {
  assert.deepEqual(validateVersion({ version: 1 }), []);
  for (const v of [undefined, 0, -1, 1.5, '1']) assert.equal(validateVersion({ version: v }).length, 1);
});

test('validateEmailQuery: відсутній / некоректний / коректний', () => {
  assert.equal(validateEmailQuery(undefined).length, 1);
  assert.equal(validateEmailQuery('nope').length, 1);
  assert.deepEqual(validateEmailQuery('a+b@example.com'), []);
});
