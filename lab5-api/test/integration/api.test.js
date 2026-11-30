// Інтеграційний тест проти розгорнутого стека.
// Запуск: API_URL=https://xxxx.execute-api.eu-central-1.amazonaws.com API_TOKEN=... npm run test:integration
import { test } from 'node:test';
import assert from 'node:assert/strict';

const API = (process.env.API_URL ?? '').replace(/\/$/, '');
const TOKEN = process.env.API_TOKEN;
const skip = !API || !TOKEN ? 'потрібні змінні API_URL і API_TOKEN' : false;

const run = Date.now().toString(36);
const orgId = `t${run}`;
const orgName = `Org ${run}`;
const email = `user.${run}@example.com`;
const email2 = `user2.${run}@example.com`;

async function call(method, path, { body, token = TOKEN, raw } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined || raw !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${API}${path}`, {
    method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

// GSI оновлюється асинхронно (eventual consistency): опитуємо, поки індекс «наздожене» таблицю.
async function eventually(fn, { timeoutMs = 20000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last.status === 200) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return last;
}

test('авторизація: без токена 401, функція не викликається', { skip }, async () => {
  const r = await call('GET', `/organizations/${orgId}`, { token: null });
  assert.equal(r.status, 401);
});

test('POST /organizations: 400 / 422 / 201 / 409', { skip }, async () => {
  assert.equal((await call('POST', '/organizations', { raw: '{oops' })).status, 400);
  assert.equal((await call('POST', '/organizations', { body: {} })).status, 422);
  const ok = await call('POST', '/organizations', { body: { orgId, name: orgName, description: 'тест' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.version, 1);
  assert.equal((await call('POST', '/organizations', { body: { orgId, name: `other ${run}` } })).status, 409);
  assert.equal((await call('POST', '/organizations', { body: { orgId: `${orgId}x`, name: orgName.toUpperCase() } })).status, 409);
});

test('POST users: 404 для неіснуючої організації, 422, 201, 409 (userId та email)', { skip }, async () => {
  assert.equal((await call('POST', `/organizations/nope-${run}/users`, { body: { userId: 'u1', name: 'A', email } })).status, 404);
  assert.equal((await call('POST', `/organizations/${orgId}/users`, { body: { userId: 'u1', name: 'A', email: 'bad' } })).status, 422);
  const ok = await call('POST', `/organizations/${orgId}/users`, { body: { userId: 'u1', name: 'Тетяна', email } });
  assert.equal(ok.status, 201);
  assert.equal((await call('POST', `/organizations/${orgId}/users`, { body: { userId: 'u1', name: 'A', email: email2 } })).status, 409);
  const dupEmail = await call('POST', `/organizations/${orgId}/users`, { body: { userId: 'u2', name: 'B', email: email.toUpperCase() } });
  assert.equal(dupEmail.status, 409);
  assert.match(dupEmail.data.error, /email/);
});

test('PUT /organizations/{orgId}: 200, застаріла версія 409, 404', { skip }, async () => {
  const ok = await call('PUT', `/organizations/${orgId}`, { body: { name: orgName, description: 'оновлено', version: 1 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.version, 2);
  assert.equal((await call('PUT', `/organizations/${orgId}`, { body: { name: orgName, version: 1 } })).status, 409);
  assert.equal((await call('PUT', `/organizations/missing-${run}`, { body: { name: 'x', version: 1 } })).status, 404);
  assert.equal((await call('PUT', `/organizations/${orgId}`, { body: { name: orgName } })).status, 422);
});

test('GET /organizations/{orgId}: організація разом з користувачами', { skip }, async () => {
  const r = await call('GET', `/organizations/${orgId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.organization.version, 2);
  assert.deepEqual(r.data.users.map((u) => u.userId), ['u1']);
  assert.equal((await call('GET', `/organizations/missing-${run}`)).status, 404);
});

test('GET /users?email= (GSI, eventual consistency): користувач знаходиться після очікування', { skip }, async () => {
  const q = (e) => `/users?email=${encodeURIComponent(e)}`;
  const found = await eventually(() => call('GET', q(email)));
  assert.equal(found.status, 200, 'GSI не наздогнав таблицю за 20 с');
  assert.equal(found.data.userId, 'u1');
  assert.equal(found.data.orgId, orgId);
  assert.equal((await call('GET', q(`nobody.${run}@example.com`))).status, 404);
  assert.equal((await call('GET', '/users')).status, 422);
});

test('PUT user: зміна email звільняє старий замок і оновлює індекс', { skip }, async () => {
  const path = `/organizations/${orgId}/users/u1`;
  const ok = await call('PUT', path, { body: { name: 'Тетяна М.', email: email2, version: 1 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.version, 2);
  assert.equal((await call('PUT', path, { body: { name: 'x', email: email2, version: 1 } })).status, 409);
  assert.equal((await call('PUT', `/organizations/${orgId}/users/ghost`, { body: { name: 'x', email: email2, version: 1 } })).status, 404);

  // старий email вільний: його може зайняти інший користувач
  const reuse = await call('POST', `/organizations/${orgId}/users`, { body: { userId: 'u3', name: 'C', email } });
  assert.equal(reuse.status, 201);
  // новий email зайнятий
  const taken = await call('PUT', `/organizations/${orgId}/users/u3`, { body: { name: 'C', email: email2, version: 1 } });
  assert.equal(taken.status, 409);

  const found = await eventually(async () => {
    const r = await call('GET', `/users?email=${encodeURIComponent(email2)}`);
    return r.status === 200 && r.data.userId === 'u1' ? r : { status: 0 };
  });
  assert.equal(found.status, 200, 'індекс не відобразив новий email');
});
