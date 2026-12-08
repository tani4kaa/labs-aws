# ЛР №6 (Варіант 2, FIFO) — команди

Git Bash, каталог lab6-api. У методичці скрізь `lab4-api` — у нас `lab6-api`.

## A. Підготовка
    npm install
    npm test                      # очікується 53 passed (у методичці 26 — це їхній проєкт)
    export AWS_DEFAULT_REGION=eu-central-1
    export API_TOKEN="$(openssl rand -hex 16)"
    echo "API_TOKEN=$API_TOKEN" > .env      # .env у .gitignore
    npm run deploy

## F. Повтори та DLQ
    export API=$(osls info --verbose | grep HttpApiUrl | awk '{print $2}')
    export AUTH="Authorization: Bearer $API_TOKEN"
    for i in 1 2 3; do curl -s -X POST "$API/organizations/demo/tasks" -H "$AUTH" -H 'content-type: application/json' -d "{\"taskId\":\"ok-$i\",\"title\":\"завдання $i\"}"; echo; done
    curl -s -X POST "$API/organizations/demo/tasks" -H "$AUTH" -H 'content-type: application/json' -d '{"taskId":"bad-1","title":"please fail"}'; echo
    osls logs -f worker --startTime 10m
    DLQ=$(aws sqs get-queue-url --queue-name lab6-api-dev-tasks-dlq --query QueueUrl --output text)
    aws sqs get-queue-attributes --queue-url "$DLQ" --attribute-names ApproximateNumberOfMessages
    aws dynamodb query --table-name lab6-api-dev --key-condition-expression 'PK = :p' --expression-attribute-values '{":p":{"S":"ORG#demo"}}' --projection-expression 'SK,receiveCount'
    DLQ_ARN=$(aws sqs get-queue-attributes --queue-url "$DLQ" --attribute-names QueueArn --query Attributes.QueueArn --output text)
    aws sqs start-message-move-task --source-arn "$DLQ_ARN"
    aws sqs list-message-move-tasks --source-arn "$DLQ_ARN"

## G. Visibility timeout
Затримку 8 с для title, що починається на `slow`, вже додано в src/worker.js.
У serverless.yml змініть VisibilityTimeout у TasksQueue з 60 на 5 → `npm run deploy`:
    curl -s -X POST "$API/organizations/demo/tasks" -H "$AUTH" -H 'content-type: application/json' -d '{"taskId":"slow-1","title":"slow task"}'; echo
    osls logs -f worker --startTime 5m
Поверніть 60 → `npm run deploy`.

## H. Алярми
    aws cloudwatch describe-alarms --alarm-name-prefix lab6-api --query 'MetricAlarms[].[AlarmName,StateValue]' --output table

## Варіант 2 (FIFO)
    # по 5 завдань для двох організацій (послідовно, seq = номер у групі)
    for org in orgA orgB; do for n in 1 2 3 4 5; do curl -s -X POST "$API/organizations/$org/fifo-tasks" -H "$AUTH" -H 'content-type: application/json' -d "{\"taskId\":\"$org-$n\",\"title\":\"fifo $n\",\"seq\":$n}"; echo; done; done
    # дедуплікація: те саме повідомлення двічі
    for i in 1 2; do curl -s -X POST "$API/organizations/orgA/fifo-tasks" -H "$AUTH" -H 'content-type: application/json' -d '{"taskId":"dup-1","title":"dedup test","seq":99}'; echo; done
    osls logs -f worker --startTime 10m

## Прибирання
    npm run remove
    aws sqs list-queues
    aws cloudwatch describe-alarms --alarm-name-prefix lab6-api
    aws logs describe-log-groups --log-group-name-prefix /aws/lambda/lab6-api
