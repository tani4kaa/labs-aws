import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from './lib/db.js';
import { log } from './lib/http.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Обробка одного повідомлення. Кидає виняток лише тоді, коли повідомлення треба повторити. */
export async function processRecord(record) {
  const task = JSON.parse(record.body);
  const receiveCount = Number(record.attributes?.ApproximateReceiveCount);
  const groupId = record.attributes?.MessageGroupId;

  // Частина G: штучна затримка для експерименту з visibility timeout
  if (String(task.title).startsWith('slow')) await sleep(8000);

  // Частина F: керований збій
  if (String(task.title).toLowerCase().includes('fail')) {
    throw new Error('synthetic failure requested by title');
  }

  try {
    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: `ORG#${task.orgId}`,
        SK: `TASK#${task.taskId}`,
        type: 'TASK',
        ...task,
        processedAt: new Date().toISOString(),
        receiveCount,
      },
      // Ідемпотентність: повтор не створює дубля
      ConditionExpression: 'attribute_not_exists(SK)',
    }));
    log('INFO', 'task processed', {
      taskId: task.taskId, orgId: task.orgId, seq: task.seq, groupId, receiveCount,
    });
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
    // Це вже оброблено раніше — теж успіх.
    log('INFO', 'duplicate ignored', { messageId: record.messageId, taskId: task.taskId });
  }
}

export const handler = async (event) => {
  const batchItemFailures = [];
  const blockedGroups = new Set(); // FIFO: після збою решту групи не чіпаємо, щоб не порушити порядок

  for (const record of event.Records) {
    const groupId = record.attributes?.MessageGroupId;
    if (groupId && blockedGroups.has(groupId)) {
      batchItemFailures.push({ itemIdentifier: record.messageId });
      continue;
    }
    try {
      await processRecord(record);
    } catch (err) {
      log('ERROR', 'task failed', { messageId: record.messageId, groupId, detail: err.message });
      batchItemFailures.push({ itemIdentifier: record.messageId });
      if (groupId) blockedGroups.add(groupId);
    }
  }

  return { batchItemFailures };
};
