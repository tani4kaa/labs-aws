// Тести логіки хендлерів із підміною ddb.send (AWS не потрібен).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.TABLE_NAME = 'test-table';
const { ddb } = await import('../../src/lib/db.js');
const orgs = await import('../../src/organizations.js');
const users = await import('../../src/users.js');

let calls;
const reply = (fn) => { calls = []; ddb.send = async (cmd) => { calls.push(cmd); return fn(cmd, calls.length); }; };
const cancelled = (...codes) => Object.assign(new Error('cancelled'), {
  name: 'TransactionCanceledException',
  CancellationReasons: codes.map((Code) => ({ Code })),
});
const condFail = () => Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException' });
const ev = (body, pathParameters, extra = {}) => ({ body: body && JSON.stringify(body), pathParameters, ...extra });
const parse = (r) => JSON.parse(r.body);

beforeEach(() => { calls = []; });

test('POST /organizations: 201 і дві операції у транзакції', async () => {
  reply(() => ({}));
  const r = await orgs.create(ev({ orgId: '42', name: 'Кафедра ПЗ' }));
  assert.equal(r.statusCode, 201);
  assert.equal(calls[0].input.TransactItems.length, 2);
});

test('POST /organizations: 422 без полів, 400 для поганого JSON', async () => {
  reply(() => ({}));
  assert.equal((await orgs.create(ev({}))).statusCode, 422);
  assert.equal((await orgs.create({ body: '{x' })).statusCode, 400);
  assert.equal(calls.length, 0);
});

test('POST /organizations: 409 за orgId та за name', async () => {
  reply(() => { throw cancelled('ConditionalCheckFailed', 'None'); });
  assert.match(parse(await orgs.create(ev({ orgId: '1', name: 'A' }))).error, /orgId/);
  reply(() => { throw cancelled('None', 'ConditionalCheckFailed'); });
  const r = await orgs.create(ev({ orgId: '1', name: 'A' }));
  assert.equal(r.statusCode, 409);
  assert.match(parse(r).error, /name/);
});

test('POST users: email нормалізується, ключі GSI записано', async () => {
  reply(() => ({}));
  const r = await users.create(ev({ userId: 'u1', name: 'T', email: ' T@Example.COM ' }, { orgId: '42' }));
  assert.equal(r.statusCode, 201);
  const [check, put, lock] = calls[0].input.TransactItems;
  assert.equal(check.ConditionCheck.Key.PK, 'ORG#42');
  assert.equal(put.Put.Item.GSI1PK, 'EMAIL#t@example.com');
  assert.deepEqual(lock.Put.Item.PK, 'EMAIL#t@example.com');
});

test('POST users: 404 / 409 userId / 409 email за CancellationReasons', async () => {
  const body = ev({ userId: 'u1', name: 'T', email: 't@e.com' }, { orgId: '42' });
  reply(() => { throw cancelled('ConditionalCheckFailed', 'None', 'None'); });
  assert.equal((await users.create(body)).statusCode, 404);
  reply(() => { throw cancelled('None', 'ConditionalCheckFailed', 'None'); });
  assert.match(parse(await users.create(body)).error, /userId/);
  reply(() => { throw cancelled('None', 'None', 'ConditionalCheckFailed'); });
  const r = await users.create(body);
  assert.equal(r.statusCode, 409);
  assert.match(parse(r).error, /email/);
});

test('POST users: 422 для некоректного email', async () => {
  reply(() => ({}));
  assert.equal((await users.create(ev({ userId: 'u', name: 'T', email: 'bad' }, { orgId: '1' }))).statusCode, 422);
});

test('PUT org: 404, 409 за застарілою версією, 200 зі зростанням версії', async () => {
  const body = ev({ name: 'N', version: 1 }, { orgId: '1' });
  reply(() => ({}));
  assert.equal((await orgs.update(body)).statusCode, 404);
  reply(() => ({ Item: { name: 'N', version: 3 } }));
  const stale = await orgs.update(body);
  assert.equal(stale.statusCode, 409);
  assert.equal(parse(stale).currentVersion, 3);
  reply((cmd, n) => (n === 1 ? { Item: { name: 'N', version: 1 } } : {}));
  const ok = await orgs.update(ev({ name: 'N', version: 1 }, { orgId: '1' }));
  assert.equal(ok.statusCode, 200);
  assert.equal(parse(ok).version, 2);
  assert.match(calls.at(-1).input.ConditionExpression, /attribute_exists\(PK\) AND #v = :expected/);
});

test('PUT org: гонка між читанням і записом -> 409', async () => {
  reply((cmd, n) => { if (n === 1) return { Item: { name: 'N', version: 1 } }; throw condFail(); });
  assert.equal((await orgs.update(ev({ name: 'N', version: 1 }, { orgId: '1' }))).statusCode, 409);
});

test('PUT org: зміна імені йде транзакцією (старий замок видаляється)', async () => {
  reply((cmd, n) => (n === 1 ? { Item: { name: 'Old', version: 1 } } : {}));
  const r = await orgs.update(ev({ name: 'New', version: 1 }, { orgId: '1' }));
  assert.equal(r.statusCode, 200);
  const items = calls[1].input.TransactItems;
  assert.equal(items[1].Delete.Key.PK, 'ORGNAME#old');
  assert.equal(items[2].Put.Item.PK, 'ORGNAME#new');
});

test('PUT user: незмінений email -> один UpdateItem без транзакції', async () => {
  reply((cmd, n) => (n === 1 ? { Item: { email: 'a@b.co', version: 2 } } : {}));
  const r = await users.update(ev({ name: 'N', email: 'A@b.co', version: 2 }, { orgId: '1', userId: 'u' }));
  assert.equal(r.statusCode, 200);
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].input.UpdateExpression.includes('GSI1PK'));
});

test('PUT user: зміна email -> транзакція; зайнятий новий email -> 409', async () => {
  reply((cmd, n) => (n === 1 ? { Item: { email: 'old@b.co', version: 1 } } : {}));
  const ok = await users.update(ev({ name: 'N', email: 'new@b.co', version: 1 }, { orgId: '1', userId: 'u' }));
  assert.equal(ok.statusCode, 200);
  const items = calls[1].input.TransactItems;
  assert.equal(items[1].Delete.Key.PK, 'EMAIL#old@b.co');
  assert.equal(items[0].Update.ExpressionAttributeValues[':g'], 'EMAIL#new@b.co');

  reply((cmd, n) => { if (n === 1) return { Item: { email: 'old@b.co', version: 1 } }; throw cancelled('None', 'None', 'ConditionalCheckFailed'); });
  const taken = await users.update(ev({ name: 'N', email: 'new@b.co', version: 1 }, { orgId: '1', userId: 'u' }));
  assert.equal(taken.statusCode, 409);
  assert.match(parse(taken).error, /email/);
});

test('PUT user: 404 та 409 за версією', async () => {
  const body = ev({ name: 'N', email: 'a@b.co', version: 1 }, { orgId: '1', userId: 'u' });
  reply(() => ({}));
  assert.equal((await users.update(body)).statusCode, 404);
  reply(() => ({ Item: { email: 'a@b.co', version: 5 } }));
  assert.equal((await users.update(body)).statusCode, 409);
});

test('GET /organizations/{orgId}: один Query, ключі приховано', async () => {
  reply(() => ({ Items: [
    { PK: 'ORG#1', SK: 'ORG#1', orgId: '1', name: 'O', version: 1 },
    { PK: 'ORG#1', SK: 'USER#u', GSI1PK: 'EMAIL#a', GSI1SK: 'x', userId: 'u' },
  ] }));
  const r = await orgs.get(ev(null, { orgId: '1' }));
  assert.equal(r.statusCode, 200);
  assert.equal(calls.length, 1);
  const b = parse(r);
  assert.equal(b.users.length, 1);
  assert.ok(!('PK' in b.organization) && !('GSI1PK' in b.users[0]));
});

test('GET /organizations/{orgId}: 404, коли немає елемента організації', async () => {
  reply(() => ({ Items: [] }));
  assert.equal((await orgs.get(ev(null, { orgId: '9' }))).statusCode, 404);
});

test('GET /users?email=: Query по GSI (не Scan), 200 / 404 / 422', async () => {
  reply(() => ({ Items: [{ PK: 'ORG#1', SK: 'USER#u', GSI1PK: 'EMAIL#a@b.co', userId: 'u', email: 'a@b.co' }] }));
  const r = await users.findByEmail({ rawQueryString: 'email=A%40B.co' });
  assert.equal(r.statusCode, 200);
  assert.equal(calls[0].constructor.name, 'QueryCommand');
  assert.equal(calls[0].input.IndexName, 'GSI1');
  assert.equal(calls[0].input.ExpressionAttributeValues[':pk'], 'EMAIL#a@b.co');
  assert.equal(calls[0].input.ConsistentRead, undefined);
  reply(() => ({ Items: [] }));
  assert.equal((await users.findByEmail({ rawQueryString: 'email=x%40y.zz' })).statusCode, 404);
  assert.equal((await users.findByEmail({})).statusCode, 422);
  assert.equal((await users.findByEmail({ rawQueryString: 'email=bad' })).statusCode, 422);
});
