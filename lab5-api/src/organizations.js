import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  ddb, TABLE, orgKey, orgNameLockKey, normalizeName,
  isConditionFailed, cancellationCodes, publicItem,
} from './lib/db.js';
import { json, parseBody, handle } from './lib/http.js';
import { validateOrg, validateVersion } from './lib/validate.js';

// POST /organizations — елемент організації + замок імені в одній транзакції
export const create = handle(async (event) => {
  const body = parseBody(event);
  const errors = validateOrg(body);
  if (errors.length) return json(422, { errors });

  const { orgId } = body;
  const name = body.name.trim();
  const description = body.description ?? '';
  const now = new Date().toISOString();

  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { Put: { TableName: TABLE,
          Item: { ...orgKey(orgId), orgId, name, description, version: 1, createdAt: now },
          ConditionExpression: 'attribute_not_exists(PK)' } },
      { Put: { TableName: TABLE,
          Item: { ...orgNameLockKey(normalizeName(name)), orgId },
          ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
  } catch (err) {
    const codes = cancellationCodes(err);
    if (codes) {
      if (codes[0] === 'ConditionalCheckFailed') return json(409, { error: 'orgId already exists' });
      if (codes[1] === 'ConditionalCheckFailed') return json(409, { error: 'name already exists' });
      return json(409, { error: 'concurrent update, retry' });
    }
    throw err;
  }
  return json(201, { orgId, name, description, version: 1, createdAt: now });
});

// PUT /organizations/{orgId} — оптимістичне блокування за version
export const update = handle(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const body = parseBody(event);
  const errors = [...validateOrg({ ...body, orgId }), ...validateVersion(body)];
  if (errors.length) return json(422, { errors });

  const name = body.name.trim();
  const description = body.description ?? '';
  const expected = body.version;
  const now = new Date().toISOString();

  const { Item: current } = await ddb.send(new GetCommand({ TableName: TABLE, Key: orgKey(orgId), ConsistentRead: true }));
  if (!current) return json(404, { error: 'organization not found' });
  if (current.version !== expected)
    return json(409, { error: 'version conflict', currentVersion: current.version });

  const params = {
    TableName: TABLE,
    Key: orgKey(orgId),
    UpdateExpression: 'SET #n = :n, #d = :d, #v = :next, updatedAt = :t',
    ConditionExpression: 'attribute_exists(PK) AND #v = :expected',
    ExpressionAttributeNames: { '#n': 'name', '#d': 'description', '#v': 'version' },
    ExpressionAttributeValues: { ':n': name, ':d': description, ':expected': expected, ':next': expected + 1, ':t': now },
  };

  const oldLower = normalizeName(current.name);
  const newLower = normalizeName(name);

  try {
    if (oldLower === newLower) {
      await ddb.send(new UpdateCommand(params));
    } else {
      // Ім'я змінилось: у тій самій транзакції звільняємо старий замок і займаємо новий.
      const { TableName, ...upd } = params;
      await ddb.send(new TransactWriteCommand({ TransactItems: [
        { Update: { TableName, ...upd } },
        { Delete: { TableName, Key: orgNameLockKey(oldLower) } },
        { Put: { TableName, Item: { ...orgNameLockKey(newLower), orgId },
            ConditionExpression: 'attribute_not_exists(PK)' } },
      ] }));
    }
  } catch (err) {
    if (isConditionFailed(err)) return json(409, { error: 'version conflict' });
    const codes = cancellationCodes(err);
    if (codes) {
      if (codes[0] === 'ConditionalCheckFailed') return json(409, { error: 'version conflict' });
      if (codes[2] === 'ConditionalCheckFailed') return json(409, { error: 'name already exists' });
      return json(409, { error: 'concurrent update, retry' });
    }
    throw err;
  }
  return json(200, { orgId, name, description, version: expected + 1, updatedAt: now });
});

// GET /organizations/{orgId} — один Query за PK: організація + її користувачі
export const get = handle(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const items = [];
  let ExclusiveStartKey;
  do { // одна сторінка = один Query; цикл лише на випадок >1 МБ даних
    const res = await ddb.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': orgKey(orgId).PK },
      ConsistentRead: true,
      ExclusiveStartKey,
    }));
    items.push(...(res.Items ?? []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  const org = items.find((i) => i.SK.startsWith('ORG#'));
  if (!org) return json(404, { error: 'organization not found' });
  const users = items.filter((i) => i.SK.startsWith('USER#')).map(publicItem);
  return json(200, { organization: publicItem(org), users });
});
