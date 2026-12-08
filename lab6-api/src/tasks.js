import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { json, parseBody, log, handle } from './lib/http.js';

const sqs = new SQSClient({}); // поза хендлером

function validate(input) {
  const errors = [];
  if (!input.taskId) errors.push('taskId is required');
  if (!input.title) errors.push('title is required');
  if (input.seq !== undefined && !Number.isInteger(input.seq)) errors.push('seq must be an integer');
  return errors;
}

const makeBody = (orgId, input) => ({
  orgId,
  taskId: input.taskId,
  title: input.title,
  ...(input.seq !== undefined ? { seq: input.seq } : {}),
  enqueuedAt: new Date().toISOString(),
});

// POST /organizations/{orgId}/tasks — звичайна черга. 202: завдання прийнято, але не виконано.
export const enqueue = handle(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const input = parseBody(event);
  const errors = validate(input);
  if (errors.length) return json(422, { errors });

  const res = await sqs.send(new SendMessageCommand({
    QueueUrl: process.env.QUEUE_URL,
    MessageBody: JSON.stringify(makeBody(orgId, input)),
  }));
  log('INFO', 'task enqueued', { orgId, taskId: input.taskId, messageId: res.MessageId });
  return json(202, { accepted: true, messageId: res.MessageId });
});

// Варіант 2: POST /organizations/{orgId}/fifo-tasks — FIFO-черга.
// MessageGroupId = orgId (порядок у межах організації), MessageDeduplicationId = taskId.
export const enqueueFifo = handle(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const input = parseBody(event);
  const errors = validate(input);
  if (errors.length) return json(422, { errors });

  const res = await sqs.send(new SendMessageCommand({
    QueueUrl: process.env.FIFO_QUEUE_URL,
    MessageBody: JSON.stringify(makeBody(orgId, input)),
    MessageGroupId: orgId,
    MessageDeduplicationId: String(input.taskId),
  }));
  log('INFO', 'fifo task enqueued', {
    orgId, taskId: input.taskId, messageId: res.MessageId, sequenceNumber: res.SequenceNumber,
  });
  return json(202, { accepted: true, messageId: res.MessageId, sequenceNumber: res.SequenceNumber });
});
