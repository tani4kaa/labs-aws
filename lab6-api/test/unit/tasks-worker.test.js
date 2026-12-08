import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TABLE_NAME = 'test-table';
process.env.QUEUE_URL = 'https://sqs.test/q';
process.env.FIFO_QUEUE_URL = 'https://sqs.test/q.fifo';
const { ddb } = await import('../../src/lib/db.js');
const { SQSClient } = await import('@aws-sdk/client-sqs');
const tasks = await import('../../src/tasks.js');
const worker = await import('../../src/worker.js');

const quiet = () => { const o = console.log; console.log = () => {}; return () => { console.log = o; }; };
const rec = (id, body, attributes = {}) => ({
  messageId: id, body: JSON.stringify(body), attributes: { ApproximateReceiveCount: '1', ...attributes },
});
const condFail = () => Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' });

test('enqueue: 202, у чергу йде тіло з orgId і taskId', async () => {
  const sent = [];
  SQSClient.prototype.send = async (cmd) => { sent.push(cmd.input); return { MessageId: 'm1' }; };
  const off = quiet();
  const r = await tasks.enqueue({ pathParameters: { orgId: 'o1' }, body: JSON.stringify({ taskId: 't1', title: 'x' }) });
  off();
  assert.equal(r.statusCode, 202);
  assert.equal(JSON.parse(r.body).messageId, 'm1');
  assert.equal(sent[0].QueueUrl, 'https://sqs.test/q');
  assert.equal(JSON.parse(sent[0].MessageBody).orgId, 'o1');
  assert.equal(sent[0].MessageGroupId, undefined);
});

test('enqueue: 422 без taskId/title, 400 для поганого JSON, у чергу нічого не йде', async () => {
  let n = 0; SQSClient.prototype.send = async () => { n++; return {}; };
  assert.equal((await tasks.enqueue({ pathParameters: { orgId: 'o' }, body: '{}' })).statusCode, 422);
  assert.equal((await tasks.enqueue({ pathParameters: { orgId: 'o' }, body: '{x' })).statusCode, 400);
  assert.equal(n, 0);
});

test('enqueueFifo: MessageGroupId = orgId, MessageDeduplicationId = taskId', async () => {
  const sent = [];
  SQSClient.prototype.send = async (cmd) => { sent.push(cmd.input); return { MessageId: 'm2', SequenceNumber: '1' }; };
  const off = quiet();
  const r = await tasks.enqueueFifo({ pathParameters: { orgId: 'orgA' }, body: JSON.stringify({ taskId: 'a-1', title: 'x', seq: 1 }) });
  off();
  assert.equal(r.statusCode, 202);
  assert.equal(sent[0].QueueUrl, 'https://sqs.test/q.fifo');
  assert.equal(sent[0].MessageGroupId, 'orgA');
  assert.equal(sent[0].MessageDeduplicationId, 'a-1');
  assert.equal(JSON.parse(sent[0].MessageBody).seq, 1);
});

test('enqueueFifo: seq має бути цілим', async () => {
  SQSClient.prototype.send = async () => ({});
  const r = await tasks.enqueueFifo({ pathParameters: { orgId: 'o' }, body: JSON.stringify({ taskId: 'a', title: 'x', seq: 'abc' }) });
  assert.equal(r.statusCode, 422);
});

test('worker: успіх — запис з умовою attribute_not_exists, збоїв немає', async () => {
  const calls = []; ddb.send = async (c) => { calls.push(c.input); return {}; };
  const off = quiet();
  const r = await worker.handler({ Records: [rec('1', { orgId: 'o', taskId: 't', title: 'ok' })] });
  off();
  assert.deepEqual(r, { batchItemFailures: [] });
  assert.equal(calls[0].ConditionExpression, 'attribute_not_exists(SK)');
  assert.equal(calls[0].Item.SK, 'TASK#t');
  assert.equal(calls[0].Item.receiveCount, 1);
});

test('worker: дубль (ConditionalCheckFailed) — це успіх', async () => {
  ddb.send = async () => { throw condFail(); };
  const off = quiet();
  const r = await worker.handler({ Records: [rec('1', { orgId: 'o', taskId: 't', title: 'ok' })] });
  off();
  assert.deepEqual(r.batchItemFailures, []);
});

test('worker: справжня помилка DynamoDB — повідомлення в batchItemFailures', async () => {
  ddb.send = async () => { throw Object.assign(new Error('boom'), { name: 'ProvisionedThroughputExceededException' }); };
  const off = quiet();
  const r = await worker.handler({ Records: [rec('m1', { orgId: 'o', taskId: 't', title: 'ok' })] });
  off();
  assert.deepEqual(r.batchItemFailures, [{ itemIdentifier: 'm1' }]);
});

test('worker: «fail» у title — лише це повідомлення в збоях, інші оброблено', async () => {
  const calls = []; ddb.send = async (c) => { calls.push(c.input); return {}; };
  const off = quiet();
  const r = await worker.handler({ Records: [
    rec('a', { orgId: 'o', taskId: '1', title: 'ok' }),
    rec('b', { orgId: 'o', taskId: '2', title: 'please FAIL' }),
    rec('c', { orgId: 'o', taskId: '3', title: 'ok' }),
  ] });
  off();
  assert.deepEqual(r.batchItemFailures, [{ itemIdentifier: 'b' }]);
  assert.equal(calls.length, 2);
});

test('worker FIFO: після збою решта тієї самої групи повертається, інші групи йдуть далі', async () => {
  const calls = []; ddb.send = async (c) => { calls.push(c.input.Item.taskId); return {}; };
  const off = quiet();
  const g = (id) => ({ MessageGroupId: id });
  const r = await worker.handler({ Records: [
    rec('a1', { orgId: 'A', taskId: 'a1', title: 'ok' }, g('A')),
    rec('a2', { orgId: 'A', taskId: 'a2', title: 'fail' }, g('A')),
    rec('a3', { orgId: 'A', taskId: 'a3', title: 'ok' }, g('A')),
    rec('b1', { orgId: 'B', taskId: 'b1', title: 'ok' }, g('B')),
  ] });
  off();
  assert.deepEqual(r.batchItemFailures, [{ itemIdentifier: 'a2' }, { itemIdentifier: 'a3' }]);
  assert.deepEqual(calls, ['a1', 'b1']);
});
