import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

// Клієнт створюється один раз на середовище виконання, поза хендлером.
const client = new DynamoDBClient({});
export const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true },
});

export const TABLE = process.env.TABLE_NAME;
export const EMAIL_INDEX = process.env.EMAIL_INDEX ?? 'GSI1';

// ---- Побудова ключів (single-table design) ----
export const orgKey = (orgId) => ({ PK: `ORG#${orgId}`, SK: `ORG#${orgId}` });
export const userKey = (orgId, userId) => ({ PK: `ORG#${orgId}`, SK: `USER#${userId}` });
export const emailLockKey = (email) => ({ PK: `EMAIL#${email}`, SK: 'LOCK' });
export const orgNameLockKey = (name) => ({ PK: `ORGNAME#${name}`, SK: 'LOCK' });
export const emailIndexKey = (email, orgId, userId) => ({
  GSI1PK: `EMAIL#${email}`,
  GSI1SK: `ORG#${orgId}#USER#${userId}`,
});

// ---- Нормалізація значень, що беруть участь в унікальності ----
export const normalizeEmail = (email) => String(email).trim().toLowerCase();
export const normalizeName = (name) => String(name).trim().toLowerCase();

// ---- Допоміжні функції для помилок DynamoDB ----
export const isConditionFailed = (err) => err?.name === 'ConditionalCheckFailedException';

/** Коди причин скасування транзакції у порядку TransactItems (напр. ['None','ConditionalCheckFailed']). */
export const cancellationCodes = (err) =>
  err?.name === 'TransactionCanceledException'
    ? (err.CancellationReasons ?? []).map((r) => r?.Code ?? 'None')
    : null;

/** Прибирає службові ключі PK/SK/GSI з елемента перед відправкою клієнту. */
export function publicItem(item) {
  const { PK, SK, GSI1PK, GSI1SK, ...rest } = item;
  return rest;
}
