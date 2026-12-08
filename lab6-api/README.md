# lab6-api — ЛР №6: SQS, DLQ, ReportBatchItemFailures, FIFO (Варіант 2)
Продовжує lab5-api. POST /organizations/{orgId}/tasks → стандартна черга; POST .../fifo-tasks → FIFO (MessageGroupId = orgId, MessageDeduplicationId = taskId). Один worker читає обидві черги, повертає batchItemFailures, запис у DynamoDB ідемпотентний. Команди — у COMMANDS.md.
