import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  ddb, TABLE, EMAIL_INDEX, orgKey, userKey, emailLockKey, emailIndexKey,
  normalizeEmail, isConditionFailed, cancellationCodes, publicItem,
} from './lib/db.js';
import { json, parseBody, queryParam, handle } from './lib/http.js';
import { validateUser, validateVersion, validateEmailQuery } from './lib/validate.js';

// POST /organizations/{orgId}/users
// Одна транзакція: [0] організація існує -> 404, [1] userId вільний, [2] замок email вільний -> 409
export const create = handle(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const body = parseBody(event);
  const errors = validateUser(body);
  if (errors.length) return json(422, { errors });

  const { userId } = body;
  const name = body.name.trim();
  const email = normalizeEmail(body.email);
  const now = new Date().toISOString();

  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: TABLE, Key: orgKey(orgId),
          ConditionExpression: 'attribute_exists(PK)' } },
      { Put: { TableName: TABLE,
          Item: { ...userKey(orgId, userId), ...emailIndexKey(email, orgId, userId),
                  orgId, userId, name, email, version: 1, createdAt: now },
          ConditionExpression: 'attribute_not_exists(PK)' } },
      { Put: { TableName: TABLE,
          Item: { ...emailLockKey(email), orgId, userId },
          ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
  } catch (err) {
    const codes = cancellationCodes(err);
    if (codes) {
      if (codes[0] === 'ConditionalCheckFailed') return json(404, { error: 'organization not found' });
      if (codes[1] === 'ConditionalCheckFailed') return json(409, { error: 'userId already exists' });
      if (codes[2] === 'ConditionalCheckFailed') return json(409, { error: 'email already exists' });
      return json(409, { error: 'concurrent update, retry' });
    }
    throw err;
  }
  return json(201, { orgId, userId, name, email, version: 1, createdAt: now });
});

// PUT /organizations/{orgId}/users/{userId} — version + безпечна зміна email
export const update = handle(async (event) => {
  const { orgId, userId } = event.pathParameters ?? {};
  const body = parseBody(event);
  const errors = [...validateUser({ ...body, userId }), ...validateVersion(body)];
  if (errors.length) return json(422, { errors });

  const name = body.name.trim();
  const email = normalizeEmail(body.email);
  const expected = body.version;
  const now = new Date().toISOString();

  const { Item: current } = await ddb.send(new GetCommand({ TableName: TABLE, Key: userKey(orgId, userId), ConsistentRead: true }));
  if (!current) return json(404, { error: 'user not found' });
  if (current.version !== expected)
    return json(409, { error: 'version conflict', currentVersion: current.version });

  const emailChanged = current.email !== email;
  const params = {
    TableName: TABLE,
    Key: userKey(orgId, userId),
    UpdateExpression: emailChanged
      ? 'SET #n = :n, email = :e, GSI1PK = :g, #v = :next, updatedAt = :t'
      : 'SET #n = :n, #v = :next, updatedAt = :t',
    ConditionExpression: 'attribute_exists(PK) AND #v = :expected',
    ExpressionAttributeNames: { '#n': 'name', '#v': 'version' },
    ExpressionAttributeValues: {
      ':n': name, ':expected': expected, ':next': expected + 1, ':t': now,
      ...(emailChanged && { ':e': email, ':g': emailIndexKey(email, orgId, userId).GSI1PK }),
    },
  };

  try {
    if (!emailChanged) {
      await ddb.send(new UpdateCommand(params));
    } else {
      // Атомарно: оновити користувача, звільнити старий замок, зайняти новий.
      const { TableName, ...upd } = params;
      await ddb.send(new TransactWriteCommand({ TransactItems: [
        { Update: { TableName, ...upd } },
        { Delete: { TableName, Key: emailLockKey(current.email) } },
        { Put: { TableName, Item: { ...emailLockKey(email), orgId, userId },
            ConditionExpression: 'attribute_not_exists(PK)' } },
      ] }));
    }
  } catch (err) {
    if (isConditionFailed(err)) return json(409, { error: 'version conflict' });
    const codes = cancellationCodes(err);
    if (codes) {
      if (codes[0] === 'ConditionalCheckFailed') return json(409, { error: 'version conflict' });
      if (codes[2] === 'ConditionalCheckFailed') return json(409, { error: 'email already exists' });
      return json(409, { error: 'concurrent update, retry' });
    }
    throw err;
  }
  return json(200, { orgId, userId, name, email, version: expected + 1, updatedAt: now });
});

// GET /users?email=... — Query по GSI, без Scan (узгодженість з часом!)
export const findByEmail = handle(async (event) => {
  const raw = queryParam(event, 'email');
  const errors = validateEmailQuery(raw);
  if (errors.length) return json(422, { errors });

  const email = normalizeEmail(raw);
  const res = await ddb.send(new QueryCommand({
    TableName: TABLE,
    IndexName: EMAIL_INDEX,
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': `EMAIL#${email}` },
    Limit: 1, // email унікальний (замок), більше одного елемента не буде
    // ConsistentRead для GSI заборонено — читання завжди eventually consistent
  }));
  const item = res.Items?.[0];
  if (!item) return json(404, { error: 'user not found' });
  return json(200, publicItem(item));
});
